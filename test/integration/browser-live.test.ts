import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { DEVICE_BROWSER_LIVE_MESSAGE_BYTES } from "../../packages/platform-node/src/device-browser-live.js";
import { signInThroughTheLiveView } from "../../scripts/evals/owner-at-hand.ts";
import { CALL_MS, liveOnThisMachine } from "../fixtures/browser-tool-harness.ts";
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
import { LiveBrowser, type LiveMessage, WATCH } from "../fixtures/live-browser.ts";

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

const BUSY_URL = "http://live-test.invalid/busy";
const BUSY_MS = 5_000;
const BUSY_PAGE = DRAG_PAGE.replace(
  "</body>",
  `<script>
fetch("/told").then(() => {
  const until = Date.now() + ${BUSY_MS};
  while (Date.now() < until);
});
</script></body>`,
);
let keepBusy: () => void = () => undefined;

const PAPERS_URL = "http://live-test.invalid/papers";
const PAPERS_PAGE = `<!doctype html><html><head><title>papers</title><style>
body { margin: 0 }
#papers { position: fixed; top: 0; left: 0; width: 100%; height: 200px }
</style></head><body>
<input id="papers" type="file" onchange="document.title = this.files[0].name + ':' + this.files[0].size">
</body></html>`;

const SLIDE_URL = "http://live-test.invalid/slide";
const SLIDE_PAGE = `<!doctype html><html><head><title>slide</title><style>
body { margin: 0 }
#box { position: fixed; top: 100px; left: 0; width: 80px; height: 80px; background: #4e6ef2 }
#go { position: fixed; top: 300px; left: 100px; width: 300px; height: 60px }
</style></head><body>
<div id="box"></div>
<button id="go">slide</button>
<script>
document.getElementById("go").addEventListener("click", () => {
  let left = 0;
  const step = () => {
    left += 10;
    document.getElementById("box").style.left = left + "px";
    if (left < 500) requestAnimationFrame(step);
    else document.title = "slid";
  };
  step();
});
</script>
</body></html>`;

const LOOKS = 30;

const LOGIN_URL = "http://live-test.invalid/login";
const LOGIN_PAGE = `<!doctype html><html><head><title>login</title></head><body>
<a href="/">home</a><button type="button">language</button>
<form action="/secure"><input name="name"><input name="word" type="password"><button>Login</button></form>
</body></html>`;

const browser = new LiveBrowser();
const act = browser.act.bind(browser);
const titleBecomes = browser.titleBecomes.bind(browser);

