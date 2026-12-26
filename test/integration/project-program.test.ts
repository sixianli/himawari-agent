import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import {
  serveUserComputers,
  UserComputerClient,
  type UserComputerManager,
} from "@himawari-agent/runtime-sandbox";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createWebSocketStream, WebSocket } from "ws";
import { ProductionProjectProgram } from "../../apps/agent-service/src/production-project-program.ts";
import { connectToProgram, join } from "../../packages/runtime-sandbox/src/user-computer/door.ts";
import { ownPort } from "../../packages/runtime-sandbox/test/own-port.ts";
import {
  agentId,
  createThread,
  type Harness,
  harness,
  ownerId,
  type PairedClient,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  send,
  signedRequest,
} from "../fixtures/device-api-harness.ts";
import { localComputers, prepareLocalComputer } from "../support/local-project-computers.ts";

const run = promisify(execFile);
const TEN_MINUTES = 600;
const BIG = 6 * 1024 * 1024;
const PAGE = (word: string) => `
import { createServer } from "node:http";
createServer((request, response) => {
  if (request.url === "/big") return response.end(Buffer.alloc(${BIG}, "a"));
  if (request.url === "/said") return request.pipe(response);
  response.end("${word}:" + process.pid);
}).listen(Number(process.env.PORT), "127.0.0.1");
`;

