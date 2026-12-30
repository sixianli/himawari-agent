import {
  createHmac,
  createPrivateKey,
  hkdfSync,
  type KeyObject,
  sign,
  timingSafeEqual,
} from "node:crypto";
import { redactForExternalText } from "@himawari-agent/sensitive-capture";

export const GITHUB_API_ORIGIN = "https://api.github.com";
export const GITHUB_EVENTS_PATH = "/api/github/events";
export const GITHUB_API_VERSION = "2022-11-28";
const APP_TOKEN_SECONDS = 300;
const CLOCK_ALLOWANCE_SECONDS = 60;
const TOKEN_RENEW_BEFORE_MS = 10 * 60_000;
const SIGNATURE_PREFIX = "sha256=";
const PAGE = 100;

export type GithubPermissions = Readonly<Record<string, "read" | "write">>;

export interface GithubToken {
  readonly token: string;
  readonly expiresAt: string;
}

export interface GithubAnswer {
  readonly status: number;
  readonly body: unknown;
}

export class GithubAppError extends Error {
  readonly code:
    | "GITHUB_NOT_INSTALLED"
    | "GITHUB_REFUSED"
    | "GITHUB_TOKEN_TOO_WIDE"
    | "GITHUB_UNREACHABLE";
  readonly status: number | undefined;

  constructor(code: GithubAppError["code"], status?: number) {
    super(status === undefined ? code : `${code} HTTP ${status}`);
    this.name = "GithubAppError";
    this.code = code;
    this.status = status;
  }
}

export interface GithubAppOptions {
  readonly appId: string;
  readonly privateKey: Uint8Array;
  readonly requestTimeoutMs: number;
  readonly origin?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
}

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");
const object = (value: unknown) =>
  (value !== null && typeof value === "object" ? value : {}) as Readonly<Record<string, unknown>>;