beforeAll(
  () =>
    browser.start((request, response) => {
      if (request.url?.endsWith("/told")) {
        keepBusy = () => void response.end("now");
        return;
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      if (request.url?.endsWith("/papers")) response.end(PAPERS_PAGE);
      else if (request.url?.endsWith("/slide")) response.end(SLIDE_PAGE);
      else if (request.url?.endsWith("/login")) response.end(LOGIN_PAGE);
      else if (request.url?.endsWith("/busy")) response.end(BUSY_PAGE);
      else response.end(request.url?.endsWith("/drag") ? DRAG_PAGE : PAGE);
    }),
  CALL_MS,
);

afterAll(() => browser.stop(), CALL_MS);

describe("watching and taking over the browser", () => {
  it(
    "reports there is nothing to watch before the browser has opened a page",
    async () => {
      const live = browser.watch();
      const ended = await live.next((message) => message.type === "end");
      expect(ended.reason).toBe("BROWSER_NO_PAGE");
      await live.close();
    },
    CALL_MS,
  );

  it(
    "[ADR-0392] shows the picture although the page moves to another site the moment the phone looks",
    async () => {
      const ends: unknown[] = [];
      await act({ action: "open", url: PAGE_URL });
      for (let look = 0; look < LOOKS; look += 1) {
        const opening = act({ action: "open", url: `http://site-${look}.invalid/` });
        const view = browser.watch();
        const first = await view.next(({ type }) => type === "frame" || type === "end");
        if (first.type === "end") ends.push(first.reason);
        await opening;
        await view.close();
      }
      expect(ends).toEqual([]);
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
      const live = browser.watch();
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
      const live = browser.watch();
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
      const live = browser.watch({ ...WATCH, controlLimitMs: 3_000, controlWarnMs: 1_000 });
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
      const preview = browser.watch();
      await preview.next((message) => message.type === "ready");
      const full = browser.watch();
      await full.next((message) => message.type === "ready");
      full.send({ type: "control", mode: "takeover" });
      await full.next((message) => message.type === "control");
      expect(await act({ action: "status" })).toMatchObject({
        ok: false,
        error: { code: "BROWSER_USER_IN_CONTROL" },
      });
      await full.close();
      expect(await act({ action: "status" })).toMatchObject({ ok: true });

      const other = browser.watch();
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
      const live = browser.watch();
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
      const live = browser.watch();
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
    "ends on what the page looks like now when the page moved faster than the phone could take pictures",
    async () => {
      const opened = (await act({ action: "open", url: SLIDE_URL })) as { text?: string };
      const ref = /\[(e\d+) button/u.exec(opened.text ?? "")?.[1] ?? "";
      const live = browser.watch();
      await live.next((message) => message.type === "ready");
      const before = await live.frame();

      expect(await act({ action: "click", ref })).toMatchObject({ ok: true });
      expect(await titleBecomes("slid")).toBe("slid");
      const shown = await live.picturesUntilStill();

      const lookingNow = browser.watch();
      const now = await lookingNow.frame();
      expect(now.data).not.toBe(before.data);
      expect(shown.at(-1)?.data === now.data).toBe(true);

      await lookingNow.close();
      await live.close();
    },
    CALL_MS,
  );

  it(
    "shows the owner the spot Himawari pointed at, passes their held finger through as a mouse drag without changing the page's size, tells the phone when a text box has focus, and lets go of a drag left held when control ends",
    async () => {
      const opened = (await act({ action: "open", url: DRAG_URL })) as { text?: string };
      const ref = /\[(e\d+) slider/u.exec(opened.text ?? "")?.[1] ?? "";
      const live = browser.watch();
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
    "[I-261226-f7ut] shows the spot Himawari pointed at though the page was too busy to answer when the owner took over",
    async () => {
      const opened = (await act({ action: "open", url: BUSY_URL })) as { text?: string };
      const ref = /\[(e\d+) slider/u.exec(opened.text ?? "")?.[1] ?? "";
      const live = browser.watch();
      await live.frame();
      keepBusy();
      await new Promise((resolve) => setTimeout(resolve, 500));
      live.send({ type: "control", mode: "takeover", spot: ref });
      const spot = await live.next((message) => message.type === "spot");
      expect(spot.box?.width ?? 0).toBeGreaterThan(0);
      live.send({ type: "control", mode: "view" });
      await live.next((message) => message.type === "control" && message.mode === "view");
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
      const live = browser.watch();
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
  const session = createHash("sha256").update(threadId).digest("hex").slice(0, 32);
  const query = "browser=owner&maxHeight=480&maxWidth=640&quality=50";
  const livePath = (thread: string) => `/api/device/v1/threads/${thread}/browser/live`;
  let h: Harness;
  let client: PairedClient;
  let port = 0;

  beforeAll(async () => {
    h = await harness({ browserComputers: liveOnThisMachine(() => browser.environment()) });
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

  const watching = async () => {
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
    return { socket, next };
  };

  it(
    "[eval] the stand-in owner of the browser errands evaluation types the account into its own boxes and gives the browser back",
    async () => {
      await act({ action: "open", session, url: LOGIN_URL });
      await signInThroughTheLiveView(connect(signedHeaders(), livePath(threadId), query), {
        name: "owner",
        word: "pass",
        signedInUrl: /\/secure\?name=owner&word=pass$/u,
      });
      expect(await act({ action: "read", session })).toMatchObject({
        ok: true,
        page: { url: "http://live-test.invalid/secure?name=owner&word=pass" },
      });
    },
    CALL_MS,
  );

  it(
    "carries a photo the owner picked on the phone into the page, in parts that fit the connection",
    async () => {
      await act({ action: "open", session, url: PAPERS_URL });
      const { socket, next } = await watching();
      const tell = (message: Record<string, unknown>) => socket.send(JSON.stringify(message));
      const frame = await next("frame");
      tell({ type: "control", mode: "takeover", asks: true });
      await next("control");
      tell({ type: "tap", x: 40 / (frame.width ?? 1), y: 100 / (frame.height ?? 1) });
      const ask = await next("ask");
      expect(ask).toMatchObject({ kind: "file", multiple: false, maxBytes: 32 * 1024 * 1024 });
      const photo = Buffer.alloc(300_000, 7);
      const part = DEVICE_BROWSER_LIVE_MESSAGE_BYTES / 2;
      for (let offset = 0; offset < photo.length; offset += part)
        tell({
          type: "file",
          id: ask.id,
          file: 0,
          name: "photo.jpeg",
          offset,
          data: photo.subarray(offset, offset + part).toString("base64"),
        });
      tell({ type: "answer", id: ask.id, value: "" });
      const over = await next("asked");
      expect(over).toEqual({ type: "asked", id: ask.id });
      tell({ type: "control", mode: "view" });
      await next("control");
      expect(await titleBecomes("photo.jpeg:300000", session)).toBe("photo.jpeg:300000");
      await new Promise((resolve) => {
        socket.once("close", resolve);
        socket.close();
      });
    },
    CALL_MS,
  );

  it(
    "streams frames over one WebSocket and carries the owner's takeover, text and hand-back",
    async () => {
      await act({ action: "open", session, url: PAGE_URL });
      const { socket, next } = await watching();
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
      expect(await titleBecomes("typed:从手机打的字", session)).toBe("typed:从手机打的字");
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