describe("在 App 里打开项目电脑里跑着的程序", { timeout: 60_000 }, () => {
  const project = "project-shop";
  const line = "thread-line-shop";
  const check = "thread-check-shop";
  const chat = "thread-just-chat";
  let h: Harness;
  let client: PairedClient;
  let served: Server;
  let gateway = 0;
  let door = 0;
  let root = "";
  let home = "";
  let port = 0;
  let doing: "making" | "checking" | undefined;

  beforeAll(async () => {
    root = await mkdtemp(path.join(testTemporaryRoot(), "project-program-"));
    door = await ownPort();
    const socketPath = path.join(root, "computers.sock");
    const doors: Pick<UserComputerManager, "door"> = {
      door: async (input, stream) => {
        const program = await connectToProgram("127.0.0.1", input.port, 5_000, door);
        stream.write(`${JSON.stringify({ ok: true, result: {} })}\n`);
        await join(stream, program);
      },
    };
    served = (await serveUserComputers(doors as UserComputerManager, socketPath)) as Server;
    const remote = new UserComputerClient(socketPath);
    const { exec } = localComputers(async () => ({ home, proxyPort: 9 }));
    h = await harness({
      program: (repository) =>
        new ProductionProjectProgram({
          ownerId,
          projects: {
            lineOf: (threadId) =>
              repository.projects().readLine({ ownerId, agentId, threadId: threadId ?? "" }),
            doing: () => doing,
          },
          computers: { exec, door: (input) => remote.door(input) },
          now: Date.now,
          doorPort: door,
        }),
    });
    client = await pairAndConfirm(h);
    for (const threadId of [line, check, chat]) await createThread(h, threadId);
    const now = h.clock.now();
    const projects = h.repository.projects();
    await projects.placeOrder({
      ownerId,
      agentId,
      projectId: project,
      projectName: "小店",
      orderKey: "order-1",
      contentRef: "payload:order",
      budgetMicros: 1_000_000,
      raisesBudgetOnly: false,
      now,
    });
    const opened = { ownerId, agentId, projectId: project, requirementsRef: null, now };
    await projects.openLine({ ...opened, threadId: line, checksThreadId: null });
    await projects.openLine({ ...opened, threadId: check, checksThreadId: line });
    await h.app.listen({ host: "127.0.0.1", port: 0 });
    gateway = (h.app.server.address() as AddressInfo).port;
  }, 60_000);

  afterAll(async () => {
    await closeDoorOpenedHere();
    await h?.app.close();
    await new Promise((resolve) => served.close(resolve));
    await removeDeviceHarnessDirectories();
    await rm(root, { recursive: true, force: true });
  }, 60_000);

  beforeEach(async () => {
    doing = undefined;
    home = await mkdtemp(path.join(root, "home-"));
    port = await ownPort();
    await prepareLocalComputer(home);
    await mkdir(path.join(home, "work/.claude"), { recursive: true });
    await run("git", ["init", "-q", path.join(home, "work")]);
  });

  afterEach(async () => {
    const records = path.join(home, "live/open");
    const { stdout } = await run("sh", ["-c", `cat ${records}/*.json 2>/dev/null || true`]);
    for (const [, pid] of stdout.matchAll(/"pid":(\d+)/gu))
      try {
        process.kill(-Number(pid), "SIGKILL");
      } catch {}
  });

  const closeDoorOpenedHere = async () => {
    for (const pid of (await readdir("/proc")).filter((name) => /^\d+$/u.test(name))) {
      const command = await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "");
      if (!command.includes(`\0serve\0${door}`)) continue;
      const environment = await readFile(`/proc/${pid}/environ`, "utf8").catch(() => "");
      if (environment.split("\0").some((entry) => entry.startsWith(`HOME=${root}/`)))
        process.kill(Number(pid));
    }
  };
  const write = (file: string, content: string) =>
    writeFile(path.join(home, "work", file), content);
  const launch = (entry: object) =>
    write(
      ".claude/launch.json",
      `{ // 怎么启动\n "version": "0.0.1", "configurations": [${JSON.stringify(entry)},] }`,
    );
  const programPath = (threadId: string, rest = "") =>
    `/api/device/v1/threads/${threadId}/program${rest}`;
  const open = async (threadId = line, query = "") => {
    const response = await send(
      h,
      signedRequest(h, client, {
        method: "POST",
        path: programPath(threadId, "/open"),
        query,
        body: Buffer.from("{}"),
        contentType: "application/json",
      }),
    );
    return { status: response.statusCode, body: response.json() };
  };
  const signedHeaders = (threadId: string, to: number, age = 0) =>
    signedRequest(h, client, {
      method: "GET",
      path: programPath(threadId, "/connection"),
      query: `port=${to}`,
      createdAtSeconds: Math.floor(Date.parse(h.clock.now()) / 1000) - age,
    }).headers;
  const tunnel = (headers: Record<string, string>, threadId = line, query = `port=${port}`) =>
    new WebSocket(`ws://127.0.0.1:${gateway}${programPath(threadId, "/connection")}?${query}`, {
      headers,
    });
  const refusedWith = (socket: WebSocket) =>
    new Promise<number>((resolve) => {
      socket.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
      socket.once("open", () => {
        socket.close();
        resolve(101);
      });
      socket.once("error", () => undefined);
    });
  const visit = (where: string, body?: Buffer) =>
    new Promise<Buffer>((resolve, reject) => {
      const outgoing = httpRequest(
        {
          path: where,
          method: body ? "POST" : "GET",
          headers: { host: `localhost:${port}` },
          createConnection: () => createWebSocketStream(tunnel(signedHeaders(line, port))),
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => resolve(Buffer.concat(chunks)));
          response.on("error", reject);
        },
      );
      outgoing.on("error", reject);
      outgoing.end(body);
    });
  const said = async () => (await visit("/")).toString("utf8");

  it("正向：点打开就把程序启动起来，只听本机的也看得到，大文件和提交的内容一个字节不差；代码没变再点不重启，改了再点看到新的", async () => {
    await write("server.mjs", PAGE("one"));
    await launch({ name: "web", program: "server.mjs", port });
    expect(await open()).toEqual({
      status: 200,
      body: {
        state: "known",
        programs: [{ name: "web", url: `http://localhost:${port}`, state: "ready" }],
      },
    });
    const first = await said();
    expect(first).toMatch(/^one:\d+$/u);
    expect((await visit("/big")).length).toBe(BIG);
    const sent = Buffer.from(Array.from({ length: 300_000 }, (_, index) => index % 256));
    expect((await visit("/said", sent)).equals(sent)).toBe(true);
    await open();
    expect(await said()).toBe(first);
    await write("server.mjs", PAGE("two"));
    await open();
    expect(await said()).toMatch(/^two:\d+$/u);
  });

  it("反向：没登录、过期、拿别的项目的票、用过一次的票、普通聊天、验收的线、不认识的线，都打不开", async () => {
    await write("server.mjs", PAGE("secret"));
    await launch({ name: "web", program: "server.mjs", port });
    await open();
    const host = new URL(h.origin).host;
    expect(await refusedWith(tunnel({ host }))).toBe(401);
    expect(await refusedWith(tunnel(signedHeaders(line, port, TEN_MINUTES)))).toBe(401);
    expect(await refusedWith(tunnel(signedHeaders("thread-other-project", port)))).toBe(401);
    expect(await refusedWith(tunnel(signedHeaders(line, port + 1)))).toBe(401);
    const once = signedHeaders(line, port);
    expect(await refusedWith(tunnel(once))).toBe(101);
    expect(await refusedWith(tunnel(once))).toBe(401);
    for (const other of [chat, check, "thread-nobody-made"]) {
      expect(await refusedWith(tunnel(signedHeaders(other, port), other))).toBe(404);
      expect((await open(other)).status).toBe(404);
    }
    const query = "port=70000";
    const { headers } = signedRequest(h, client, {
      method: "GET",
      path: programPath(line, "/connection"),
      query,
    });
    expect(await refusedWith(tunnel(headers, line, query))).toBe(400);
    const closed = await ownPort();
    expect(await refusedWith(tunnel(signedHeaders(line, closed), line, `port=${closed}`))).toBe(
      409,
    );
  });

  it("反向：没写怎么启动、写坏了、启动就出错，各说各的，不装作打开了", async () => {
    expect((await open()).body).toEqual({ state: "none", programs: [] });
    await write(".claude/launch.json", "{ not json");
    expect((await open()).body).toEqual({ state: "unreadable", programs: [] });
    await launch({ name: "web", url: "https://example.com" });
    expect((await open()).body).toEqual({ state: "unreadable", programs: [] });
    await write("server.mjs", "throw new Error('缺一个配置');");
    await launch({ name: "web", program: "server.mjs", port });
    expect((await open()).body).toMatchObject({
      programs: [{ state: "failed", log: expect.stringContaining("缺一个配置") }],
    });
    await launch({ name: "web", runtimeExecutable: "no-such-command", port });
    expect((await open()).body).toMatchObject({
      programs: [{ state: "failed", log: expect.stringContaining("no-such-command") }],
    });
  });

  it("关掉做的时候留下的程序以后，端口过一会儿才空出来：等它空出来再启动，不把快要没了的当成打开了", async () => {
    await write("server.mjs", PAGE("fresh"));
    await launch({ name: "web", program: "server.mjs", port });
    await write(
      "holder.mjs",
      'process.on("message", (_word, held) => { globalThis.held = held; process.send("held"); }); process.on("disconnect", () => setTimeout(process.exit, 700));',
    );
    await write(
      "old.mjs",
      `import { fork } from "node:child_process";
import { createServer } from "node:net";
const held = createServer();
const { HIMAWARI_PROJECT_PI: _mark, ...env } = process.env;
const holder = fork("holder.mjs", { env });
held.listen(Number(process.env.PORT), "127.0.0.1", () => holder.send("hold", held));
holder.on("message", () => process.stdout.write("held"));
setInterval(() => undefined, 1_000);`,
    );
    const old = spawn("node", ["old.mjs"], {
      cwd: path.join(home, "work"),
      env: { ...process.env, PORT: String(port), HIMAWARI_PROJECT_PI: `${home}/live/work` },
      stdio: ["ignore", "pipe", "inherit"],
    });
    await new Promise((resolve) => old.stdout.once("data", resolve));
    expect((await open()).body).toMatchObject({ programs: [{ state: "ready" }] });
    expect(await said()).toMatch(/^fresh:/u);
  });

  it("验收的时候先不开，免得和验的人抢；在做的时候用它正在跑的那个，做完再点换成最新的", async () => {
    await write("server.mjs", PAGE("fresh"));
    await launch({ name: "web", program: "server.mjs", port });
    doing = "checking";
    expect((await open()).body).toEqual({ state: "checking", programs: [] });
    expect(await refusedWith(tunnel(signedHeaders(line, port)))).toBe(409);
    await write("old.mjs", PAGE("old"));
    await run("sh", ["-c", `(setsid node old.mjs >/dev/null 2>&1 &); sleep 1`], {
      cwd: path.join(home, "work"),
      env: { ...process.env, PORT: String(port), HIMAWARI_PROJECT_PI: `${home}/live/work` },
    });
    doing = "making";
    expect((await open()).body).toMatchObject({ programs: [{ state: "ready" }] });
    expect(await said()).toMatch(/^old:/u);
    doing = undefined;
    await open();
    expect(await said()).toMatch(/^fresh:/u);
    expect(await readFile(path.join(home, "work/server.mjs"), "utf8")).toContain("fresh");
  });

  it("打开以前的版本：看到的是那一版的程序，现在的代码不动；再打开现在的，又是现在的", async () => {
    const work = path.join(home, "work");
    const commit = async (tag?: string) => {
      const author = ["-c", "user.name=a", "-c", "user.email=a@localhost"];
      await run("git", ["-C", work, "add", "--all"]);
      await run("git", ["-C", work, ...author, "commit", "-q", "-m", "x"]);
      if (tag) await run("git", ["-C", work, "tag", tag]);
    };
    await write("server.mjs", PAGE("one"));
    await launch({ name: "第一版的名字", program: "server.mjs", port });
    await commit("himawari-1");
    await write("server.mjs", PAGE("two"));
    await launch({ name: "web", program: "server.mjs", port });
    await commit("himawari-2");
    await write("server.mjs", PAGE("now"));
    await open();
    expect(await said()).toMatch(/^now:/u);
    expect((await open(line, "version=1")).body).toEqual({
      state: "known",
      programs: [{ name: "第一版的名字", url: `http://localhost:${port}`, state: "ready" }],
    });
    const first = await said();
    expect(first).toMatch(/^one:/u);
    await open(line, "version=1");
    expect(await said()).toBe(first);
    await open(line, "version=2");
    expect(await said()).toMatch(/^two:/u);
    expect(await readFile(path.join(work, "server.mjs"), "utf8")).toContain("now");
    await open();
    expect(await said()).toMatch(/^now:/u);
  });

  it("反向：没有的版本、写歪的版本号、正在做的时候打开旧版本，都不打开，也不把现在的当成旧版本给人看", async () => {
    await write("server.mjs", PAGE("now"));
    await launch({ name: "web", program: "server.mjs", port });
    await open();
    expect((await open(line, "version=9")).status).toBe(404);
    for (const query of ["version=0", "version=1;ls", "version=himawari-1", "tag=1"])
      expect((await open(line, query)).status).toBe(400);
    doing = "making";
    expect((await open(line, "version=1")).status).toBe(409);
    doing = undefined;
    expect(await said()).toMatch(/^now:/u);
  });
});
