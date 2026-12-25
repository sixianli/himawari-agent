import { execFile, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import { type AddressInfo, createServer as createPlainServer, type LookupFunction } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createMitmCA } from "@anthropic-ai/sandbox-runtime/dist/sandbox/mitm-ca.js";
import { mintLeafCert } from "@anthropic-ai/sandbox-runtime/dist/sandbox/mitm-leaf.js";
import { afterEach, describe, expect, it } from "vitest";
import { UserComputerClient } from "../src/user-computer/client.ts";
import { parseUserComputerConfig } from "../src/user-computer/config.ts";
import { openEgressAuthority } from "../src/user-computer/egress-authority.ts";
import { type EgressReview, EgressReviewDesk } from "../src/user-computer/egress-review.ts";
import {
  GITHUB_PLACEHOLDER_TOKEN,
  type GithubAccessOf,
} from "../src/user-computer/github-egress.ts";
import { UserComputerManager } from "../src/user-computer/manager.ts";
import { serveUserComputers } from "../src/user-computer/protocol.ts";
import { openReviewedEgress } from "../src/user-computer/reviewed-egress.ts";
import { trafficLogClosedAfterTest } from "./traffic-log.ts";

const run = promisify(execFile);
const LINE = { ownerId: "owner-1", project: "ledger", line: "one" };
const ACCESS = { repository: "andy/ledger", branchPrefix: "himawari/one/", token: "ghs_real" };
const cleanups: (() => Promise<unknown> | unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function directory() {
  const made = await mkdtemp(path.join(tmpdir(), "github-egress-"));
  cleanups.push(() => rm(made, { recursive: true, force: true, maxRetries: 5 }));
  return made;
}

const toThisMachine: LookupFunction = (_host, options, callback) => {
  if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
  else callback(null, "127.0.0.1", 4);
};

const git = (folder: string, ...args: string[]) =>
  run("git", ["-C", folder, "-c", "user.name=a", "-c", "user.email=a@a", ...args]);

function backend(root: string, request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? "/", "https://github.com");
  const child = spawn("git", ["http-backend"], {
    env: {
      PATH: process.env["PATH"],
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: "1",
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: request.method,
      CONTENT_TYPE: request.headers["content-type"] ?? "",
      REMOTE_USER: "line",
    },
  });
  request.pipe(child.stdin);
  const out: Buffer[] = [];
  child.stdout.on("data", (data: Buffer) => out.push(data));
  child.once("close", () => {
    const whole = Buffer.concat(out);
    const end = whole.indexOf("\r\n\r\n");
    for (const line of whole.subarray(0, end).toString().split("\r\n")) {
      const [name = "", value = ""] = line.split(/:\s*/u, 2);
      if (name === "Status") response.statusCode = Number.parseInt(value, 10);
      else response.setHeader(name, value);
    }
    response.end(whole.subarray(end + 4));
  });
}

