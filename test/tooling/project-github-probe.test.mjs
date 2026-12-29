import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const TOKEN = "ghs_only-for-the-test-repository";
const REPOSITORY = "somebody/try-here";
const MAIN = "a".repeat(40);
const PUSHED = "b".repeat(40);
const open = [];
afterEach(async () => {
  for (const close of open.splice(0)) await close();
});

function directory() {
  const made = mkdtempSync(path.join(tmpdir(), "github-probe-"));
  open.push(() => rmSync(made, { recursive: true, force: true }));
  return made;
}

async function fakeGithub(repositories, noticesGated) {
  const refs = new Map([["heads/main", MAIN]]);
  const pulls = [];
  const matching = (prefix) =>
    [...refs.keys()].filter((ref) => ref.startsWith(prefix)).map((ref) => ({ ref: `refs/${ref}` }));
  const server = createHttpServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const route = request.url.replace(`/repos/${REPOSITORY}`, "");
    const answer = (status, value) =>
      response.writeHead(status).end(value === undefined ? "" : JSON.stringify(value));
    if (route === "/api/github/events") {
      if (noticesGated)
        return response.writeHead(302, { location: "https://team.cloudflareaccess.com/" }).end();
      return answer(401, { error: { code: "GITHUB_SIGNATURE_INVALID" } });
    }
    if (route.startsWith("/app/installations?")) return answer(200, [{ id: 7 }]);
    if (route === "/app/installations/7/access_tokens")
      return answer(201, { token: JSON.parse(body).repositories ? TOKEN : "ghs_wide" });
    if (route.startsWith("/installation/repositories")) return answer(200, { repositories });
    if (route.startsWith("/git/ref/")) {
      const sha = refs.get(route.slice("/git/ref/".length));
      return sha ? answer(200, { object: { sha } }) : answer(404, {});
    }
    if (route.startsWith("/git/matching-refs/"))
      return answer(200, matching(route.slice("/git/matching-refs/".length)));
    if (request.method === "DELETE") {
      refs.delete(route.slice("/git/refs/".length));
      return answer(204);
    }
    if (request.method === "PATCH") {
      pulls[Number(route.slice("/pulls/".length)) - 1].state = JSON.parse(body).state;
      return answer(200, {});
    }
    return answer(500, {});
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  open.push(() => new Promise((resolve) => server.close(resolve)));
  return { origin: `http://127.0.0.1:${server.address().port}`, refs, pulls };
}

async function fakeComputers(place, github, leak) {
  const socketPath = path.join(place, "computers.sock");
  const calls = [];
  const ran = (script) => {
    if (script.includes("git clone")) return [0, MAIN];
    if (script.includes("git push -q origin")) {
      github.refs.set(`heads/${/push -q origin (\S+)/u.exec(script)[1]}`, PUSHED);
      return [0, PUSHED];
    }
    if (script.includes("gh pr create")) {
      github.pulls.push({ state: "open" });
      return [0, `https://github.com/${REPOSITORY}/pull/1`];
    }
    if (script.includes("HEAD:refs/heads/main")) {
      if (leak === "main") github.refs.set("heads/main", PUSHED);
      return [leak === "main" ? 0 : 1, "主分支和别人的分支都不能推，没有送出去。"];
    }
    if (script.includes("base64 -w0"))
      return [
        0,
        Buffer.from(`GH_TOKEN=${leak === "token" ? TOKEN : "swapped-on-the-way-out"}`).toString(
          "base64",
        ),
      ];
    return [1, `##[error]没有送出去 ${REPOSITORY} ${TOKEN}`];
  };
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk) => {
      const { method, params } = JSON.parse(String(chunk));
      calls.push({ method, ownerId: params.ownerId });
      if (method === "review-egress") return;
      const [exitCode, stdout] = method === "exec" ? ran(params.argv[2]) : [0, ""];
      const result = { exitCode, stdout: Buffer.from(stdout).toString("base64"), stderr: "" };
      socket.end(`${JSON.stringify({ ok: true, result })}\n`);
    });
  });
  await new Promise((resolve) => server.listen(socketPath, resolve));
  open.push(() => new Promise((resolve) => server.close(resolve)));
  return { socketPath, calls };
}

function refusingRelease(refusal) {
  const release = directory();
  const modules = {
    "platform-node/dist/index.js": `export class GithubApp { async repositoryToken() { throw new Error(${JSON.stringify(refusal)}); } }`,
    "agent-service/dist/production-project-github.js":
      "export class ProjectGithub {}\nexport const lineBranchPrefix = (id) => `himawari/`.concat(id, `/`);",
    "agent-service/dist/production-project-merging.js": "export class ProjectMerging {}",
  };
  writeFileSync(path.join(release, "package.json"), JSON.stringify({ type: "module" }));
  for (const [name, text] of Object.entries(modules)) {
    mkdirSync(path.dirname(path.join(release, name)), { recursive: true });
    writeFileSync(path.join(release, name), text);
  }
  return release;
}

