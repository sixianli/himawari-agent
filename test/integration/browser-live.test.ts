import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  CALL_MS,
  chromiumEnv,
  liveOnThisMachine,
  PROGRAM,
} from "../fixtures/browser-tool-harness.ts";
import {
  createThread,
  type Harness,
  harness,
  type PairedClient,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  send,
  signedRequest,
} from "../fixtures/device-api-harness.ts";

const PAGE_URL = "http://live-test.invalid/";
const PAGE = `<!doctype html><html><head><title>start</title><style>
body { margin: 0 }
#field { position: fixed; top: 0; left: 0; width: 100%; height: 200px; font-size: 40px }
#button { position: fixed; top: 300px; left: 0; width: 100%; height: 200px }
</style></head><body>
<input id="field" oninput="document.title = 'typed:' + this.value">
<button id="button" onclick="document.title = 'clicked'">press</button>
</body></html>`;

const DRAG_URL = "http://live-test.invalid/drag";
const DRAG_PAGE = `<!doctype html><html><head><title>drag</title><style>
body { margin: 0 }
#knob { position: fixed; top: 100px; left: 0; width: 60px; height: 60px; background: #4e6ef2 }
#name { position: fixed; top: 400px; left: 100px; width: 300px; height: 40px }
</style></head><body>
<div id="knob" role="slider" aria-label="knob"></div>
<input id="name">
<script>
let start = null;
const knob = document.getElementById("knob");
knob.addEventListener("mousedown", (event) => { start = event.clientX; });
addEventListener("mousemove", (event) => {
  if (start !== null && event.buttons === 1) knob.style.left = event.clientX - start + "px";
});
addEventListener("mouseup", (event) => {
  if (start === null) return;
  document.title = "slid:" + (event.clientX - start) + ":w" + innerWidth;
  start = null;
});
</script>
</body></html>`;

const WATCH = {
  profile: "owner",
  maxWidth: 640,
  maxHeight: 480,
  quality: 50,
  controlLimitMs: 600_000,
  controlWarnMs: 0,
};

type LiveMessage = {
  readonly type: string;
  readonly mode?: string;
  readonly reason?: string;
  readonly secondsLeft?: number;
  readonly data?: string;
  readonly mimeType?: string;
  readonly width?: number;
  readonly height?: number;
  readonly editable?: boolean;
  readonly box?: { x: number; y: number; width: number; height: number };
};

let home = "";
let pageServer: Server;
let proxy = "";

function environment() {
  return {
    PATH: process.env["PATH"] ?? "",
    HOME: home,
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    ...chromiumEnv(),
  };
}

