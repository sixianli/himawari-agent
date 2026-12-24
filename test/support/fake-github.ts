import { execFile, spawn } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { GithubApp } from "@himawari-agent/platform-node";

const run = promisify(execFile);
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

export interface FakeCheck {
  readonly name: string;
  readonly status?: "queued" | "in_progress" | "completed";
  readonly conclusion?: string;
  readonly neverStarted?: string;
}

export interface FakeComment {
  readonly kind: "issues" | "pulls" | "reviews";
  readonly login: string;
  readonly association: string;
  readonly type?: "User" | "Bot";
  readonly body: string;
  readonly path?: string;
  readonly line?: number;
  readonly at: string;
}

interface FakePull {
  readonly number: number;
  readonly head: string;
  readonly base: string;
  readonly title: string;
  readonly created_at: string;
  state: "open" | "closed";
  merged_at: string | null;
  readonly comments: FakeComment[];
}

interface FakeRepository {
  readonly fullName: string;
  readonly private: boolean;
  readonly directory: string;
  readonly pulls: FakePull[];
  readonly hooks: { readonly id: number; config: Record<string, string>; events: string[] }[];
}

export interface FakeGithub {
  readonly origin: string;
  readonly app: GithubApp;
  readonly requests: string[];
  checks: (commit: string, repository: string) => readonly FakeCheck[];
  down: boolean;
  repository(fullName: string): FakeRepository | undefined;
  add(fullName: string, files?: Readonly<Record<string, string>>): Promise<FakeRepository>;
  gitUrl(fullName: string): string;
  openPull(fullName: string): string;
  close(): Promise<void>;
}

const iso = () => `${new Date().toISOString().slice(0, 19)}Z`;