async function github() {
  const root = await directory();
  for (const name of ["andy/ledger", "someone/public"]) {
    const bare = path.join(root, `${name}.git`);
    const seed = await directory();
    await run("git", ["init", "-q", "--bare", "-b", "main", bare]);
    await run("git", ["-C", bare, "config", "http.receivepack", "true"]);
    await run("git", ["init", "-q", "-b", "main", seed]);
    await git(seed, "commit", "-q", "--allow-empty", "-m", "first");
    await git(seed, "push", "-q", bare, "main");
  }
  const heard: { readonly line: string; readonly authorization: string | undefined }[] = [];
  const authority = createMitmCA({});
  const leaves = ["github.com", "api.github.com"].map((name) => mintLeafCert(authority, name));
  const servers = await Promise.all(
    leaves.map(async (leaf) => {
      const server = createServer({ key: leaf.keyPem, cert: leaf.certPem }, (request, response) => {
        const { authorization } = request.headers;
        heard.push({ line: `${request.method} ${request.url}`, authorization });
        if (request.headers.host?.startsWith("api.")) {
          request.resume();
          response.end("{}");
        } else if (request.url?.startsWith("/andy/") && !authorization?.startsWith("Basic ")) {
          response.writeHead(401, { "www-authenticate": 'Basic realm="GitHub"' });
          response.end();
        } else backend(root, request, response);
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      cleanups.push(() => new Promise((resolve) => server.close(resolve)));
      cleanups.push(() => server.closeAllConnections());
      return (server.address() as AddressInfo).port;
    }),
  );
  const commitOf = async (name: string, ref: string) =>
    (await run("git", ["-C", path.join(root, `${name}.git`), "rev-parse", ref])).stdout.trim();
  return {
    heard,
    commitOf,
    roots: authority.certPem,
    site: `https://github.com:${servers[0]}`,
    api: `https://api.github.com:${servers[1]}`,
  };
}

const nobodyJudges: EgressReview = async () => ({
  action: "deny",
  reason: "LEAVES_SOMETHING_BEHIND",
});

const MIB = 1024 * 1024;

async function freePort() {
  const server = createPlainServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const managed = (stateDirectory: string, executable: string, image: object, proxyPort: number) =>
  parseUserComputerConfig({
    schemaVersion: "user-computers.v1",
    docker: { executable, host: null },
    runtime: "runsc",
    image,
    stateDirectory,
    socket: { path: path.join(stateDirectory, "computers.sock"), groupId: null },
    disk: { mode: "directory", sizeBytes: 64 * MIB, draftSizeBytes: 64 * MIB },
    resources: { memoryBytes: 256 * MIB, cpus: 1, maxProcesses: 64 },
    admission: { startBytes: MIB, reserveBytes: MIB, waitMs: 100, pollMs: 50 },
    idle: {
      stopAfterMs: 900_000,
      browserStopAfterMs: 259_200_000,
      checkIntervalMs: 60_000,
      staleAfterMs: 2_592_000_000,
      draftAbandonAfterMs: 86_400_000,
    },
    commandTimeoutMs: 5000,
    stopGraceSeconds: 1,
    beforeStop: null,
    hostPaths: { runtimeRoots: [], seedRoots: [] },
    projects: {
      image,
      resources: {
        memoryBytes: 1024 * MIB,
        maxProcesses: 512,
        cpuShares: 128,
        oomScoreAdjust: 500,
        runBytes: MIB,
        sharedMemoryBytes: MIB,
      },
      disk: { sizeBytes: 1024 * MIB, startBytes: 256 * MIB, reserveBytes: 0 },
      network: { pool: "10.231.0.0/16", proxyPort, reviewWaitMs: 5000 },
      relaySocket: "/run/himawari/project-models.sock",
      keepAfterUseMs: 1000,
    },
  });

async function computer(access: GithubAccessOf, review: EgressReview = nobodyJudges) {
  const hub = await github();
  const { authority, trustDirectory } = await openEgressAuthority(await directory(), Date.now());
  const traffic = await trafficLogClosedAfterTest(
    path.join(await directory(), "traffic.jsonl"),
    cleanups,
  );
  const proxy = await openReviewedEgress({
    host: "127.0.0.1",
    port: 0,
    token: "a".repeat(64),
    line: LINE,
    authority,
    allows: () => true,
    review,
    traffic,
    github: access,
    relay: null,
    lookup: toThisMachine,
    upstreamAuthorities: hub.roots,
  });
  cleanups.push(() => proxy.close());
  const trust = path.join(trustDirectory, "himawari-egress.crt");
  const home = await directory();
  const env = {
    PATH: process.env["PATH"],
    HOME: home,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "maintenance.auto",
    GIT_CONFIG_VALUE_0: "false",
    GIT_AUTHOR_NAME: "a",
    GIT_AUTHOR_EMAIL: "a@a",
    GIT_COMMITTER_NAME: "a",
    GIT_COMMITTER_EMAIL: "a@a",
    GIT_SSL_CAINFO: trust,
    HTTPS_PROXY: proxy.proxyUrl,
  };
  const shell = async (script: string) => {
    const answer = await run("bash", ["-c", script], { cwd: home, env }).then(
      ({ stdout, stderr }) => ({ ok: true, said: stdout + stderr }),
      (error: { readonly stdout: string; readonly stderr: string }) => ({
        ok: false,
        said: error.stdout + error.stderr,
      }),
    );
    return answer;
  };
  const call = (method: string, url: string, sent?: object) =>
    shell(
      `curl -sS --cacert ${trust} -w ' %{http_code}' -H 'Authorization: token ${GITHUB_PLACEHOLDER_TOKEN}' -X ${method} ${sent ? `-d '${JSON.stringify(sent)}'` : ""} '${url}'`,
    ).then(({ said }) => said);
  return { ...hub, home, shell, call, traffic };
}

describe("[ADR-0366] 项目电脑连 GitHub：凭据只在出口换上", () => {
  it("真的 git 拉私有仓库、推自己的分支都行，电脑里一直没有凭据；反向：主分支推不动", async () => {
    const { site, shell, heard, home, commitOf } = await computer(async () => ACCESS);
    const main = await commitOf("andy/ledger", "refs/heads/main");
    expect(
      await shell(
        `git clone -q ${site}/andy/ledger.git code && cd code && git checkout -q -b himawari/one/add && head -c 3000000 /dev/urandom > big && git add -A && git commit -qm 改动 && git push -q origin HEAD`,
      ),
    ).toEqual({ ok: true, said: "" });
    const pushed = (await shell("git -C code rev-parse HEAD")).said.trim();
    expect(await commitOf("andy/ledger", "refs/heads/himawari/one/add")).toBe(pushed);
    const basic = `Basic ${Buffer.from("x-access-token:ghs_real").toString("base64")}`;
    expect(new Set(heard.map(({ authorization }) => authorization))).toEqual(new Set([basic]));
    for (const push of ["HEAD:main", "HEAD:refs/heads/someone-else", "--force HEAD:main"])
      expect((await shell(`cd code && git push -q origin ${push}`)).ok, push).toBe(false);
    expect(await commitOf("andy/ledger", "refs/heads/main")).toBe(main);
    expect(await readFile(path.join(home, "code/.git/config"), "utf8")).not.toContain("ghs_");
  });

  it("反向：拿着这个仓库的凭据碰不到别的仓库：公开的只能看，凭据不带出去，推不了", async () => {
    const { site, api, shell, call, heard, commitOf } = await computer(async () => ACCESS);
    const main = await commitOf("someone/public", "refs/heads/main");
    expect(await shell(`git clone -q ${site}/someone/public.git code`)).toEqual({
      ok: true,
      said: "",
    });
    await call("GET", `${api}/repos/someone/public`);
    expect(heard.length).toBeGreaterThan(2);
    expect(heard.map(({ authorization }) => authorization).filter(Boolean)).toEqual([]);
    const before = heard.length;
    expect(
      (await shell("cd code && git commit -q --allow-empty -m x && git push -q origin HEAD:main"))
        .ok,
    ).toBe(false);
    expect(await call("POST", `${api}/repos/someone/public/pulls`, { head: "x" })).toMatch(/403$/u);
    expect(await call("POST", `${api}/user/repos`, { name: "x" })).toMatch(/403$/u);
    expect(heard).toHaveLength(before);
    expect(await commitOf("someone/public", "refs/heads/main")).toBe(main);
  });

  it("开 PR 换上真凭据；反向：合并、改设置不放行，并说清该怎么办", async () => {
    const { api, call, heard, traffic } = await computer(async () => ACCESS);
    const home = `${api}/repos/andy/ledger`;
    expect(await call("POST", `${home}/pulls`, { head: "himawari/one/add" })).toBe("{} 200");
    expect(heard).toEqual([
      { line: "POST /repos/andy/ledger/pulls", authorization: "Bearer ghs_real" },
    ]);
    expect((await traffic.read()).sites).toEqual([{ host: new URL(api).host, submitted: true }]);
    const merged = await call("PUT", `${home}/pulls/1/merge`, {});
    expect(merged).toContain("合并不由你做");
    expect(merged).toMatch(/403$/u);
    expect(await call("PATCH", home, { private: false })).toMatch(/403$/u);
    expect(
      await call("POST", `${api}/graphql`, { query: "mutation{mergePullRequest(input:{}){x}}" }),
    ).toContain("合并不由你做");
    expect(heard).toHaveLength(1);
  });

  it("拿不到权限时说过一会儿再试、一个字也不送；没接仓库的电脑照平常的规矩先判断", async () => {
    const broken = await computer(async () => {
      throw new Error("down");
    });
    expect(await broken.call("GET", `${broken.api}/repos/andy/ledger`)).toMatch(
      /过一会儿再试一次。\s+503$/u,
    );
    expect(broken.heard).toEqual([]);
    const { host } = new URL(broken.api);
    expect(await broken.traffic.read()).toEqual({
      sites: [],
      blocked: [{ host, method: "GET", path: "/repos/andy/ledger", reason: "NOT_JUDGED" }],
      more: false,
    });
    const asked: string[] = [];
    const none = await computer(
      async () => null,
      async ({ url }) => {
        asked.push(url);
        return { action: "deny", reason: "LEAVES_SOMETHING_BEHIND" };
      },
    );
    expect(await none.call("GET", `${none.api}/repos/someone/public`)).toBe("{} 200");
    expect(await none.call("POST", `${none.api}/repos/someone/public/issues`, {})).toMatch(/403$/u);
    expect(asked).toEqual([`${none.api}/repos/someone/public/issues`]);
    expect(none.heard.map(({ authorization }) => authorization)).toEqual([undefined]);
    expect(await none.traffic.read()).toMatchObject({
      sites: [{ host: new URL(none.api).host, submitted: false }],
      blocked: [{ method: "POST", reason: "LEAVES_SOMETHING_BEHIND" }],
    });
  });

  it("出口问主程序要这条线的权限；反向：答得不完整、没人答都当拿不到，别人的主程序答不了", async () => {
    const desk = new EgressReviewDesk(400);
    const socketPath = path.join(await directory(), "computers.sock");
    const server = await serveUserComputers(
      { reviewEgress: desk.attach.bind(desk) } as never,
      socketPath,
    );
    cleanups.push(() => server.close());
    const stop = new AbortController();
    cleanups.push(() => stop.abort());
    const client = new UserComputerClient(socketPath);
    const { signal } = new AbortController();
    client.reviewEgress("someone-else", nobodyJudges, stop.signal, async () => ACCESS);
    await expect(desk.githubAccess(LINE, signal)).rejects.toThrow("GITHUB_ACCESS_NOT_ANSWERED");
    client.reviewEgress(LINE.ownerId, nobodyJudges, stop.signal, async ({ line }) => {
      if (line === "none") return null;
      return line === "one" ? ACCESS : ({ ...ACCESS, branchPrefix: "" } as never);
    });
    expect(await desk.githubAccess(LINE, signal)).toEqual(ACCESS);
    expect(await desk.githubAccess({ ...LINE, line: "none" }, signal)).toBeNull();
    await expect(desk.githubAccess({ ...LINE, line: "odd" }, signal)).rejects.toThrow(
      "GITHUB_ACCESS_NOT_ANSWERED",
    );
  });

  it("真的电脑管理重新接上一台开着的项目电脑后，它的 GitHub 请求照样问主程序、照样拦合并", async () => {
    const state = await directory();
    const port = await freePort();
    const token = "c".repeat(64);
    const image = { reference: null, digest: `sha256:${"b".repeat(64)}` };
    const docker = path.join(state, "docker");
    const container = JSON.stringify({
      Id: "computer-1",
      State: { Running: true },
      Config: { Labels: { "io.himawari.computer": "line-1" } },
    });
    const network = JSON.stringify({
      Internal: true,
      IPAM: { Config: [{ Gateway: "127.0.0.1", Subnet: "127.0.0.0/8" }] },
    });
    await writeFile(
      docker,
      `#!/bin/sh\ncase "$1 $2" in\n"container ls") echo computer-1 ;;\n"container inspect") echo '${container}' ;;\n"network inspect") echo '${network}' ;;\nesac\n`,
    );
    await chmod(docker, 0o755);
    await mkdir(path.join(state, "computers", "line-1"), { recursive: true });
    await writeFile(
      path.join(state, "computers", "line-1", "state.json"),
      JSON.stringify({ ownerKey: "line-1", project: { line: LINE, image, egressToken: token } }),
    );
    const manager = new UserComputerManager(managed(state, docker, image, port));
    cleanups.push(() => manager.close());
    expect(await manager.resumeProjects()).toEqual(["line-1"]);
    const socketPath = path.join(state, "computers.sock");
    const server = await serveUserComputers(manager, socketPath);
    cleanups.push(() => server.close());
    const stop = new AbortController();
    cleanups.push(() => stop.abort());
    const asked: unknown[] = [];
    new UserComputerClient(socketPath).reviewEgress(
      LINE.ownerId,
      nobodyJudges,
      stop.signal,
      async (line) => {
        asked.push(line);
        return ACCESS;
      },
    );
    const { stdout } = await run("curl", [
      ...["-sS", "-X", "PUT", "-d", "{}", "--max-time", "10", "-w", " %{http_code}"],
      ...["--proxy", `http://srt:${token}@127.0.0.1:${port}`],
      ...["--cacert", path.join(state, "egress-trust", "himawari-egress.crt")],
      "https://api.github.com/repos/andy/ledger/pulls/1/merge",
    ]);
    expect(stdout).toContain("合并不由你做");
    expect(stdout).toMatch(/ 403$/u);
    expect(asked).toEqual([LINE]);
  });
});
