import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CALL_MS } from "../fixtures/browser-tool-harness.ts";
import { type Live, LiveBrowser, type LiveMessage, WATCH } from "../fixtures/live-browser.ts";

const PHONE = { width: 402, height: 720, scale: 3, mobile: true };
const DESK = { width: 1280, height: 800, scale: 2, mobile: false };
const PHONE_WATCH = { ...WATCH, maxWidth: 1206, maxHeight: 2160, quality: 70 };
const placeOf = (screen: typeof PHONE) => ({ locale: "zh-CN", timeZone: "Asia/Tokyo", screen });

const agents = new Map<string, string>();
const visits: { readonly path: string; readonly method: string }[] = [];
const LONG_PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>long</title>
<style>body { margin: 0; font: 14px serif } p { margin: 8px }</style></head><body>
<a id="next" href="/next" target="_blank" style="display: block; height: 100px; font-size: 40px">next</a>
<form method="post"><button style="display: block; width: 100%; height: 100px">order</button></form>
${Array.from({ length: 600 }, (_, line) => `<p>第 ${line} 行 the quick brown fox 清晰度</p>`).join("")}
<script>
const tell = () => {
  document.title = [innerWidth, matchMedia("(pointer: coarse)").matches ? "touch" : "mouse", navigator.webdriver ? "automated" : "hidden"].join(":");
};
tell();
addEventListener("resize", tell);
</script></body></html>`;

const FINGER_PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>finger</title>
<style>body { margin: 0; height: 6000px } body > * { position: absolute; left: 0; box-sizing: border-box; height: 100px; width: 402px }</style></head><body>
<button id="send" style="top: 0">send</button>
<select id="people" style="top: 100px"><option>1 人</option><option>2 人</option></select>
<div id="lock" style="top: 200px; background: #ccc; touch-action: none">slide</div>
<script>
const seen = [];
const tell = (word) => {
  if (seen.at(-1) !== word) seen.push(word);
  document.title = seen.join(" ");
};
send.addEventListener("touchend", () => tell("touched"));
send.addEventListener("click", ({ pointerType }) => tell("clicked:" + pointerType));
lock.addEventListener("pointermove", ({ pointerType }) => tell("slid:" + pointerType));
addEventListener("scroll", () => tell("scrolled"));
</script></body></html>`;

const browser = new LiveBrowser();
const act = browser.act.bind(browser);

function pixels({ data = "" }: LiveMessage) {
  const image = Buffer.from(data, "base64");
  for (let at = 2; at < image.length; at += 2 + image.readUInt16BE(at + 2)) {
    const marker = image[at + 1] ?? 0;
    if (marker >= 0xc0 && marker <= 0xc3)
      return { width: image.readUInt16BE(at + 7), height: image.readUInt16BE(at + 5) };
  }
  throw new Error("not a JPEG");
}

const isFrame = (message: LiveMessage) => message.type === "frame";