export async function fakeGithub(): Promise<FakeGithub> {
  const root = await mkdtemp(path.join(tmpdir(), "fake-github-"));
  const repositories = new Map<string, FakeRepository>();
  const tokens = new Map<string, { repository: string | null; permissions: object }>();
  const requests: string[] = [];
  const ran: FakeCheck[] = [];

  const add: FakeGithub["add"] = async (fullName, files = { "README.md": `# ${fullName}\n` }) => {
    const directory = path.join(root, `${fullName}.git`);
    const seed = path.join(root, "seed", randomUUID());
    await mkdir(directory, { recursive: true });
    await mkdir(seed, { recursive: true });
    await run("git", ["init", "-q", "--bare", "-b", "main", directory]);
    await run("git", ["-C", directory, "config", "http.receivepack", "true"]);
    await run("git", ["init", "-q", "-b", "main", seed]);
    for (const [name, text] of Object.entries(files))
      await run("bash", [
        "-c",
        'mkdir -p "$(dirname "$1")" && printf %s "$2" > "$1"',
        "w",
        path.join(seed, name),
        text,
      ]);
    await run("git", ["-C", seed, "add", "-A"]);
    await run("git", [
      "-C",
      seed,
      "-c",
      "user.name=a",
      "-c",
      "user.email=a@a",
      "commit",
      "-qm",
      "first",
    ]);
    await run("git", ["-C", seed, "push", "-q", directory, "main"]);
    const repository = { fullName, private: true, directory, pulls: [], hooks: [] };
    repositories.set(fullName.toLowerCase(), repository);
    return repository;
  };
  const commitOf = async (repository: FakeRepository, ref: string) =>
    (await run("git", ["-C", repository.directory, "rev-parse", ref])).stdout.trim();
  const shown = async (repository: FakeRepository, pull: FakePull) => ({
    number: pull.number,
    title: pull.title,
    state: pull.state,
    merged_at: pull.merged_at,
    created_at: pull.created_at,
    html_url: `https://github.com/${repository.fullName}/pull/${pull.number}`,
    head: {
      ref: pull.head,
      sha: await commitOf(repository, `refs/heads/${pull.head}`),
      repo: { full_name: repository.fullName },
    },
    base: { ref: pull.base },
  });
  const said = (pull: FakePull, kind: FakeComment["kind"], since: string | null) =>
    pull.comments
      .filter((comment) => comment.kind === kind && (since === null || comment.at >= since))
      .map((comment) => ({
        author_association: comment.association,
        user: { login: comment.login, type: comment.type ?? "User" },
        body: comment.body,
        html_url: `https://github.com/comment/${comment.at}`,
        [kind === "reviews" ? "submitted_at" : "created_at"]: comment.at,
        ...(comment.path ? { path: comment.path, line: comment.line } : {}),
      }));

  const git = (incoming: IncomingMessage, response: ServerResponse, url: URL) => {
    const backend = spawn("git", ["http-backend"], {
      env: {
        PATH: process.env["PATH"],
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname.replace(/^\/git/u, ""),
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: incoming.method,
        CONTENT_TYPE: incoming.headers["content-type"] ?? "",
        REMOTE_USER: "line",
        ...(incoming.headers["content-encoding"]
          ? { HTTP_CONTENT_ENCODING: incoming.headers["content-encoding"] }
          : {}),
        ...(incoming.headers["git-protocol"]
          ? { GIT_PROTOCOL: String(incoming.headers["git-protocol"]) }
          : {}),
      },
    });
    incoming.pipe(backend.stdin);
    const out: Buffer[] = [];
    backend.stdout.on("data", (data: Buffer) => out.push(data));
    backend.once("close", () => {
      const whole = Buffer.concat(out);
      const end = whole.indexOf("\r\n\r\n");
      const headers = Object.fromEntries(
        whole
          .subarray(0, end)
          .toString()
          .split("\r\n")
          .map((line) => line.split(/:\s*/u, 2) as [string, string]),
      );
      const status = Number.parseInt(headers["Status"] ?? "200", 10);
      delete headers["Status"];
      response.writeHead(status, headers);
      response.end(whole.subarray(end + 4));
    });
  };

  const api = async (
    method: string,
    url: URL,
    token: string,
    body: Record<string, unknown>,
  ): Promise<readonly [status: number, body?: unknown]> => {
    const target = `${method} ${url.pathname}`;
    const asApp = token.split(".").length === 3;
    if (asApp) {
      if (target === "GET /app")
        return [200, { html_url: "https://github.com/apps/himawari-projects" }];
      if (target === "GET /app/installations") return [200, [{ id: 7, target_type: "User" }]];
      const [, , owner, name] =
        /^\/(repos)\/([^/]+)\/([^/]+)\/installation$/u.exec(url.pathname) ?? [];
      if (owner)
        return repositories.has(`${owner}/${name}`.toLowerCase()) ? [200, { id: 7 }] : [404];
      if (target === "POST /app/installations/7/access_tokens") {
        const [wanted] = (body["repositories"] as string[] | undefined) ?? [];
        const repository = [...repositories.values()].find(({ fullName }) =>
          fullName.toLowerCase().endsWith(`/${wanted?.toLowerCase()}`),
        );
        const issued = `ghs_${randomUUID()}`;
        tokens.set(issued, {
          repository: repository?.fullName.toLowerCase() ?? null,
          permissions: body["permissions"] as object,
        });
        return [
          201,
          {
            token: issued,
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
            ...(repository ? { repositories: [{ full_name: repository.fullName }] } : {}),
          },
        ];
      }
      return [404];
    }
    const holder = tokens.get(token);
    if (!holder) return [401, { message: "Bad credentials" }];
    if (target === "POST /user/repos") {
      const fullName = `andy/${String(body["name"])}`;
      if (repositories.has(fullName.toLowerCase())) return [422];
      await add(fullName);
      return [201, { full_name: fullName, default_branch: "main" }];
    }
    const [, owner, name, rest = ""] =
      /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/u.exec(url.pathname) ?? [];
    const repository = repositories.get(`${owner}/${name}`.toLowerCase());
    if (!repository || holder.repository !== repository.fullName.toLowerCase()) return [404];
    if (rest === "") return [200, { full_name: repository.fullName, default_branch: "main" }];
    if (rest === "/hooks" && method === "GET") return [200, repository.hooks];
    if (rest === "/hooks" && method === "POST") {
      const hook = {
        id: repository.hooks.length + 1,
        config: body["config"] as Record<string, string>,
        events: body["events"] as string[],
      };
      repository.hooks.push(hook);
      return [201, hook];
    }
    if (rest === "/pulls" && method === "GET")
      return [
        200,
        await Promise.all(repository.pulls.toReversed().map((pull) => shown(repository, pull))),
      ];
    const [, kind, number, tail] = /^\/(pulls|issues)\/(\d+)(?:\/(\w+))?$/u.exec(rest) ?? [];
    const pull = repository.pulls.find((one) => String(one.number) === number);
    if (kind && !pull) return [404];
    if (pull) {
      if (tail === undefined) return [200, await shown(repository, pull)];
      const since = url.searchParams.get("since");
      return [
        200,
        said(pull, tail === "reviews" ? "reviews" : (kind as "issues" | "pulls"), since),
      ];
    }
    const [, about, id] =
      /^\/(actions\/jobs|check-runs)\/(\d+)(?:\/annotations)?$/u.exec(rest) ?? [];
    const check = ran[Number(id) - 1];
    if (check)
      return about === "check-runs"
        ? [200, check.neverStarted ? [{ message: check.neverStarted }] : []]
        : [
            200,
            check.neverStarted
              ? { runner_id: 0, steps: [] }
              : { runner_id: 9, steps: [{ name: "run", conclusion: check.conclusion }] },
          ];
    const [, commit, what] = /^\/commits\/([0-9a-f]{40})\/(check-runs|status)$/u.exec(rest) ?? [];
    if (!commit) return [404];
    return what === "status"
      ? [200, { statuses: [] }]
      : [
          200,
          {
            check_runs: fake
              .checks(commit, repository.fullName)
              .map(({ neverStarted, ...shownCheck }) => ({
                id: ran.push({ ...shownCheck, ...(neverStarted ? { neverStarted } : {}) }),
                app: { slug: "github-actions" },
                status: "completed",
                conclusion: neverStarted ? "failure" : "success",
                html_url: `https://github.com/${repository.fullName}/actions/runs/1`,
                ...shownCheck,
              })),
          },
        ];
  };

  const server = createServer((incoming, response) => {
    const url = new URL(incoming.url ?? "/", "http://github");
    if (url.pathname.startsWith("/git/")) return git(incoming, response, url);
    const chunks: Buffer[] = [];
    incoming.on("data", (data: Buffer) => chunks.push(data));
    incoming.on("end", async () => {
      const text = Buffer.concat(chunks).toString();
      const body = text === "" ? {} : (JSON.parse(text) as Record<string, unknown>);
      const answer = async (): Promise<readonly [number, unknown?]> => {
        const opened = /^\/open\/([^/]+\/[^/]+)$/u.exec(url.pathname)?.[1];
        if (opened) {
          const repository = repositories.get(opened.toLowerCase());
          if (!repository) return [404];
          const pull: FakePull = {
            number: repository.pulls.length + 1,
            head: String(body["head"]),
            base: "main",
            title: String(body["title"]),
            created_at: iso(),
            state: "open",
            merged_at: null,
            comments: [],
          };
          await commitOf(repository, `refs/heads/${pull.head}`);
          repository.pulls.push(pull);
          return [201, { number: pull.number }];
        }
        if (fake.down) return [503];
        requests.push(`${incoming.method} ${url.pathname}`);
        return api(
          incoming.method ?? "GET",
          url,
          (incoming.headers.authorization ?? "").replace("Bearer ", ""),
          body,
        );
      };
      const [status, sent] = await answer().catch(
        (error: unknown) => [500, String(error)] as const,
      );
      response.writeHead(status, { "content-type": "application/json" });
      response.end(sent === undefined ? "{}" : JSON.stringify(sent));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const fake: FakeGithub = {
    origin,
    app: new GithubApp({
      appId: "12345",
      privateKey: Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })),
      requestTimeoutMs: 10_000,
      origin,
    }),
    requests,
    checks: () => [{ name: "test" }],
    down: false,
    repository: (fullName) => repositories.get(fullName.toLowerCase()),
    add,
    gitUrl: (fullName) => `${origin}/git/${fullName}.git`,
    openPull: (fullName) => `${origin}/open/${fullName}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    },
  };
  return fake;
}
