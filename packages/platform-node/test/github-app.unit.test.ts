import { createHmac, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GithubApp, githubSignatureMatches } from "../src/github-app.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = Buffer.from(privateKey.export({ type: "pkcs1", format: "pem" }));
const KEY = ["sk", "proj", "abcdefghijklmnopqrstuvwxyz0123456789ABCD"].join("-");
const START = Date.parse("2026-12-22T03:00:00.000Z");

interface Asked {
  readonly method: string;
  readonly path: string;
  readonly token: string;
  readonly body: Readonly<Record<string, unknown>> | null;
}

describe("写项目用的 GitHub 身份", () => {
  let server: Server;
  let app: GithubApp;
  let clock: number;
  let asked: Asked[];
  let answer: (request: Asked) => { status: number; body?: unknown };

  const isTheApp = ({ token }: Asked) => {
    const [head, body, signature] = token.split(".");
    if (!head || !body || !signature) return false;
    const claims = JSON.parse(Buffer.from(body, "base64url").toString()) as {
      iss: string;
      iat: number;
      exp: number;
    };
    return (
      verify(
        "sha256",
        Buffer.from(`${head}.${body}`),
        createPublicKey(publicKey.export({ type: "spki", format: "pem" })),
        Buffer.from(signature, "base64url"),
      ) &&
      claims.iss === "12345" &&
      claims.exp - claims.iat <= 600
    );
  };

  beforeEach(async () => {
    clock = START;
    asked = [];
    server = createServer((incoming, response) => {
      let sent = "";
      incoming.on("data", (data) => {
        sent += data;
      });
      incoming.on("end", () => {
        const request: Asked = {
          method: incoming.method ?? "",
          path: incoming.url ?? "",
          token: (incoming.headers.authorization ?? "").replace("Bearer ", ""),
          body: sent === "" ? null : (JSON.parse(sent) as Record<string, unknown>),
        };
        asked.push(request);
        const { status, body } = answer(request);
        response.writeHead(status, { "content-type": "application/json" });
        response.end(body === undefined ? "" : JSON.stringify(body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    app = new GithubApp({
      appId: "12345",
      privateKey: PEM,
      requestTimeoutMs: 5_000,
      origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      now: () => clock,
    });
  });
  afterEach(() => new Promise((resolve) => server.close(resolve)));

  const installed = (repositories: readonly string[]) => (request: Asked) => {
    if (!isTheApp(request)) return { status: 401 };
    if (request.method === "GET") return { status: 200, body: { id: 77 } };
    return {
      status: 201,
      body: {
        token: `short-lived-${asked.length}`,
        expires_at: new Date(clock + 3_600_000).toISOString(),
        repositories: repositories.map((full_name) => ({ full_name })),
      },
    };
  };

  it("换到的凭据只管点名的那一个仓库和要的权限，快过期才重换", async () => {
    answer = installed(["Andy/shop"]);
    const wanted = { contents: "write", pull_requests: "write" } as const;
    const [first, same] = await Promise.all([
      app.repositoryToken("andy/shop", wanted),
      app.repositoryToken("andy/shop", wanted),
    ]);
    expect(same).toEqual(first);
    expect(asked.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /repos/andy/shop/installation",
      "POST /app/installations/77/access_tokens",
    ]);
    expect(asked[1]?.body).toEqual({ repositories: ["shop"], permissions: wanted });
    clock += 45 * 60_000;
    expect(await app.repositoryToken("andy/shop", wanted)).toEqual(first);
    clock += 10 * 60_000;
    expect(await app.repositoryToken("andy/shop", wanted)).not.toEqual(first);
    expect(await app.repositoryToken("andy/shop", { contents: "read" })).not.toEqual(first);
  });

  it("反向：GitHub 给的凭据能碰到别的仓库，就不用它；没装、拒绝、连不上都说清楚，下次重新换", async () => {
    answer = installed(["andy/shop", "andy/secret"]);
    await expect(app.repositoryToken("andy/shop", { contents: "write" })).rejects.toMatchObject({
      code: "GITHUB_TOKEN_TOO_WIDE",
    });
    answer = installed(["andy/other"]);
    await expect(app.repositoryToken("andy/shop", { contents: "write" })).rejects.toMatchObject({
      code: "GITHUB_TOKEN_TOO_WIDE",
    });
    answer = () => ({ status: 404, body: { message: "Not Found" } });
    await expect(app.repositoryToken("andy/shop", { contents: "write" })).rejects.toMatchObject({
      code: "GITHUB_NOT_INSTALLED",
    });
    answer = () => ({ status: 403, body: { message: "suspended" } });
    await expect(app.repositoryToken("andy/shop", { contents: "write" })).rejects.toMatchObject({
      code: "GITHUB_REFUSED",
      status: 403,
    });
    answer = installed(["andy/shop"]);
    expect((await app.repositoryToken("andy/shop", { contents: "write" })).token).toMatch(
      /^short-lived-/u,
    );
  });

  it("新建仓库是私有的、空的，建仓库的凭据不带别的写权限", async () => {
    answer = (request) => {
      if (request.path === "/user/repos")
        return request.token === "only-creates"
          ? { status: 201, body: { full_name: "andy/ledger", default_branch: "main" } }
          : { status: 403 };
      if (!isTheApp(request)) return { status: 401 };
      return request.method === "GET"
        ? {
            status: 200,
            body: [
              { id: 5, target_type: "Organization" },
              { id: 77, target_type: "User" },
            ],
          }
        : {
            status: 201,
            body: { token: "only-creates", expires_at: new Date(clock).toISOString() },
          };
    };
    expect(await app.createRepository({ name: "ledger", description: `家庭账本 ${KEY}` })).toEqual({
      repository: "andy/ledger",
      defaultBranch: "main",
    });
    expect(asked[1]).toMatchObject({
      path: "/app/installations/77/access_tokens",
      body: { permissions: { repository_creation: "write", metadata: "read" } },
    });
    expect(asked[2]?.body).toMatchObject({ name: "ledger", private: true, auto_init: true });
    expect(asked[2]?.body?.["description"]).toMatch(/^家庭账本/u);
    expect(JSON.stringify(asked)).not.toContain(KEY);
  });

  it("去勾选仓库的链接问 GitHub 要，不写死名字", async () => {
    answer = (request) =>
      isTheApp(request) && request.path === "/app"
        ? { status: 200, body: { html_url: "https://github.com/apps/some-name" } }
        : { status: 401 };
    expect(await app.installUrl()).toBe("https://github.com/apps/some-name/installations/new");
  });

  it("每个仓库的通知密钥各不相同、重启以后算出来还是同一个", () => {
    const again = new GithubApp({ appId: "12345", privateKey: PEM, requestTimeoutMs: 5_000 });
    expect(app.hookSecret("andy/ledger")).toMatch(/^[0-9a-f]{64}$/u);
    expect(again.hookSecret("Andy/Ledger")).toBe(app.hookSecret("andy/ledger"));
    expect(app.hookSecret("andy/shop")).not.toBe(app.hookSecret("andy/ledger"));
  });

  it("通知只认用这个仓库自己的密钥签过的；反向：没签、签错、改过一个字、密钥是空的都不认", () => {
    const secret = Buffer.from("one-secret-per-repository");
    const body = Buffer.from('{"action":"completed"}');
    const signed = (key: Buffer, value: Buffer) =>
      `sha256=${createHmac("sha256", key).update(value).digest("hex")}`;
    expect(githubSignatureMatches(secret, body, signed(secret, body))).toBe(true);
    expect(githubSignatureMatches(secret, body, undefined)).toBe(false);
    expect(githubSignatureMatches(secret, body, "sha256=")).toBe(false);
    expect(githubSignatureMatches(secret, body, "sha256=zz")).toBe(false);
    expect(githubSignatureMatches(secret, body, signed(Buffer.from("other"), body))).toBe(false);
    expect(
      githubSignatureMatches(secret, Buffer.from('{"action":"completes"}'), signed(secret, body)),
    ).toBe(false);
    const empty = Buffer.alloc(0);
    expect(githubSignatureMatches(empty, body, signed(empty, body))).toBe(false);
  });
});