async function framesFor(live: Live, spentMs: number, roundTripMs = 0) {
  const frames: { readonly width: number; readonly at: number }[] = [];
  const until = Date.now() + spentMs;
  while (Date.now() < until) {
    for (const message of live.messages.splice(0).filter(isFrame)) {
      frames.push({ width: pixels(message).width, at: Date.now() });
      setTimeout(() => live.send({ type: "ack" }), roundTripMs);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return frames;
}

async function scrollFor(live: Live, spentMs: number) {
  const until = Date.now() + spentMs;
  while (Date.now() < until) {
    live.send({ type: "scroll", x: 0.5, y: 0.5, dx: 0, dy: 0.02 });
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
}

beforeAll(
  () =>
    browser.start((request, response) => {
      const path = new URL(request.url ?? "/", "http://site.invalid").pathname;
      agents.set(path, String(request.headers["user-agent"]));
      visits.push({ path, method: String(request.method) });
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(request.url?.endsWith("/finger") ? FINGER_PAGE : LONG_PAGE);
    }),
  CALL_MS,
);

afterAll(() => browser.stop(), CALL_MS);

describe("[ADR-0392] the page on the owner's screen", () => {
  it(
    "opens a page in the shape of the phone, with touch and the phone version of the site, and says it is automated",
    async () => {
      expect(
        await act({ action: "open", url: "http://shape.invalid/", place: placeOf(PHONE) }),
      ).toMatchObject({ ok: true, page: { title: "402:touch:automated" } });
      expect(agents.get("/")).toMatch(/Android.* HeadlessChrome\/\d+\.0\.0\.0 Mobile Safari/u);
    },
    CALL_MS,
  );

  it(
    "sends smaller pictures while the page scrolls and one as sharp as the phone once it stands still, then nothing more",
    async () => {
      const live = browser.watch(PHONE_WATCH);
      await live.next((message) => message.type === "ready");
      const first = await framesFor(live, 1_500);
      expect(first.at(-1)?.width).toBe(1206);
      expect(await framesFor(live, 1_000)).toEqual([]);

      live.send({ type: "control", mode: "takeover" });
      await live.next((message) => message.type === "control");
      const [moving] = await Promise.all([framesFor(live, 1_000), scrollFor(live, 900)]);
      expect(new Set(moving.map(({ width }) => width))).toEqual(new Set([603]));
      const settled = await framesFor(live, 1_500);
      expect(settled.at(-1)?.width).toBe(1206);
      expect(await framesFor(live, 1_000)).toEqual([]);
      await live.close();
    },
    CALL_MS,
  );

  it(
    "draws the page again when the next one looks exactly the same",
    async () => {
      await act({ action: "open", url: "http://first.invalid/", place: placeOf(PHONE) });
      const live = browser.watch(PHONE_WATCH);
      await live.next((message) => message.type === "ready");
      expect(await framesFor(live, 1_500)).not.toEqual([]);
      expect(
        await act({ action: "open", url: "http://twin.invalid/", place: placeOf(PHONE) }),
      ).toMatchObject({ ok: true });
      expect((await framesFor(live, 1_500)).at(-1)?.width).toBe(1206);
      await live.close();
    },
    CALL_MS,
  );

  it(
    "keeps several pictures on their way over a slow line instead of waiting for each one",
    async () => {
      const live = browser.watch(PHONE_WATCH);
      await live.next((message) => message.type === "ready");
      live.send({ type: "control", mode: "takeover" });
      await framesFor(live, 1_000, 200);
      const [frames] = await Promise.all([framesFor(live, 4_000, 200), scrollFor(live, 4_000)]);
      const from = frames.length > 0 ? (frames[0]?.at ?? 0) + 2_000 : 0;
      const perSecond = frames.filter(({ at }) => at >= from).length / 2;
      expect(perSecond).toBeGreaterThan(15);
      await live.close();
    },
    CALL_MS,
  );

  it(
    "takes the owner's finger as a finger: a tap taps, a swipe scrolls even from a menu, a slider slides, and a tapped menu asks the phone",
    async () => {
      await act({ action: "open", url: "http://shape.invalid/finger", place: placeOf(PHONE) });
      const live = browser.watch({ ...PHONE_WATCH, maxFileBytes: 1_000 });
      await live.next((message) => message.type === "ready");
      await live.frame();
      const becomes = async (mode: "takeover" | "view") => {
        live.send({ type: "control", mode, ...(mode === "takeover" ? { asks: true } : {}) });
        await live.next((message) => message.type === "control" && message.mode === mode);
      };
      const saw = async (words: string, touching: () => Promise<void>) => {
        await becomes("takeover");
        await touching();
        await new Promise((resolve) => setTimeout(resolve, 300));
        await becomes("view");
        expect(await browser.titleBecomes(words)).toBe(words);
      };
      const at = (y: number) => y / PHONE.height;
      const swipe = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
        live.send({ type: "press", phase: "down", x: from.x, y: at(from.y) });
        for (let step = 1; step <= 8; step += 1) {
          await new Promise((resolve) => setTimeout(resolve, 16));
          live.send({
            type: "press",
            phase: "move",
            x: from.x + ((to.x - from.x) * step) / 8,
            y: at(from.y + ((to.y - from.y) * step) / 8),
          });
        }
        live.send({ type: "press", phase: "up", x: to.x, y: at(to.y) });
      };
      const tap = async (y: number) => live.send({ type: "tap", x: 0.5, y: at(y) });
      await saw("touched clicked:touch", () => tap(50));
      await saw("touched clicked:touch slid:touch", () =>
        swipe({ x: 0.1, y: 250 }, { x: 0.8, y: 250 }),
      );
      await saw("touched clicked:touch slid:touch", async () => {
        await tap(150);
        const ask = await live.next((message) => message.type === "ask");
        expect(ask).toMatchObject({ kind: "choose" });
        live.send({ type: "answer", id: ask.id, value: null });
        await live.next((message) => message.type === "asked");
      });
      await saw("touched clicked:touch slid:touch scrolled", () =>
        swipe({ x: 0.5, y: 150 }, { x: 0.5, y: 110 }),
      );
      expect(live.messages.filter(({ type }) => type === "ask")).toEqual([]);
      await live.close();
    },
    CALL_MS,
  );

  it(
    "gives the owner the computer version and the phone version back on request, still under a finger, and opens the page again without sending a form twice",
    async () => {
      await act({ action: "open", url: "http://shape.invalid/order", place: placeOf(PHONE) });
      const live = browser.watch(PHONE_WATCH);
      await live.next((message) => message.type === "ready");
      await live.frame();
      const becomes = async (mode: "takeover" | "view") => {
        live.send({ type: "control", mode });
        await live.next((message) => message.type === "control" && message.mode === mode);
      };
      const turned = async (desk: boolean) => {
        await becomes("takeover");
        live.send({ type: "shape", desk, screen: PHONE });
        const { width, height } = await live.next(
          (message) => message.type === "frame" && (message.width ?? 0) > 1_000 === desk,
        );
        await becomes("view");
        return { width, height };
      };
      expect(await turned(true)).toEqual({ width: 1280, height: 2293 });
      expect(await browser.titleBecomes("1280:touch:automated")).toBe("1280:touch:automated");
      expect(agents.get("/order")).toMatch(/X11; Linux.* HeadlessChrome\/\d+\S* Safari/u);
      expect(await turned(false)).toEqual({ width: 402, height: 720 });
      expect(await browser.titleBecomes("402:touch:automated")).toBe("402:touch:automated");
      expect(agents.get("/order")).toMatch(/Android/u);

      const asked = () =>
        visits.filter(({ path }) => path === "/order").map(({ method }) => method);
      const before = asked().length;
      const loads = async (count: number) =>
        await vi.waitFor(() => expect(asked().length).toBe(before + count), CALL_MS);
      await becomes("takeover");
      live.send({ type: "again" });
      await loads(1);
      live.send({ type: "tap", x: 0.5, y: 150 / PHONE.height });
      await loads(2);
      await new Promise((resolve) => setTimeout(resolve, 500));
      live.send({ type: "again" });
      await loads(3);
      expect(asked().slice(before)).toEqual(["GET", "POST", "GET"]);
      await live.close();
    },
    CALL_MS,
  );

  it(
    "keeps the shape in a tab the page opens, and takes the desk shape when the next site is opened from a Mac",
    async () => {
      const pressNext = async () => {
        const live = browser.watch(PHONE_WATCH);
        await live.next((message) => message.type === "ready");
        const { height = 1 } = await live.frame();
        live.send({ type: "control", mode: "takeover" });
        await live.next((message) => message.type === "control");
        live.send({ type: "tap", x: 0.1, y: 40 / height });
        while (!(await live.frame()).url?.endsWith("/next"));
        await live.close();
      };
      await act({ action: "open", url: "http://shape.invalid/", place: placeOf(PHONE) });
      await pressNext();
      expect(agents.get("/next")).toMatch(/Android/u);
      expect(await browser.titleBecomes("402:touch:automated")).toBe("402:touch:automated");

      expect(
        await act({ action: "open", url: "http://desk.invalid/desk", place: placeOf(DESK) }),
      ).toMatchObject({
        page: { title: expect.stringMatching(/^1280:/u) },
      });
      expect(agents.get("/desk")).toMatch(/X11; Linux.* HeadlessChrome\/\d+\S* Safari/u);
      await pressNext();
      await vi.waitFor(
        () => expect(agents.get("/next")).toMatch(/X11; Linux.* HeadlessChrome\/\d+\S* Safari/u),
        10_000,
      );
    },
    CALL_MS,
  );
});
