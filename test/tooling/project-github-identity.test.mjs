import { execFile } from "node:child_process";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { EXPECTED_PERMISSIONS } from "../../scripts/projects/github-identity.mjs";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs1", format: "pem" });
const servers = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

function signedFor(authorization, appId) {
  const [head, body, signature] = (authorization ?? "").replace("Bearer ", "").split(".");
  if (!signature) return false;
  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${head}.${body}`);
  return (
    verifier.verify(publicKey, Buffer.from(signature, "base64url")) &&
    JSON.parse(Buffer.from(body, "base64url").toString("utf8")).iss === appId
  );
}

async function gitHub({ permissions = EXPECTED_PERMISSIONS, hook = {}, repositories }) {
  const revoked = [];
  const server = createServer((request, response) => {
    const answer = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(body === undefined ? "" : JSON.stringify(body));
    };
    const route = `${request.method} ${request.url.split("?")[0]}`;
    if (route === "GET /installation/repositories")
      return answer(200, { repositories: repositories.map((full_name) => ({ full_name })) });
    if (route === "DELETE /installation/token") {
      revoked.push(request.headers.authorization);
      return answer(204);
    }
    if (!signedFor(request.headers.authorization, "4242")) return answer(401, {});
    if (route === "GET /app") return answer(200, { id: 4242, slug: "projects", permissions });
    if (route === "GET /app/hook/config") return answer(200, hook);
    if (route === "GET /app/installations")
      return answer(200, [{ id: 7, repository_selection: "selected", permissions }]);
    if (route === "POST /app/installations/7/access_tokens")
      return answer(201, { token: "short-lived" });
    return answer(404, {});
  });
  servers.push(server);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${server.address().port}`, revoked };
}

const check = (url, { appId = "4242", key = pem } = {}) =>
  new Promise((done) => {
    execFile(
      process.execPath,
      ["scripts/projects/github-identity.mjs"],
      {
        env: {
          PATH: process.env.PATH,
          GITHUB_API_URL: url,
          PROJECTS_APP_ID: appId,
          PROJECTS_APP_KEY: key,
          FORBIDDEN_REPOSITORY: "owner/himawari",
          TEST_REPOSITORY: "owner/lab",
        },
      },
      (error, stdout, stderr) => done({ code: error?.code ?? 0, output: `${stdout}${stderr}` }),
    );
  });

describe("写项目用的 GitHub 身份核对", () => {
  it("权限、安装范围都和要的一样就通过，用完把临时凭据作废，不打印私钥和仓库名单", async () => {
    const { url, revoked } = await gitHub({ repositories: ["owner/lab", "owner/private-one"] });
    const { code, output } = await check(url);
    expect(output).not.toContain("FAIL");
    expect(code).toBe(0);
    expect(revoked).toEqual(["Bearer short-lived"]);
    expect(output).not.toContain("PRIVATE KEY");
    expect(output).not.toContain("private-one");
  });

  it("反向：装到了 himawari-agent、权限多了、Webhook 开着，都要拦下并写明是哪一项", async () => {
    const { url } = await gitHub({
      permissions: { ...EXPECTED_PERMISSIONS, administration: "write", workflows: "read" },
      hook: { url: "https://example.com/hook" },
      repositories: ["owner/lab", "owner/himawari"],
    });
    const { code, output } = await check(url);
    expect(code).toBe(1);
    expect(output).toContain("administration: 现在 write，应为 none");
    expect(output).toContain("workflows: 现在 read，应为 write");
    expect(output).toMatch(/webhook_off FAIL/u);
    expect(output).toMatch(/cannot_reach_himawari FAIL/u);
  });

  it("反向：私钥没放进来、私钥和 App ID 对不上，都要拦下", async () => {
    const { url } = await gitHub({ repositories: ["owner/lab"] });
    const missing = await check(url, { key: "" });
    expect(missing.code).toBe(1);
    expect(missing.output).toMatch(/key_present FAIL/u);
    const other = await check(url, { appId: "5936802" });
    expect(other.code).toBe(1);
    expect(other.output).toMatch(/key_matches_app FAIL HTTP 401/u);
  });

  it("没给 App ID 时只看私钥在不在", async () => {
    const { code, output } = await check("http://127.0.0.1:9", { appId: "" });
    expect(code).toBe(0);
    expect(output).toMatch(/key_present PASS/u);
    expect(output).toMatch(/app SKIPPED/u);
  });
});
