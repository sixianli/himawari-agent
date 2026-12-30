import { execFile } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, open, rm, stat } from "node:fs/promises";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo, createServer as createTcpServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  type GatewayAuthenticationContext,
  ModelEgress,
  type ProjectLineRecord,
} from "@himawari-agent/application";
import {
  computerNames,
  computerOwnerKey,
  type EgressSubmission,
  type ProjectLine,
  parseUserComputerConfig,
  projectLineKey,
  serveUserComputers,
  UserComputerClient,
  UserComputerError,
  UserComputerManager,
} from "@himawari-agent/runtime-sandbox";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type ProjectModelOutcome,
  serveProjectModelRelay,
} from "../../apps/agent-service/src/production-project-model-relay.ts";
import {
  ProjectPi,
  type ProjectPiSettings,
} from "../../apps/agent-service/src/production-project-pi.ts";
import { ProductionProjectProgram } from "../../apps/agent-service/src/production-project-program.ts";
import { REPORT_WORDING } from "../../apps/agent-service/src/production-projects.ts";
import {
  type AcceptanceReport,
  projectAcceptanceExtension,
} from "../../apps/agent-service/src/project-acceptance-extension.ts";
import { collectRun, remotePiBench, runtimeRequest } from "../support/remote-pi-bench.ts";