function act(request: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [PROGRAM], {
      env: environment(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("error", reject);
    child.once("close", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
    const timeoutMs = typeof request["timeoutMs"] === "number" ? request["timeoutMs"] : 30_000;
    child.stdin.end(
      JSON.stringify({
        profile: "owner",
        timeoutMs,
        navigationTimeoutMs: timeoutMs,
        actionTimeoutMs: Math.min(timeoutMs, 5_000),
        settleMs: Math.min(timeoutMs, 200),
        maxTextChars: 2000,
        ...request,
      }),
    );
  });
}

class Live {
  readonly child: ChildProcessWithoutNullStreams;
  readonly messages: LiveMessage[] = [];
  #buffer = "";
  #waiters: (() => void)[] = [];

  constructor(first: Record<string, unknown>) {
    this.child = spawn(process.execPath, [PROGRAM, "live"], {
      env: environment(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => {
      this.#buffer += chunk;
      for (;;) {
        const end = this.#buffer.indexOf("\n");
        if (end < 0) break;
        this.messages.push(JSON.parse(this.#buffer.slice(0, end)) as LiveMessage);
        this.#buffer = this.#buffer.slice(end + 1);
      }
      for (const waiter of this.#waiters.splice(0)) waiter();
    });
    this.send(first);
  }

  send(message: Record<string, unknown>) {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async next(match: (message: LiveMessage) => boolean): Promise<LiveMessage> {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const index = this.messages.findIndex(match);
      if (index >= 0) return this.messages.splice(index, 1)[0] as LiveMessage;
      if (Date.now() > deadline)
        throw new Error(
          `no matching message in ${JSON.stringify(this.messages.map((m) => m.type))}`,
        );
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
        setTimeout(resolve, 500);
      });
    }
  }

  async frame(): Promise<LiveMessage> {
    const frame = await this.next((message) => message.type === "frame");
    this.send({ type: "ack" });
    return frame;
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      this.child.once("close", () => resolve());
      this.child.stdin.end();
    });
  }
}

async function titleBecomes(expected: string): Promise<string> {
  const deadline = Date.now() + 15_000;
  let title = "";
  while (Date.now() < deadline) {
    const status = (await act({ action: "status" })) as { page?: { title?: string } };
    title = status.page?.title ?? "";
    if (title === expected) return title;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return title;
}

beforeAll(async () => {
  home = await mkdtemp(path.join(testTemporaryRoot(), "browser-live-"));
  pageServer = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(request.url?.endsWith("/drag") ? DRAG_PAGE : PAGE);
  });
  await new Promise<void>((resolve) => pageServer.listen(0, "127.0.0.1", resolve));
  const address = pageServer.address();
  proxy = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}, CALL_MS);

afterAll(async () => {
  await new Promise<void>((resolve) => {
    const child = spawn(process.execPath, [PROGRAM, "stop"], { env: environment() });
    child.once("close", () => resolve());
  });
  await new Promise<void>((resolve) => pageServer.close(() => resolve()));
  if (home) await rm(home, { recursive: true, force: true });
}, CALL_MS);

describe("watching and taking over the browser", () => {
  it(
    "reports there is nothing to watch before the browser has opened a page",
    async () => {
      const live = new Live(WATCH);
      const ended = await live.next((message) => message.type === "end");
      expect(ended.reason).toBe("BROWSER_NO_PAGE");
      await live.close();
    },
    CALL_MS,
  );

  it(
    "streams the page, takes no input until the owner takes over, then lets their taps and Chinese text into the page while Himawari's own actions are refused",
    async () => {
      const opened = (await act({ action: "open", url: PAGE_URL })) as {
        ok: boolean;
        page?: { title?: string };
      };
      expect(opened).toMatchObject({ ok: true, page: { title: "start" } });
      const live = new Live(WATCH);
      expect(await live.next((message) => message.type === "ready")).toMatchObject({
        mode: "view",
      });
      const frame = await live.frame();
      expect(frame.mimeType).toBe("image/jpeg");
      expect(
        Buffer.from(frame.data ?? "", "base64")
          .subarray(0, 3)
          .toString("hex"),
      ).toBe("ffd8ff");
      expect(frame.width).toBeGreaterThan(0);

      live.send({ type: "tap", x: 0.5, y: 0.05 });
      expect(await live.next((message) => message.type === "refused")).toMatchObject({
        reason: "BROWSER_NOT_IN_CONTROL",
      });
      expect(await titleBecomes("start")).toBe("start");

      live.send({ type: "control", mode: "takeover" });
      expect(await live.next((message) => message.type === "control")).toMatchObject({
        mode: "takeover",
      });
      expect(await act({ action: "read" })).toMatchObject({
        ok: false,
        error: { code: "BROWSER_USER_IN_CONTROL" },
      });

      const height = frame.height ?? 0;
      live.send({ type: "tap", x: 0.5, y: 100 / height });
      live.send({ type: "text", text: "你好世界" });
      live.send({ type: "control", mode: "view" });
      expect(await live.next((message) => message.type === "control")).toMatchObject({
        mode: "view",
      });
      expect(await titleBecomes("typed:你好世界")).toBe("typed:你好世界");

      live.send({ type: "control", mode: "takeover" });
      await live.next((message) => message.type === "control");
      live.send({ type: "tap", x: 0.5, y: 400 / height });
      live.send({ type: "control", mode: "view" });
      await live.next((message) => message.type === "control");
      expect(await titleBecomes("clicked")).toBe("clicked");

      await live.close();
      expect(await act({ action: "status" })).toMatchObject({ ok: true });
    },
    CALL_MS,
  );

  it(
    "hands control back when the owner's screen goes away without saying so",
    async () => {
      const live = new Live(WATCH);
      await live.next((message) => message.type === "ready");
      live.send({ type: "control", mode: "takeover" });
      await live.next((message) => message.type === "control");
      live.child.kill("SIGKILL");
      const deadline = Date.now() + 15_000;
      let result = await act({ action: "status" });
      while (result["ok"] !== true && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        result = await act({ action: "status" });
      }
      expect(result).toMatchObject({ ok: true });
    },
    CALL_MS,
  );

  it(
    "warns the owner before the takeover time runs out, then hands the browser back by itself",
    async () => {
      const live = new Live({ ...WATCH, controlLimitMs: 3_000, controlWarnMs: 1_000 });
      await live.next((message) => message.type === "ready");
      live.send({ type: "control", mode: "takeover" });
      expect(await live.next((message) => message.type === "control")).toMatchObject({
        mode: "takeover",
        secondsLeft: 3,
      });
      expect(await act({ action: "status" })).toMatchObject({
        ok: false,
        error: { code: "BROWSER_USER_IN_CONTROL" },
      });
      expect(await live.next((message) => message.type === "notice")).toMatchObject({
        reason: "control_ending",
        secondsLeft: 1,
      });
      expect(await live.next((message) => message.type === "control")).toMatchObject({
        mode: "view",
        reason: "time_limit",
      });
      expect(await act({ action: "status" })).toMatchObject({ ok: true });
      live.send({ type: "tap", x: 0.5, y: 0.5 });
      expect(await live.next((message) => message.type === "refused")).toMatchObject({
        reason: "BROWSER_NOT_IN_CONTROL",
      });
      await live.close();
    },
    CALL_MS,
  );

  it(
    "does not leave the browser in the owner's hands when the screen that took over goes away while a small preview keeps watching",
    async () => {
      const preview = new Live(WATCH);
      await preview.next((message) => message.type === "ready");
      const full = new Live(WATCH);
      await full.next((message) => message.type === "ready");
      full.send({ type: "control", mode: "takeover" });
      await full.next((message) => message.type === "control");
      expect(await act({ action: "status" })).toMatchObject({
        ok: false,
        error: { code: "BROWSER_USER_IN_CONTROL" },
      });
      await full.close();
      expect(await act({ action: "status" })).toMatchObject({ ok: true });

      const other = new Live(WATCH);
      await other.next((message) => message.type === "ready");
      other.send({ type: "control", mode: "takeover" });
      await other.next((message) => message.type === "control");
      preview.send({ type: "control", mode: "takeover" });
      expect(await other.next((message) => message.type === "control")).toMatchObject({
        mode: "view",
        reason: "taken_elsewhere",
      });
      await other.close();
      expect(await act({ action: "status" })).toMatchObject({
        ok: false,
        error: { code: "BROWSER_USER_IN_CONTROL" },
      });
      await preview.close();
      expect(await act({ action: "status" })).toMatchObject({ ok: true });
    },
    CALL_MS,
  );

  it(
    "waits for the owner to hand the browser back and says how long they had it, without counting it twice",
    async () => {
      const live = new Live(WATCH);
      await live.next((message) => message.type === "ready");
      live.send({ type: "control", mode: "takeover" });
      await live.next((message) => message.type === "control");
      expect(await act({ action: "hand_back", timeoutMs: 500 })).toMatchObject({
        ok: true,
        inControl: true,
      });
      const waiting = act({ action: "hand_back" });
      await new Promise((resolve) => setTimeout(resolve, 1_600));
      live.send({ type: "control", mode: "view" });
      const back = (await waiting) as { operatedSeconds?: number; page?: { url?: string } };
      expect(back).toMatchObject({ ok: true, inControl: false, page: { url: PAGE_URL } });
      expect(back.operatedSeconds).toBeGreaterThanOrEqual(2);
      expect(await act({ action: "hand_back" })).toMatchObject({
        ok: true,
        inControl: false,
        operatedSeconds: 0,
      });
      await live.close();
    },
    CALL_MS,
  );

  it(
    "refuses messages it does not understand without touching the page",
    async () => {
      const live = new Live(WATCH);
      await live.next((message) => message.type === "ready");
      live.send({ type: "control", mode: "takeover" });
      await live.next((message) => message.type === "control");
      live.send({ type: "evaluate", script: "document.title = 'hacked'" });
      expect(await live.next((message) => message.type === "refused")).toMatchObject({
        reason: "BROWSER_INPUT_INVALID",
      });
      live.send({ type: "key", key: "Meta+A" });
      expect(await live.next((message) => message.type === "refused")).toMatchObject({
        reason: "BROWSER_INPUT_INVALID",
      });
      live.send({ type: "control", mode: "view" });
      await live.next((message) => message.type === "control");
      expect(await titleBecomes("clicked")).toBe("clicked");
      await live.close();
    },
    CALL_MS,
  );

  it(
    "shows the owner the spot Himawari pointed at, passes their held finger through as a mouse drag without changing the page's size, tells the phone when a text box has focus, and lets go of a drag left held when control ends",
    async () => {
      const opened = (await act({ action: "open", url: DRAG_URL })) as { text?: string };
      const ref = /\[(e\d+) slider/u.exec(opened.text ?? "")?.[1] ?? "";
      const live = new Live(WATCH);
      await live.next((message) => message.type === "ready");
      const frame = await live.frame();
      const width = frame.width ?? 0;
      const height = frame.height ?? 0;
      expect(width).toBeGreaterThan(400);
      const at = (x: number, y: number) => ({ x: x / width, y: y / height });

      live.send({ type: "press", phase: "down", ...at(30, 130) });
      expect(await live.next((message) => message.type === "refused")).toMatchObject({
        reason: "BROWSER_NOT_IN_CONTROL",
      });

      live.send({ type: "control", mode: "view", spot: ref });
      expect(await live.next((message) => message.type === "refused")).toMatchObject({
        reason: "BROWSER_INPUT_INVALID",
      });
      live.send({ type: "control", mode: "takeover", spot: "e999" });
      await live.next((message) => message.type === "control");
      expect(await live.next((message) => message.type === "focus")).toMatchObject({
        editable: false,
      });
      expect(live.messages.some((message) => message.type === "spot")).toBe(false);
      live.send({ type: "control", mode: "takeover", spot: ref });
      await live.next((message) => message.type === "control");
      const spot = await live.next((message) => message.type === "spot");
      expect((spot.box?.x ?? 1) * width).toBeCloseTo(0, 0);
      expect((spot.box?.y ?? 0) * height).toBeCloseTo(100, 0);
      expect((spot.box?.width ?? 0) * width).toBeCloseTo(60, 0);
      expect(await live.next((message) => message.type === "focus")).toMatchObject({
        editable: false,
      });
      live.send({ type: "press", phase: "down", ...at(30, 130) });
      for (const x of [60, 120, 180, 230])
        live.send({ type: "press", phase: "move", ...at(x, 132) });
      live.send({ type: "press", phase: "up", ...at(230, 132) });
      expect(await live.next((message) => message.type === "focus")).toMatchObject({
        editable: false,
      });

      live.send({ type: "tap", ...at(250, 420) });
      const focus = await live.next((message) => message.type === "focus");
      expect(focus.editable).toBe(true);
      expect((focus.box?.x ?? 0) * width).toBeCloseTo(100, 0);
      expect((focus.box?.y ?? 0) * height).toBeCloseTo(400, 0);
      expect((focus.box?.width ?? 0) * width).toBeGreaterThanOrEqual(300);

      live.send({ type: "press", phase: "sideways", ...at(30, 130) });
      expect(await live.next((message) => message.type === "refused")).toMatchObject({
        reason: "BROWSER_INPUT_INVALID",
      });

      live.send({ type: "control", mode: "view" });
      await live.next((message) => message.type === "control");
      expect(await titleBecomes(`slid:200:w${width}`)).toBe(`slid:200:w${width}`);

      live.send({ type: "control", mode: "takeover" });
      await live.next((message) => message.type === "control");
      live.send({ type: "press", phase: "down", ...at(230, 130) });
      live.send({ type: "press", phase: "move", ...at(300, 130) });
      live.send({ type: "control", mode: "view" });
      await live.next((message) => message.type === "control");
      expect(await titleBecomes(`slid:70:w${width}`)).toBe(`slid:70:w${width}`);

      await live.close();
      expect(await act({ action: "open", url: PAGE_URL })).toMatchObject({ ok: true });
    },
    CALL_MS,
  );

  it(
    "[I-261218-m2at] shows the spot Himawari pointed at when the phone takes over before the first picture has arrived",
    async () => {
      const opened = (await act({ action: "open", url: DRAG_URL })) as { text?: string };
      const ref = /\[(e\d+) slider/u.exec(opened.text ?? "")?.[1] ?? "";
      const live = new Live(WATCH);
      live.send({ type: "control", mode: "takeover", spot: ref });
      const spot = await live.next((message) => message.type === "spot");
      const focus = await live.next((message) => message.type === "focus");
      const frame = await live.frame();
      const width = frame.width ?? 0;
      const height = frame.height ?? 0;
      expect(width).toBeGreaterThan(400);
      expect((spot.box?.x ?? 1) * width).toBeCloseTo(0, 0);
      expect((spot.box?.y ?? 0) * height).toBeCloseTo(100, 0);
      expect((spot.box?.width ?? 0) * width).toBeCloseTo(60, 0);
      expect(focus).toMatchObject({ editable: false });
      live.send({ type: "control", mode: "view" });
      await live.next((message) => message.type === "control" && message.mode === "view");
      await live.close();
      expect(await act({ action: "open", url: PAGE_URL })).toMatchObject({ ok: true });
    },
    CALL_MS,
  );
});

describe("watching the browser from the owner's signed-in app", () => {
  const threadId = "thread-browser-live";
  const query = "browser=owner&maxHeight=480&maxWidth=640&quality=50";
  const livePath = (thread: string) => `/api/device/v1/threads/${thread}/browser/live`;
  let h: Harness;
  let client: PairedClient;
  let port = 0;

  beforeAll(async () => {
    h = await harness({ browserComputers: liveOnThisMachine(environment) });
    client = await pairAndConfirm(h);
    await createThread(h, threadId);
    await h.app.listen({ host: "127.0.0.1", port: 0 });
    const address = h.app.server.address();
    port = typeof address === "object" && address ? address.port : 0;
  }, CALL_MS);

  afterAll(async () => {
    await h?.app.close();
    await removeDeviceHarnessDirectories();
  }, CALL_MS);

  const connect = (headers: Record<string, string>, path: string, search: string) =>
    new WebSocket(`ws://127.0.0.1:${port}${path}?${search}`, { headers });

  const refusedWith = (socket: WebSocket) =>
    new Promise<number>((resolve) => {
      socket.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
      socket.once("open", () => resolve(101));
      socket.once("error", () => undefined);
    });

  const signedHeaders = (thread = threadId, search = query) =>
    signedRequest(h, client, { method: "GET", path: livePath(thread), query: search }).headers;

  it(
    "streams frames over one WebSocket and carries the owner's takeover, text and hand-back",
    async () => {
      await act({ action: "open", url: PAGE_URL });
      const socket = connect(signedHeaders(), livePath(threadId), query);
      const inbox: LiveMessage[] = [];
      socket.on("message", (data) => inbox.push(JSON.parse(data.toString()) as LiveMessage));
      const next = async (type: string) => {
        const deadline = Date.now() + 30_000;
        for (;;) {
          const index = inbox.findIndex((message) => message.type === type);
          if (index >= 0) return inbox.splice(index, 1)[0] as LiveMessage;
          if (Date.now() > deadline) throw new Error(`no ${type}`);
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      };
      await new Promise((resolve) => socket.once("open", resolve));
      expect(await next("ready")).toMatchObject({ mode: "view" });
      const frame = await next("frame");
      expect(
        Buffer.from(frame.data ?? "", "base64")
          .subarray(0, 3)
          .toString("hex"),
      ).toBe("ffd8ff");
      socket.send(JSON.stringify({ type: "ack" }));
      socket.send(JSON.stringify({ type: "control", mode: "takeover" }));
      expect(await next("control")).toMatchObject({ mode: "takeover" });
      socket.send(JSON.stringify({ type: "tap", x: 0.5, y: 100 / (frame.height ?? 1) }));
      socket.send(JSON.stringify({ type: "text", text: "从手机打的字" }));
      socket.send(JSON.stringify({ type: "control", mode: "view" }));
      expect(await next("control")).toMatchObject({ mode: "view" });
      expect(await titleBecomes("typed:从手机打的字")).toBe("typed:从手机打的字");
      await new Promise((resolve) => {
        socket.once("close", resolve);
        socket.close();
      });
    },
    CALL_MS,
  );

  it(
    "refuses an unsigned connection, a wrong host, an unknown thread and an unknown option, and tells a plain request to upgrade",
    async () => {
      const unsigned = connect({ host: new URL(h.origin).host }, livePath(threadId), query);
      expect(await refusedWith(unsigned)).toBe(401);
      const wrongHost = connect(
        { ...signedHeaders(), host: "elsewhere.example" },
        livePath(threadId),
        query,
      );
      expect(await refusedWith(wrongHost)).toBe(403);
      const unknownThread = connect(
        signedHeaders("thread-nobody-made"),
        livePath("thread-nobody-made"),
        query,
      );
      expect(await refusedWith(unknownThread)).toBe(404);
      const extra = `${query}&script=1`;
      const unknownOption = connect(signedHeaders(threadId, extra), livePath(threadId), extra);
      expect(await refusedWith(unknownOption)).toBe(400);
      const plain = await send(
        h,
        signedRequest(h, client, { method: "GET", path: livePath(threadId), query }),
      );
      expect(plain.statusCode).toBe(426);
    },
    CALL_MS,
  );
});