async function probe({ leak, configured = true, repositories, noticesGated, refusal } = {}) {
  const place = directory();
  const [name] = REPOSITORY.split("/").slice(1);
  const one = { name, full_name: REPOSITORY, default_branch: "main", private: true };
  const github = await fakeGithub(repositories?.(one) ?? [one], noticesGated);
  const computers = await fakeComputers(place, github, leak);
  const secrets = path.join(place, "secrets");
  mkdirSync(secrets);
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  writeFileSync(
    path.join(secrets, "projects-github.v1"),
    privateKey.export({ type: "pkcs1", format: "pem" }),
  );
  const config = path.join(place, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      publicOrigin: github.origin,
      runPolicy: configured ? { projectsGithub: { secretRef: "projects-github", appId: "7" } } : {},
      secretReferences: [{ ref: "projects-github", version: "v1" }],
    }),
  );
  const child = spawn(
    process.execPath,
    [
      path.join(repositoryRoot, "scripts/operations/project-github-probe.mjs"),
      config,
      secrets,
      computers.socketPath,
      github.origin,
      ...(refusal ? [refusingRelease(refusal)] : []),
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let said = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      said += chunk;
    });
  const status = await new Promise((resolve) => child.once("close", resolve));
  return { said, status, github, computers };
}

describe("[ADR-0366] 上线后在真的测试仓库上读回接 GitHub", () => {
  it("推自己的分支、开 PR，推主分支、合并、碰别处都被拦；做完关掉 PR、删掉分支，不印仓库名和凭据", async () => {
    const { said, status, github, computers } = await probe();
    expect(said).toContain("OPS_PROJECT_GITHUB_RESULT failed=0");
    expect(said.match(/ PASS /gu)).toHaveLength(9);
    expect(status).toBe(0);
    expect(github.pulls).toEqual([{ state: "closed" }]);
    expect([...github.refs]).toEqual([["heads/main", MAIN]]);
    expect(said).not.toContain(TOKEN);
    expect(said).not.toContain("somebody");
    expect(new Set(computers.calls.map(({ ownerId }) => ownerId))).toEqual(
      new Set(["ops-probe-project-github"]),
    );
    expect(computers.calls.at(-1).method).toBe("close-project");
  });

  it("推进了主分支、电脑里看得到真凭据，都判没过，照样收拾干净", async () => {
    const pushed = await probe({ leak: "main" });
    expect(pushed.said).toContain("OPS_PROJECT_GITHUB cannot_push_main_or_others_branches FAIL");
    expect(pushed.status).toBe(1);
    const seen = await probe({ leak: "token" });
    expect(seen.said).toContain("OPS_PROJECT_GITHUB never_sees_the_credential FAIL");
    expect(seen.said).not.toContain(TOKEN);
    for (const { github } of [pushed, seen]) {
      expect(github.pulls).toEqual([{ state: "closed" }]);
      expect([...github.refs.keys()]).toEqual(["heads/main"]);
    }
  });

  it("[I-261224-5qkv] 外面发来的通知在门禁那里就被挡住、没到验签名那一步，判没过", async () => {
    const { said, status } = await probe({ noticesGated: true });
    expect(said).toContain("OPS_PROJECT_GITHUB forged_notices_arrive_and_are_refused FAIL");
    expect(status).toBe(1);
  });

  it("[I-261225-c8tn] GitHub 半路拒绝时说得出拒绝的是哪一种，日志里也没有会被 GitHub 改写的记号", async () => {
    const refused = await probe({ refusal: "GITHUB_REFUSED HTTP 403" });
    expect(refused.said).toContain("OPS_PROJECT_GITHUB_STOPPED GITHUB_REFUSED HTTP 403\n");
    expect(refused.said).toContain("## [error]没有送出去");
    expect(refused.said).not.toContain("##[");
    expect(refused.status).toBe(1);
    const unknown = await probe({ refusal: `broke on ${REPOSITORY}` });
    expect(unknown.said).toContain("OPS_PROJECT_GITHUB_STOPPED PROBE_BROKE\n");
    expect(unknown.said).not.toContain("somebody");
  });

  it("没配置、或者认不准哪个是测试仓库时，什么都不碰", async () => {
    const missing = await probe({ configured: false });
    expect(missing.said).toContain("OPS_PROJECT_GITHUB_STOPPED PROJECTS_GITHUB_NOT_CONFIGURED");
    const unclear = await probe({ repositories: (one) => [one, one] });
    expect(unclear.said).toContain("OPS_PROJECT_GITHUB_STOPPED TEST_REPOSITORY_UNCLEAR_2");
    for (const { status, computers } of [missing, unclear]) {
      expect(status).toBe(1);
      expect(computers.calls).toEqual([]);
    }
  });
});