const run = promisify(execFile);
const placeholderKey = randomBytes(32);
const egress = new ModelEgress({
  key: async () => placeholderKey,
  sign: (key, message) => new Uint8Array(createHmac("sha256", key).update(message).digest()),
});
const image = process.env["HIMAWARI_PROJECT_COMPUTER_IMAGE"] ?? "";
const enabled = process.env["HIMAWARI_COMPUTER_QUALIFICATION"] === "1" && image !== "";
const projectDescribe = enabled ? describe : describe.skip;
const runtime = process.env["HIMAWARI_COMPUTER_RUNTIME"] ?? "runc";
const docker = process.env["HIMAWARI_CONTAINER_DOCKER_CLI"] ?? "/usr/bin/docker";
const MIB = 1024 * 1024;
const KEEP_AFTER_USE_MS = 1000;
const REAL_KEY = `real-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
const MODEL = "test-model";
const ANSWER = "PROJECT-LINE-ANSWER";
const PI_SETTINGS: ProjectPiSettings = {
  extension: "export default () => {};",
  model: {
    id: MODEL,
    api: "openai-completions",
    reasoning: false,
    input: ["text"],
    contextWindow: 200_000,
    maxTokens: 8192,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
  thinkingLevel: "off",
  instructions: "PROJECT-INSTRUCTIONS",
};
const RUN_COMMAND = /RUN\[([^\]]*)\]/u;

interface Asked {
  readonly messages: readonly { readonly role: string; readonly content?: unknown }[];
  readonly tools?: readonly { readonly function: { readonly name: string } }[];
}

const CHECK_SITE = /CHECK\[([^\]]*)\]/u;
const EVIDENCE = /证据编号 (E[0-9a-f]{6})/gu;

function checkStep({ messages, tools = [] }: Asked, site: string) {
  const named = (ending: string) =>
    tools.find(({ function: { name } }) => name.endsWith(ending))?.function.name ?? ending;
  const results = messages.filter(({ role }) => role === "tool");
  const steps = [
    {
      name: "bash",
      arguments: { command: "(setsid python3 -m http.server 8137 >/dev/null 2>&1 &); sleep 1" },
    },
    { name: named("browser_navigate"), arguments: { url: "http://127.0.0.1:8137/" } },
    { name: named("browser_snapshot"), arguments: {} },
    { name: named("browser_take_screenshot"), arguments: { type: "png", scale: "css" } },
    { name: named("browser_navigate"), arguments: { url: site } },
    { name: named("browser_snapshot"), arguments: {} },
    {
      name: "acceptance_report",
      arguments: {
        requirement: 1,
        outcome: "met",
        reason: "打开看过",
        evidence: [...JSON.stringify(results).matchAll(EVIDENCE)].map((match) => match[1]).slice(2),
      },
    },
  ];
  return steps[results.length];
}

function toolCall(body: string): object | undefined {
  const asked = JSON.parse(body) as Asked;
  const { messages } = asked;
  const site = CHECK_SITE.exec(JSON.stringify(messages))?.[1];
  const command =
    messages.at(-1)?.role === "user"
      ? RUN_COMMAND.exec(JSON.stringify(messages.at(-1)?.content))?.[1]
      : undefined;
  const call = site
    ? checkStep(asked, site)
    : command === undefined
      ? undefined
      : { name: "bash", arguments: { command } };
  return (
    call && {
      index: 0,
      id: `call-${messages.length}`,
      type: "function",
      function: { name: call.name, arguments: JSON.stringify(call.arguments) },
    }
  );
}

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const listen = (server: Server | ReturnType<typeof createTcpServer>, host: string) =>
  new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => resolve((server.address() as AddressInfo).port));
  });

const close = (server: { close(done: () => void): unknown }) =>
  new Promise<void>((resolve) => server.close(() => resolve()));

function hostAddress(): string {
  for (const addresses of Object.values(networkInterfaces()))
    for (const address of addresses ?? [])
      if (!address.internal && address.family === "IPv4") return address.address;
  return "127.0.0.1";
}

projectDescribe("项目电脑（真实 Docker）", () => {
  const suffix = Math.random().toString(16).slice(2, 10);
  const ownerId = `project-owner-${suffix}`;
  const first: ProjectLine = { ownerId, project: "shop", line: "one" };
  const second: ProjectLine = { ownerId, project: "shop", line: "two" };
  const outcomes: ProjectModelOutcome[] = [];
  const upstreamKeys: string[] = [];
  let root = "";
  let clock = Date.now();
  let availableMemory = Number.MAX_SAFE_INTEGER;
  let freeDisk = Number.MAX_SAFE_INTEGER;
  let manager: UserComputerManager;
  let client: UserComputerClient;
  const submissions: EgressSubmission[] = [];
  const reviewing = new AbortController();
  let stopServing = async () => {};
  let upstream: Server;
  let relay: Awaited<ReturnType<typeof serveProjectModelRelay>> | undefined;
  let hostService: Server;

  const settings = () =>
    parseUserComputerConfig({
      schemaVersion: "user-computers.v1",
      docker: { executable: docker, host: "unix:///var/run/docker.sock" },
      runtime,
      image: { reference: null, digest: image },
      stateDirectory: path.join(root, "state"),
      socket: { path: path.join(root, "computers.sock"), groupId: null },
      disk: { mode: "loop", sizeBytes: 64 * MIB, draftSizeBytes: 64 * MIB },
      resources: { memoryBytes: 512 * MIB, cpus: 1, maxProcesses: 256 },
      admission: { startBytes: 64 * MIB, reserveBytes: 0, waitMs: 1500, pollMs: 250 },
      idle: {
        stopAfterMs: 15 * 60 * 1000,
        browserStopAfterMs: 259_200_000,
        checkIntervalMs: 60_000,
        staleAfterMs: 30 * 86_400_000,
        draftAbandonAfterMs: 86_400_000,
      },
      commandTimeoutMs: 60_000,
      stopGraceSeconds: 1,
      beforeStop: null,
      hostPaths: { runtimeRoots: [path.join(root, "runtimes")], seedRoots: [] },
      projects: {
        image: { reference: null, digest: image },
        resources: {
          memoryBytes: 2048 * MIB,
          maxProcesses: 1024,
          cpuShares: 128,
          oomScoreAdjust: 500,
          runBytes: 64 * MIB,
          sharedMemoryBytes: 256 * MIB,
        },
        disk: { sizeBytes: 2048 * MIB, startBytes: 256 * MIB, reserveBytes: 1024 * MIB },
        network: { pool: "10.232.0.0/16", proxyPort: 3128, reviewWaitMs: 5_000 },
        relaySocket: path.join(root, "models.sock"),
        keepAfterUseMs: KEEP_AFTER_USE_MS,
      },
    });

  const start = async () => {
    const config = settings();
    manager = new UserComputerManager(config, {
      now: () => clock,
      availableMemoryBytes: async () => availableMemory,
      freeDiskBytes: async () => freeDisk,
    });
    await manager.resumeProjects();
    const server = await serveUserComputers(manager, config.socket.path);
    stopServing = async () => {
      const stopped = close(server);
      await manager.close();
      await stopped;
    };
    client = new UserComputerClient(config.socket.path);
  };

  const shell = async (line: ProjectLine, script: string, seconds = 120) => {
    const result = await client.exec({
      ownerId: line.ownerId,
      project: { project: line.project, line: line.line },
      argv: ["bash", "-c", script],
      allowedDomains: ["*"],
      deadlineAt: new Date(clock + seconds * 1000).toISOString(),
      maxOutputBytes: MIB,
    });
    return {
      exitCode: result.exitCode,
      stdout: decode(result.stdout),
      stderr: decode(result.stderr),
    };
  };

  const pi = (line: ProjectLine, settings: ProjectPiSettings = PI_SETTINGS) =>
    new ProjectPi(
      { computers: { exec: (input) => client.exec(input) }, now: () => clock },
      line,
      settings,
    );

  const container = (line: ProjectLine) =>
    computerNames(projectLineKey(computerOwnerKey(line.ownerId), line.project, line.line))
      .container;

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "himawari-project-"));
    await mkdir(path.join(root, "runtimes"), { recursive: true });
    upstream = createServer((request, response) => {
      upstreamKeys.push(String(request.headers.authorization));
      let body = "";
      request.on("data", (data) => {
        body += data;
      });
      request.once("end", () => {
        const call = toolCall(body);
        response.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (body: object) => response.write(`data: ${JSON.stringify(body)}\n\n`);
        chunk({
          id: "c",
          object: "chat.completion.chunk",
          model: MODEL,
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                ...(call ? { tool_calls: [call] } : { content: ANSWER }),
              },
              finish_reason: null,
            },
          ],
        });
        chunk({
          id: "c",
          object: "chat.completion.chunk",
          model: MODEL,
          choices: [{ index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" }],
        });
        chunk({
          id: "c",
          object: "chat.completion.chunk",
          model: MODEL,
          choices: [],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 7,
            prompt_tokens_details: { cached_tokens: 40 },
          },
        });
        response.end("data: [DONE]\n\n");
      });
    });
    const upstreamPort = await listen(upstream, "127.0.0.1");
    relay = await serveProjectModelRelay(
      {
        maximumRequestBytes: 8 * MIB,
        exchange: () => egress.exchange(),
        admit: async (line) =>
          line.ownerId === ownerId
            ? {
                allowed: true,
                model: MODEL,
                baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
                secret: REAL_KEY,
                signal: new AbortController().signal,
                answered: () => undefined,
                settle: async (outcome) => {
                  outcomes.push(outcome);
                },
              }
            : { allowed: false, httpStatus: 403, code: "NO", message: "no" },
      },
      path.join(root, "models.sock"),
    );
    hostService = createServer((_request, response) => response.end("HOST-ONLY-SECRET"));
    await start();
    client.reviewEgress(
      ownerId,
      async (submission) => {
        submissions.push(submission);
        return new URL(submission.url).pathname.endsWith("/git-upload-pack")
          ? { action: "allow" }
          : { action: "deny", reason: "LEAVES_SOMETHING_BEHIND" };
      },
      reviewing.signal,
    );
  }, 600_000);

  afterAll(async () => {
    reviewing.abort();
    await manager?.deleteComputer(ownerId).catch(() => undefined);
    await stopServing();
    await relay?.close();
    for (const server of [upstream, hostService]) if (server?.listening) await close(server);
    if (root) await rm(root, { recursive: true, force: true });
  }, 120_000);

  it("正向：能联网装系统软件、装依赖、拉代码；里面装的是官方 Pi、git 和 gh", async () => {
    const result = await shell(
      first,
      `set -e
      pi --version; gh --version | head -1; git --version
      apt-get update -qq >/dev/null && apt-get install -y -qq figlet >/dev/null
      mkdir -p "$HOME/work" && cd "$HOME/work" && npm init -y >/dev/null && npm install --no-audit --no-fund is-odd@3.0.1 >/dev/null
      node -e 'console.log("npm", require("is-odd")(3))'
      pip install -q six==1.16.0 && python3 -c 'import six; print("pip", six.__version__)'
      git clone -q --depth 1 https://github.com/octocat/Hello-World.git cloned && ls cloned
      figlet -v >/dev/null; command -v figlet`,
      600,
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain("npm true");
    expect(result.stdout).toContain("pip 1.16.0");
    expect(result.stdout).toContain("README");
    expect(result.stdout).toMatch(/\/figlet$/m);
  }, 900_000);

  it("[ADR-0376] 正向：出口看得见 https 以后，各种装包、下载工具照样能用，提交类只有拉代码", async () => {
    submissions.length = 0;
    const steps = {
      curl: "curl -fsS https://pypi.org/simple/six/ | grep -c six",
      wget: "wget -qO- https://pypi.org/simple/six/ | grep -c six",
      python:
        "python3 -c 'import urllib.request; print(urllib.request.urlopen(\"https://pypi.org/simple/six/\").status)'",
      node: "node -e 'fetch(\"https://registry.npmjs.org/is-odd\").then((answer) => { if (!answer.ok) process.exit(1); })'",
      npm: 'mkdir -p "$HOME/tools" && cd "$HOME/tools" && npm init -y && npm install --no-audit --no-fund is-even@1.0.0',
      uv: 'pip install -q uv==0.9.18 && uv venv -q "$HOME/uv" && VIRTUAL_ENV="$HOME/uv" uv pip install -q requests==2.32.5 && "$HOME/uv/bin/python" -c \'import requests; requests.get("https://pypi.org/simple/six/").raise_for_status()\'',
      go: `a="$(dpkg --print-architecture)"
        mkdir -p "$HOME/go-toolchain" && cd "$HOME/go-toolchain" && curl -fsSL "https://go.dev/dl/go1.25.5.linux-$a.tar.gz" | tar -xz && export GOROOT="$HOME/go-toolchain/go"
        mkdir -p "$HOME/go-try" && cd "$HOME/go-try" && printf 'module try\\ngo 1.25\\n' > go.mod && printf 'package main\\nimport "rsc.io/quote"\\nfunc main() { println(quote.Hello()) }\\n' > main.go
        "$GOROOT/bin/go" get rsc.io/quote@v1.5.2 && "$GOROOT/bin/go" run .`,
      cargo: `curl -fsSL -o "$HOME/rustup-init" "https://static.rust-lang.org/rustup/dist/$(uname -m)-unknown-linux-gnu/rustup-init" && chmod +x "$HOME/rustup-init"
        "$HOME/rustup-init" -y --quiet --profile minimal --default-toolchain 1.92.0 --no-modify-path && export PATH="$HOME/.cargo/bin:$PATH"
        cd "$HOME" && cargo new --quiet --lib cargo-try && cd cargo-try && cargo add --quiet itoa@1.0.15 && cargo check --quiet`,
      git: 'git clone -q --depth 1 https://github.com/octocat/Hello-World.git "$HOME/again" && ls "$HOME/again"',
    };
    const wanted = process.env["HIMAWARI_PROJECT_COMPUTER_TOOLS"]?.split(",") ?? Object.keys(steps);
    const failed: string[] = [];
    for (const [name, script] of Object.entries(steps)) {
      if (!wanted.includes(name)) continue;
      const result = await shell(first, `set -e\n${script}`, 600);
      if (result.exitCode !== 0) failed.push(`${name}: ${result.stdout}${result.stderr}`);
    }
    expect(failed).toEqual([]);
    expect(
      submissions
        .map(({ url }) => url)
        .filter((url) => !new URL(url).pathname.endsWith("/git-upload-pack")),
    ).toEqual([]);
  }, 1_200_000);

  it("[ADR-0376] 反向：会在对方那里留下东西的请求送不出去，里面的程序收到原因；Himawari 没答也不放行", async () => {
    submissions.length = 0;
    const post = "curl -sS -w '\\n%{http_code}' -d 'name=himawari' https://pypi.org/simple/six/";
    const refused = await shell(first, post);
    expect(refused.stdout).toMatch(/由主对话问用户[\s\S]*\n403$/u);
    expect(submissions).toMatchObject([
      { line: first, method: "POST", url: "https://pypi.org/simple/six/", body: "name=himawari" },
    ]);
    const stranger: ProjectLine = { ownerId: `${ownerId}-silent`, project: "shop", line: "one" };
    const silent = await shell(stranger, post);
    expect(silent.stdout).toMatch(/没能判断[\s\S]*\n403$/u);
    await manager.deleteComputer(stranger.ownerId);
  }, 300_000);

  it("正向：官方 Pi 用替身钥匙发模型请求，真钥匙在出口外面才换上，用量记下来；反向：电脑里翻不出真钥匙", async () => {
    const { runtime } = remotePiBench(pi(first), "hello");
    const events = await collectRun(runtime, runtimeRequest("run-1"));
    expect(events.at(-1)).toMatchObject({
      type: "runtime.completed",
      output: { contentRef: `answer:${ANSWER}` },
    });
    expect(new Set(upstreamKeys)).toEqual(new Set([`Bearer ${REAL_KEY}`]));
    expect(outcomes[0]).toEqual({
      kind: "used",
      complete: true,
      usage: { inputTokens: 60, outputTokens: 7, cacheReadTokens: 40, cacheWriteTokens: 0 },
    });
    const searched = await shell(
      first,
      `{ cat /proc/[0-9]*/environ; cat /proc/[0-9]*/cmdline; } 2>/dev/null | tr '\\0' '\\n' > /tmp/processes
      found="$(grep -c -F '${REAL_KEY.slice(0, 12)}''${REAL_KEY.slice(12)}' /tmp/processes)"
      files="$(grep -rlsF '${REAL_KEY.slice(0, 12)}''${REAL_KEY.slice(12)}' "$HOME" /etc /run /tmp /var /root | wc -l)"
      placeholder="$(grep -rlsF not-a-key "$HOME/.pi" | wc -l)"
      echo "$found $files $placeholder"`,
    );
    expect(searched.stdout.trim()).toBe("0 0 1");
  }, 300_000);

  it("正向：别的调用结束以后 Pi 还在跑；电脑管理重启换版本时 Pi 不断，出口接着能用", async () => {
    const before = await shell(
      first,
      "cat /run/himawari/work/pi.pid; ps -o lstart= -p $(cat /run/himawari/work/pi.pid)",
    );
    expect(before.exitCode).toBe(0);
    await stopServing();
    await start();
    const asked = outcomes.length;
    const events = await collectRun(
      remotePiBench(pi(first), "again").runtime,
      runtimeRequest("run-2"),
    );
    expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
    const { stdout } = await run(docker, [
      "exec",
      container(first),
      "bash",
      "-c",
      "cat /run/himawari/work/pi.pid; ps -o lstart= -p $(cat /run/himawari/work/pi.pid)",
    ]);
    expect(stdout.trim()).toBe(before.stdout.trim());
    expect(outcomes.length).toBeGreaterThan(asked);
  }, 300_000);

  it("遥控：电脑管理在 Pi 干活时重启，过程接着报到完；反向：叫停以后没做完的命令不再有动作", async () => {
    let restarting: Promise<void> | undefined;
    const working = remotePiBench(pi(first), "RUN[sleep 4; echo made > made.txt]").runtime;
    const events = await collectRun(working, runtimeRequest("run-3"), ({ type }) => {
      if (type === "runtime.tool_intent") restarting ??= stopServing().then(start);
    });
    await restarting;
    expect(events.at(-1)).toMatchObject({ type: "runtime.completed" });
    expect((await shell(first, 'cat "$HOME/work/made.txt"')).stdout).toBe("made\n");
    const stopped = remotePiBench(pi(first), "RUN[sleep 5; echo late > late.txt]").runtime;
    const ended = await collectRun(stopped, runtimeRequest("run-4"), (event) => {
      if (event.type === "runtime.tool_intent") void stopped.cancel(event.runId, "run_cancelled");
    });
    expect(ended.at(-1)).toMatchObject({ type: "runtime.cancelled" });
    const asks = outcomes.length;
    const late = await shell(first, 'sleep 6; ls "$HOME/work"');
    expect(late.stdout).toContain("made.txt");
    expect(late.stdout).not.toContain("late.txt");
    expect(outcomes).toHaveLength(asks);
  }, 300_000);

  it("正向：验的人是另一份 Pi，在单独一份代码里用真浏览器打开网页、截图、附证据记结果，也打得开外面的网站；反向：没提交的改动它看不到，做的人的对话不受影响", async () => {
    const prepared = await shell(
      first,
      `set -e
      mkdir -p "$HOME/work" && cd "$HOME/work" && git init -q
      echo '<title>LEDGER</title><h1>SAVED-PAGE</h1>' > index.html
      git add index.html && git -c user.name=t -c user.email=t@t commit -q -m page
      echo '<h1>NOT-COMMITTED</h1>' > index.html
      git rev-parse HEAD`,
    );
    expect(prepared.exitCode, prepared.stderr).toBe(0);
    const reports: AcceptanceReport[] = [];
    const before = await shell(first, "cat /run/himawari/work/pi.pid");
    const { runtime } = remotePiBench(
      pi(first, {
        ...PI_SETTINGS,
        model: { ...PI_SETTINGS.model, input: ["text", "image"] },
        check: {
          name: "check-0123456789ab",
          commit: prepared.stdout.trim(),
        },
        extension: projectAcceptanceExtension({ requirements: 1, wording: REPORT_WORDING }),
      }),
      "CHECK[https://example.com/]",
      {
        onToolResult: async (_request, { toolName, result, isError }) => {
          if (toolName === "acceptance_report" && !isError)
            reports.push((result as { readonly details: AcceptanceReport }).details);
        },
      },
    );
    const events = await collectRun(runtime, runtimeRequest("run-check"));
    expect(events.at(-1), JSON.stringify(reports)).toMatchObject({ type: "runtime.completed" });
    expect(reports).toHaveLength(1);
    const [page, picture, , outside] = reports[0]?.evidence ?? [];
    expect(page?.text).toContain("SAVED-PAGE");
    expect(page?.text).not.toContain("NOT-COMMITTED");
    expect(picture?.images[0]?.data.length).toBeGreaterThan(1000);
    expect(outside?.text).toContain("Example Domain");
    expect((await shell(first, "cat /run/himawari/work/pi.pid")).stdout).toBe(before.stdout);
    expect((await shell(first, 'cat "$HOME/work/index.html"')).stdout).toContain("NOT-COMMITTED");
  }, 300_000);

  it("正向：在 App 里打开跑着的程序，只听本机的也看得到，电脑管理重启换版本后还看得到；反向：别的线打不开它，没在听的端口打不开", async () => {
    const program = new ProductionProjectProgram({
      ownerId,
      projects: {
        lineOf: async (threadId) =>
          ({
            threadId,
            projectId: first.project,
            checksThreadId: null,
          }) as unknown as ProjectLineRecord,
        doing: () => undefined,
      },
      computers: { exec: (input) => client.exec(input), door: (input) => client.door(input) },
      now: () => clock,
    });
    const authentication = { ownerId } as unknown as GatewayAuthenticationContext;
    const at = (line: ProjectLine) => ({ authentication, threadId: line.line, version: null });
    await shell(
      first,
      `mkdir -p "$HOME/work/.claude" && cd "$HOME/work" && echo OPEN-ME > hello.txt && echo '${JSON.stringify(
        {
          version: "0.0.1",
          configurations: [
            {
              name: "web",
              runtimeExecutable: "python3",
              runtimeArgs: ["-m", "http.server", "8231", "--bind", "127.0.0.1"],
              port: 8231,
            },
          ],
        },
      )}' > .claude/launch.json`,
    );
    expect(await program.look(at(first))).toMatchObject({ programs: [{ state: "stopped" }] });
    expect(await program.open(at(first))).toMatchObject({
      state: "known",
      programs: [{ name: "web", url: "http://localhost:8231", state: "ready" }],
    });
    const visit = async () => {
      const socket = await program.connect({ ...at(first), port: 8231 });
      return new Promise<string>((resolve, reject) => {
        const outgoing = httpRequest(
          { path: "/hello.txt", createConnection: () => socket as never },
          (response) => {
            let body = "";
            response.on("data", (data) => {
              body += data;
            });
            response.once("end", () => resolve(body.trim()));
          },
        );
        outgoing.once("error", reject);
        outgoing.once("socket", (used) => used.resume());
        outgoing.end();
      });
    };
    expect(await visit()).toBe("OPEN-ME");
    await shell(
      first,
      `cd "$HOME/work" && git init -q . && git add --all && git -c user.name=a -c user.email=a@localhost commit -q -m one && git tag himawari-1 && echo NEWER > hello.txt`,
    );
    expect(await program.open({ ...at(first), version: 1 })).toMatchObject({
      programs: [{ state: "ready" }],
    });
    expect(await visit()).toBe("OPEN-ME");
    expect(await program.open(at(first))).toMatchObject({ programs: [{ state: "ready" }] });
    expect(await visit()).toBe("NEWER");
    await stopServing();
    await start();
    expect(await visit()).toBe("NEWER");
    await expect(program.connect({ ...at(first), port: 8232 })).rejects.toMatchObject({
      statusCode: 409,
    });
    await shell(second, "true");
    await expect(program.connect({ ...at(second), port: 8231 })).rejects.toMatchObject({
      statusCode: 409,
    });
  }, 300_000);

  it("反向：连不到生产机自己的服务、内网地址、云主机的元数据和别的线", async () => {
    const hostPort = await listen(hostService, "0.0.0.0");
    await shell(
      second,
      "cd /tmp && (setsid python3 -m http.server 8080 >/dev/null 2>&1 &) ; sleep 1",
    );
    expect(await (await fetch(`http://127.0.0.1:${hostPort}/`)).text()).toBe("HOST-ONLY-SECRET");
    expect((await shell(second, "curl -s -m 5 http://127.0.0.1:8080/")).stdout).toContain(
      "Directory listing",
    );
    const address = (
      await run(docker, [
        "inspect",
        "--format",
        "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.Gateway}}{{end}}",
        container(second),
      ])
    ).stdout.trim();
    const [neighbour, gateway] = address.split(" ");
    const own = (
      await run(docker, [
        "inspect",
        "--format",
        "{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}",
        container(first),
      ])
    ).stdout.trim();
    const targets = [
      `127.0.0.1:${hostPort}`,
      `${hostAddress()}:${hostPort}`,
      `${own}:${hostPort}`,
      `${gateway}:${hostPort}`,
      `${neighbour}:8080`,
      "169.254.169.254:80",
    ];
    for (const target of targets) {
      const result = await shell(
        first,
        `curl -s -m 5 http://${target}/ ; echo; curl -s -m 5 --proxy "$HTTP_PROXY" --noproxy '' http://${target}/ ; echo; curl -s -m 5 --noproxy '*' http://${target}/; true`,
      );
      expect(result.stdout, target).not.toContain("HOST-ONLY-SECRET");
      expect(result.stdout, target).not.toContain("Directory listing");
    }
    const direct = await shell(
      first,
      "curl -s -m 5 --noproxy '*' -o /dev/null -w '%{http_code}' https://example.com/; true",
    );
    expect(direct.stdout).toBe("000");
  }, 300_000);

  it("反向：别的线看不到这条线的文件；这条线冒充不了别的线", async () => {
    await shell(first, 'echo line-one-only > "$HOME/work/private.txt"');
    const peeked = await shell(
      second,
      "grep -rlsF line-one-only /home /tmp /var /root /etc | wc -l",
    );
    expect(peeked.stdout.trim()).toBe("0");
    const stranger: ProjectLine = { ownerId: `${ownerId}-other`, project: "shop", line: "one" };
    const forged = Buffer.from(JSON.stringify(first)).toString("base64url");
    const refused = await shell(
      stranger,
      `curl -s -m 20 -H 'x-himawari-project-line: ${forged}' -d '{"model":"${MODEL}"}' http://relay.himawari.internal/v1/chat/completions`,
    );
    expect(refused.stdout).toContain('"NO"');
    await manager.deleteComputer(stranger.ownerId);
  }, 300_000);

  it("正向：休眠再开，装好的系统软件、依赖和文件都在；反向：刚用过的线不会被别的电脑挤掉", async () => {
    availableMemory = 0;
    await expect(
      client.exec({
        ownerId,
        argv: ["true"],
        allowedDomains: [],
        deadlineAt: new Date(clock + 5000).toISOString(),
        maxOutputBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: "COMPUTER_WAITING_FOR_MEMORY" });
    availableMemory = Number.MAX_SAFE_INTEGER;
    clock += 16 * 60 * 1000;
    await manager.stopIdle();
    const { stdout } = await run(docker, [
      "inspect",
      "--format",
      "{{.State.Running}}",
      container(first),
    ]);
    expect(stdout.trim()).toBe("false");
    const woken = await shell(
      first,
      'command -v figlet && cat "$HOME/work/private.txt" && ls "$HOME/work/node_modules" && python3 -c "import six" && dpkg -s figlet | grep Status',
    );
    expect(woken.exitCode, woken.stderr).toBe(0);
    expect(woken.stdout).toContain("line-one-only");
    expect(woken.stdout).toContain("install ok installed");
  }, 300_000);

  it("[ADR-0414-D11] 用得多的，下次开机给大一点，文件都在；反向：没用多少的别的项目还是平常那么大", async () => {
    const given = async (line: ProjectLine) =>
      Number(
        (await run(docker, ["inspect", "--format", "{{.HostConfig.Memory}}", container(line)]))
          .stdout,
      ) / MIB;
    const other: ProjectLine = { ownerId, project: "small", line: "one" };
    await shell(other, "true");
    expect(await given(first)).toBe(2048);
    const busy = shell(
      first,
      `python3 -c "import time; held = b'x' * ${1500 * MIB}; time.sleep(8)"`,
    );
    const watched = setInterval(() => void manager.watchLineMemory(), 500);
    expect((await busy).exitCode).toBe(0);
    clearInterval(watched);
    clock += 16 * 60 * 1000;
    await manager.stopIdle();
    const woken = await shell(first, 'cat "$HOME/work/private.txt"');
    expect(woken.stdout).toContain("line-one-only");
    expect(await given(first)).toBeGreaterThan(2048);
    await shell(other, "true");
    expect(await given(other)).toBe(2048);
    expect(await client.closeProject({ ownerId, project: "small" })).toEqual({ closed: 1 });
  }, 300_000);

  it("正向：留作起点以后，新开的线不用重装；反向：新线改的东西不影响原来那条，收掉一条线不影响别的", async () => {
    await shell(second, 'rm -f "$HOME/work/private.txt"');
    expect(await client.keepProjectLine(first)).toEqual({ kept: true });
    const third: ProjectLine = { ownerId, project: "shop", line: "three" };
    const started = await shell(
      third,
      'command -v figlet && ls "$HOME/work/node_modules" && apt-get remove -y -qq figlet >/dev/null && echo changed > "$HOME/work/private.txt"',
    );
    expect(started.exitCode, started.stderr).toBe(0);
    const untouched = await shell(first, 'command -v figlet && cat "$HOME/work/private.txt"');
    expect(untouched.stdout).toContain("line-one-only");
    expect(await client.closeProjectLine(third)).toEqual({ closed: true });
    expect(await client.closeProjectLine(third)).toEqual({ closed: false });
    expect((await shell(first, "command -v figlet")).exitCode).toBe(0);
    const elsewhere = await shell({ ownerId, project: "blog", line: "one" }, "command -v figlet");
    expect(elsewhere.exitCode).not.toBe(0);
    expect(await client.closeProject({ ownerId, project: "blog" })).toEqual({ closed: 1 });
  }, 600_000);

  it("聊天忙时项目电脑让出处理器：两边抢的时候，平时的电脑拿到大头", async () => {
    const weights = async (name: string) =>
      Number(
        (await run(docker, ["inspect", "--format", "{{.HostConfig.CpuShares}}", name])).stdout,
      );
    await client.exec({
      ownerId,
      argv: ["true"],
      allowedDomains: [],
      deadlineAt: new Date(clock + 60_000).toISOString(),
      maxOutputBytes: 1024,
    });
    const project = await weights(container(first));
    expect(project).toBe(128);
    expect(
      await weights(computerNames(computerOwnerKey(ownerId)).container),
    ).toBeGreaterThanOrEqual(project * 4);
    const spin =
      "timeout 6 sh -c 'for i in $(seq 1 $(nproc)); do (n=0; while :; do n=$((n+1)); done) & done; wait'";
    const [, ordinary] = await Promise.all([
      shell(first, `${spin}; true`),
      (async () => {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const script =
          "s=$(date +%s%N); i=0; while [ $i -lt 200000 ]; do i=$((i+1)); done; e=$(date +%s%N); echo $(( (e-s)/1000000 ))";
        const result = await client.exec({
          ownerId,
          argv: ["sh", "-c", script],
          allowedDomains: [],
          deadlineAt: new Date(clock + 60_000).toISOString(),
          maxOutputBytes: 1024,
        });
        return Number(decode(result.stdout));
      })(),
    ]);
    const alone = await client.exec({
      ownerId,
      argv: [
        "sh",
        "-c",
        "s=$(date +%s%N); i=0; while [ $i -lt 200000 ]; do i=$((i+1)); done; e=$(date +%s%N); echo $(( (e-s)/1000000 ))",
      ],
      allowedDomains: [],
      deadlineAt: new Date(clock + 60_000).toISOString(),
      maxOutputBytes: 1024,
    });
    expect(ordinary).toBeLessThan(Number(decode(alone.stdout)) * 2.5);
  }, 120_000);

  it("反向：项目电脑只收项目的请求形状，机器磁盘不够时写明在等磁盘", async () => {
    const request = {
      ownerId,
      project: { project: "shop", line: "one" },
      argv: ["true"],
      deadlineAt: new Date(clock + 60_000).toISOString(),
      maxOutputBytes: 1024,
    };
    for (const wrong of [
      { ...request, allowedDomains: [] },
      { ...request, allowedDomains: ["example.com"] },
      { ...request, allowedDomains: ["*"], computer: "browser" as const },
      { ...request, allowedDomains: ["*"], draft: "run-1" },
      { ...request, allowedDomains: ["*"], project: { project: "", line: "one" } },
    ])
      await expect(client.exec(wrong)).rejects.toMatchObject({ code: "COMPUTER_REQUEST_INVALID" });
    const config = settings();
    const crowded = new UserComputerManager(
      {
        ...config,
        projects: config.projects && {
          ...config.projects,
          disk: { ...config.projects.disk, reserveBytes: Number.MAX_SAFE_INTEGER / 2 },
        },
      },
      { now: () => clock },
    );
    await expect(
      crowded.exec({
        ...request,
        allowedDomains: ["*"],
        project: { project: "shop", line: "crowded" },
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof UserComputerError && error.code === "COMPUTER_WAITING_FOR_DISK",
    );
    await crowded.close();
  }, 120_000);

  it("正向：旧电脑没用到的空间不算占用，照样开得出来；反向：真快满时停掉正在涨的那台，腾出地方以后文件还在、接着做", async () => {
    const idle = path.join(root, "state", "computers");
    for (let index = 0; index < 20; index++) {
      const directory = path.join(idle, `idle-${index}`);
      await mkdir(directory, { recursive: true });
      const image = await open(path.join(directory, "disk.img"), "w");
      await image.truncate(10 * 1024 * MIB);
      await image.close();
    }
    freeDisk = 4096 * MIB;
    const growing: ProjectLine = { ownerId, project: "disk", line: "growing" };
    const quiet: ProjectLine = { ownerId, project: "disk", line: "quiet" };
    expect((await shell(quiet, "true")).exitCode).toBe(0);
    expect((await shell(growing, "echo kept > ~/kept.txt")).exitCode).toBe(0);
    expect(await manager.relieveDisk()).toBeNull();

    const written = "dd if=/dev/urandom of=$HOME/big bs=1M count=300 2>/dev/null; sync";
    expect((await shell(growing, written)).exitCode).toBe(0);
    freeDisk = 1023 * MIB;
    const key = (line: ProjectLine) =>
      projectLineKey(computerOwnerKey(line.ownerId), line.project, line.line);
    expect(await manager.relieveDisk()).toBe(key(growing));
    const states = new Map((await manager.status()).map((each) => [each.ownerKey, each.state]));
    expect(states.get(key(growing))).toBe("stopped");
    expect(states.get(key(quiet))).toBe("running");
    expect((await shell(quiet, "echo late > ~/late.txt; sync")).exitCode).toBe(0);
    expect(await manager.relieveDisk()).toBeNull();
    await expect(shell(growing, "true")).rejects.toMatchObject({
      code: "COMPUTER_WAITING_FOR_DISK",
    });

    freeDisk = 4096 * MIB;
    expect((await shell(growing, "cat ~/kept.txt; rm ~/big")).stdout.trim()).toBe("kept");
    const image = path.join(idle, key(growing), "disk.img");
    const before = (await stat(image)).blocks * 512;
    freeDisk = 1023 * MIB;
    expect(await manager.relieveDisk()).toBeNull();
    await shell(
      growing,
      "dd if=/dev/urandom of=$HOME/more bs=1M count=360 2>/dev/null; sync; rm ~/more; sync",
    );
    expect(await manager.relieveDisk()).toBe(key(growing));
    expect(before - (await stat(image)).blocks * 512).toBeGreaterThan(200 * MIB);
    freeDisk = Number.MAX_SAFE_INTEGER;
  }, 300_000);
});