export function githubSignatureMatches(
  secret: Uint8Array,
  body: Uint8Array,
  signature: string | undefined,
): boolean {
  if (secret.length === 0 || !signature?.startsWith(SIGNATURE_PREFIX)) return false;
  const given = Buffer.from(signature.slice(SIGNATURE_PREFIX.length), "hex");
  const expected = createHmac("sha256", secret).update(body).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export class GithubApp {
  readonly #options: GithubAppOptions;
  readonly #key: KeyObject;
  readonly #fetch: typeof globalThis.fetch;
  readonly #now: () => number;
  readonly #tokens = new Map<string, Promise<GithubToken>>();

  constructor(options: GithubAppOptions) {
    this.#options = options;
    this.#key = createPrivateKey({ key: Buffer.from(options.privateKey), format: "pem" });
    if (this.#key.asymmetricKeyType !== "rsa") throw new Error("GITHUB_APP_KEY_INVALID");
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#now = options.now ?? Date.now;
  }

  async repositoryToken(repository: string, permissions: GithubPermissions): Promise<GithubToken> {
    const cacheKey = JSON.stringify([
      repository.toLowerCase(),
      Object.entries(permissions).sort(([left], [right]) => (left < right ? -1 : 1)),
    ]);
    const kept = this.#tokens.get(cacheKey);
    if (kept) {
      const token = await kept.catch(() => undefined);
      if (token && Date.parse(token.expiresAt) - this.#now() > TOKEN_RENEW_BEFORE_MS) return token;
      if (this.#tokens.get(cacheKey) !== kept) return this.repositoryToken(repository, permissions);
    }
    const fresh = this.#repositoryToken(repository, permissions);
    this.#tokens.set(cacheKey, fresh);
    try {
      return await fresh;
    } catch (error) {
      if (this.#tokens.get(cacheKey) === fresh) this.#tokens.delete(cacheKey);
      throw error;
    }
  }

  async createRepository(input: {
    readonly name: string;
    readonly description: string;
  }): Promise<{ readonly repository: string; readonly defaultBranch: string }> {
    const installations = await this.#asApp("GET", "/app/installations?per_page=100");
    const personal = (Array.isArray(installations) ? installations : []).map(object);
    const [installation] = personal.filter(({ target_type }) => target_type === "User");
    if (!installation) throw new GithubAppError("GITHUB_NOT_INSTALLED");
    const { token } = this.#tokenOf(
      await this.#asApp("POST", `/app/installations/${installation["id"]}/access_tokens`, {
        permissions: { repository_creation: "write", metadata: "read" },
      }),
    );
    const made = await this.request(token, "POST", "/user/repos", {
      name: input.name,
      description: redactForExternalText(input.description).text,
      private: true,
      auto_init: true,
    });
    if (made.status !== 201) throw new GithubAppError("GITHUB_REFUSED", made.status);
    const { full_name, default_branch } = object(made.body);
    return { repository: String(full_name), defaultBranch: String(default_branch ?? "main") };
  }

  async installUrl(): Promise<string> {
    const { html_url } = object(await this.#asApp("GET", "/app"));
    return `${String(html_url)}/installations/new`;
  }

  async uninstall(hookUrl: string): Promise<void> {
    const installations = await this.#asApp("GET", `/app/installations?per_page=${PAGE}`);
    for (const { id } of (Array.isArray(installations) ? installations : []).map(object)) {
      const home = `/app/installations/${id}`;
      await this.#removeHooks(home, hookUrl).catch((error: unknown) => {
        if (!(error instanceof GithubAppError) || error.code === "GITHUB_UNREACHABLE") throw error;
      });
      await this.#asApp("DELETE", home);
    }
  }

  async #removeHooks(installation: string, hookUrl: string): Promise<void> {
    const { token } = this.#tokenOf(
      await this.#asApp("POST", `${installation}/access_tokens`, {
        permissions: { metadata: "read", repository_hooks: "write" },
      }),
    );
    for (let page = 1; ; page += 1) {
      const { body } = await this.request(
        token,
        "GET",
        `/installation/repositories?per_page=${PAGE}&page=${page}`,
      );
      const listed = object(body)["repositories"];
      const repositories = Array.isArray(listed) ? listed.map(object) : [];
      for (const { full_name } of repositories) {
        const hooks = `/repos/${String(full_name)}/hooks`;
        const { body: found } = await this.request(token, "GET", `${hooks}?per_page=${PAGE}`);
        for (const { id, config } of (Array.isArray(found) ? found : []).map(object))
          if (object(config)["url"] === hookUrl)
            await this.request(token, "DELETE", `${hooks}/${id}`);
      }
      if (repositories.length < PAGE) return;
    }
  }

  hookSecret(repository: string): string {
    return Buffer.from(
      hkdfSync(
        "sha256",
        this.#key.export({ type: "pkcs8", format: "der" }),
        "",
        `himawari-project-hook:${repository.toLowerCase()}`,
        32,
      ),
    ).toString("hex");
  }

  async request(
    token: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<GithubAnswer> {
    let response: Response;
    let text: string;
    try {
      response = await this.#fetch(`${this.#options.origin ?? GITHUB_API_ORIGIN}${path}`, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(this.#options.requestTimeoutMs),
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": "himawari",
          "x-github-api-version": GITHUB_API_VERSION,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      text = await response.text();
      return { status: response.status, body: text === "" ? null : JSON.parse(text) };
    } catch {
      throw new GithubAppError("GITHUB_UNREACHABLE");
    }
  }

  async #repositoryToken(repository: string, permissions: GithubPermissions): Promise<GithubToken> {
    const { id } = object(await this.#asApp("GET", `/repos/${repository}/installation`));
    const answer = object(
      await this.#asApp("POST", `/app/installations/${id}/access_tokens`, {
        repositories: [repository.split("/")[1]],
        permissions,
      }),
    );
    const reached = (Array.isArray(answer["repositories"]) ? answer["repositories"] : []).map(
      (entry) => String(object(entry)["full_name"]).toLowerCase(),
    );
    if (reached.length !== 1 || reached[0] !== repository.toLowerCase())
      throw new GithubAppError("GITHUB_TOKEN_TOO_WIDE");
    return this.#tokenOf(answer);
  }

  #tokenOf(answer: unknown): GithubToken {
    const { token, expires_at } = object(answer);
    if (typeof token !== "string" || typeof expires_at !== "string")
      throw new GithubAppError("GITHUB_REFUSED");
    return { token, expiresAt: expires_at };
  }

  async #asApp(method: string, path: string, body?: unknown): Promise<unknown> {
    const answer = await this.request(this.#appToken(), method, path, body);
    if (answer.status === 404) throw new GithubAppError("GITHUB_NOT_INSTALLED", 404);
    if (answer.status >= 300) throw new GithubAppError("GITHUB_REFUSED", answer.status);
    return answer.body;
  }

  #appToken(): string {
    const seconds = Math.floor(this.#now() / 1000);
    const head = `${base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64url(
      JSON.stringify({
        iat: seconds - CLOCK_ALLOWANCE_SECONDS,
        exp: seconds + APP_TOKEN_SECONDS,
        iss: this.#options.appId,
      }),
    )}`;
    return `${head}.${base64url(sign("sha256", Buffer.from(head), this.#key))}`;
  }
}
