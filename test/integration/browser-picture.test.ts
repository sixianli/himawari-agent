import { execFileSync } from "node:child_process";
import { readdirSync, readlinkSync, statSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { oneColour } from "../../scripts/operations/browser-walk/picture.mjs";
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

const BUSY_LONGER_THAN_A_SWIPE_MS = 1_000;
const FINGER_PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>finger</title>
<style>body { margin: 0; height: 6000px } body > * { position: absolute; left: 0; box-sizing: border-box; height: 100px; width: 402px }</style></head><body>
<button id="send" style="top: 0">send</button>
<select id="people" style="top: 100px"><option>1 人</option><option>2 人</option></select>
<div id="lock" style="top: 200px; background: #ccc; touch-action: none">slide</div>
<div id="old" style="top: 300px; background: #eee">answers only a mouse</div>
<script>
const seen = [];
const tell = (word) => {
  if (seen.at(-1) !== word) seen.push(word);
  document.title = seen.join(" ");
  fetch("/felt/" + word);
};
send.addEventListener("touchend", () => tell("touched"));
send.addEventListener("click", ({ pointerType }) => tell("clicked:" + pointerType));
lock.addEventListener("pointermove", ({ pointerType }) => tell("slid:" + pointerType));
old.addEventListener("mousedown", () => tell("grabbed"));
addEventListener("scroll", () => tell("scrolled"));
people.addEventListener("touchstart", () => {
  const until = performance.now() + ${BUSY_LONGER_THAN_A_SWIPE_MS};
  while (performance.now() < until);
}, { passive: true });
</script></body></html>`;

const SLIDER = { left: 476, top: 465, knob: 48, by: 200 };
const PAGE_MADE_FOR_A_COMPUTER = 1280;
const sliderPage = (listensTo: string) => `<!doctype html><html><head><title>waiting</title>
<style>body { margin: 0; width: ${PAGE_MADE_FOR_A_COMPUTER}px; height: 720px } #track { position: absolute; left: ${SLIDER.left}px; top: ${SLIDER.top}px; width: 328px; height: 40px; background: #eee${listensTo === "mouse" ? "" : "; touch-action: none"} }
#knob { position: absolute; left: 0; width: ${SLIDER.knob}px; height: 40px; background: #333 }</style></head><body>
<div id="track"><div id="knob"></div></div>
<script>
const names = { mouse: ["mousedown", "mousemove", "mouseup"], touch: ["touchstart", "touchmove", "touchend"], pointer: ["pointerdown", "pointermove", "pointerup"] }["${listensTo}"];
const across = (event) => (event.touches?.[0] ?? event.changedTouches?.[0] ?? event).clientX;
let from = null;
let slid = 0;
knob.addEventListener(names[0], (event) => { from = across(event); event.preventDefault(); }, { passive: false });
document.addEventListener(names[1], (event) => {
  if (from === null) return;
  slid = Math.round(across(event) - from);
  knob.style.left = slid + "px";
});
document.addEventListener(names[2], () => {
  if (from === null) return;
  from = null;
  document.title = "let go at " + Math.round(slid / 10) * 10;
  parent.postMessage(document.title, "*");
  fetch("/let-go");
});
</script></body></html>`;

const WIDE_FORM = `<!doctype html><html><head><title>form</title></head><body style="margin: 0; width: ${PAGE_MADE_FOR_A_COMPUTER}px; height: 2293px">
<select style="position: absolute; left: 960px; top: 300px; width: 160px; height: 40px"><option>1 人</option><option>2 人</option></select>
<input style="position: absolute; left: 960px; top: 400px; width: 160px; height: 40px; box-sizing: border-box"></body></html>`;

const FRAME_TOP = 60;
const LATE_MS = 700;
const LATE_PAGE = `<!doctype html><html><head><title>waiting</title>
<style>body { margin: 0; width: ${PAGE_MADE_FOR_A_COMPUTER}px; height: 720px } #knob { position: absolute; left: ${SLIDER.left}px; top: ${SLIDER.top}px; width: ${SLIDER.knob}px; height: 40px; background: #333 }</style>
<script>addEventListener("touchstart", ({ target }) => { if (target.id !== "knob") return; parent.postMessage("touched the knob", "*"); fetch("/held"); });</script>
<link rel="stylesheet" href="/late.css"></head><body><div id="knob"></div></body></html>`;

const framedSlider = (
  listensTo: string,
) => `<!doctype html><html><head><title>waiting</title></head><body style="margin: 0; width: ${PAGE_MADE_FOR_A_COMPUTER}px">
<iframe src="http://check.elsewhere/slider-${listensTo}" style="border: 0; display: block; margin-top: ${FRAME_TOP}px; width: ${PAGE_MADE_FOR_A_COMPUTER}px; height: 720px"></iframe>
<script>addEventListener("message", ({ data }) => { document.title = data; });</script></body></html>`;

const COVER_COMES_WITHIN_MS = 500;
const SLOW_MACHINE_MS = 400;
const slowMachine = `{ const until = performance.now() + ${SLOW_MACHINE_MS}; while (performance.now() < until); }`;
let cover = () => {};
const coveringSlider = sliderPage("touch").replace(
  "<script>",
  `<script>
const listen = window.addEventListener;
listen.call(window, "pointercancel", () => parent.postMessage("taken away", "*"));
listen.call(window, "touchstart", ({ target }) => { if (target.id === "knob") fetch("/held"); });
listen.call(window, "touchend", () => fetch("/let-go"));
window.addEventListener = (type, ...rest) => {
  listen.call(window, type, ...rest);
  if (type !== "pointercancel") return;
  window.addEventListener = listen;
  const waiting = new XMLHttpRequest();
  waiting.open("GET", "/until-covered", false);
  waiting.send();
};
`,
);
const COVERED_SLIDER = framedSlider("covering").replace(
  /<script>.*<\/script>/u,
  `<div id="cover" hidden style="position: absolute; inset: 0; height: 780px; background: #0f08"></div>
<script>
addEventListener("message", ({ data }) => { if (data !== "taken away") document.title = data; });
fetch("/cover-now").then(() => { cover.hidden = false; ${slowMachine} });
cover.addEventListener("touchstart", () => { cover.hidden = true; });
</script>`,
);

const MOVED_SLIDER = framedSlider("covering").replace(
  /<script>.*<\/script>/u,
  `<script>
const slider = document.querySelector("iframe");
const putAt = (px) => { slider.style.marginTop = px + "px"; };
addEventListener("message", ({ data }) => {
  if (data === "taken away") putAt(${FRAME_TOP});
  else document.title = data;
});
fetch("/cover-now").then(() => { putAt(${FRAME_TOP + 200}); ${slowMachine} });
</script>`,
);

const TICKING_PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>ticking</title></head>
<body style="font-size: 40px"><p id="clock">0</p><script>setInterval(() => { clock.textContent = Number(clock.textContent) + 1; }, 40)</script></body></html>`;
const ROUND_TRIP_MS = 200;

const HOPS = 40;
const hopPage = (
  left: number,
) => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>${left === 0 ? "arrived" : "on its way"}</title></head>
<body style="font-size: 40px">${"<p>words words words</p>".repeat(100)}<script>
if (${left} > 0) setTimeout(() => { location.href = "http://hop-${left % 7}.invalid/hop/${left - 1}"; }, ${130 + ((left * 37) % 150)});
</script></body></html>`;

const BLANK_PAGES = 20;
const turnPage = (
  left: number,
) => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>${left === 0 ? "arrived" : "on its way"}</title></head><body>
<script>
const drawn = ${left % 2 === 1};
const busyFor = (ms) => { const until = performance.now() + ms; while (performance.now() < until); };
if (!drawn) addEventListener("load", () => setTimeout(() => busyFor(250)));
if (drawn) (function draw(turn) {
  document.body.style.background = turn % 2 ? "linear-gradient(red, blue)" : "linear-gradient(blue, red)";
  requestAnimationFrame(() => draw(turn + 1));
})(0);
if (${left} > 0) setTimeout(() => { location.href = "http://turn-${left % 2 === 1 ? "blank" : "drawn"}.invalid/turn/${left - 1}"; }, ${400 + ((left * 7) % 16)});
</script></body></html>`;

const CHANGING_PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>changing</title></head>
<body style="font-size: 40px; height: 100vh; margin: 0"><p id="clock">0</p><script>
setInterval(() => { clock.textContent = Number(clock.textContent) + 1; }, 300);
addEventListener("touchstart", ({ touches: [finger] }) => { document.title = "touched " + Math.round(finger.clientX) + "," + Math.round(finger.clientY); });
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

async function visited(path: string, doing: () => void | Promise<void>) {
  const before = visits.length;
  await doing();
  await vi.waitFor(
    () => expect(visits.slice(before)).toContainEqual({ path, method: "GET" }),
    CALL_MS / 2,
  );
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
      if (path === "/late.css") {
        setTimeout(() => response.writeHead(200, { "content-type": "text/css" }).end(), LATE_MS);
        return;
      }
      if (path === "/cover-now") {
        cover = () => response.writeHead(200).end();
        return;
      }
      if (path === "/until-covered") {
        cover();
        setTimeout(() => response.writeHead(200).end(), COVER_COMES_WITHIN_MS);
        return;
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      const [, framed, slider] = /\/(framed-)?slider-(\w+)$/u.exec(path) ?? [];
      if (path === "/wide-form") response.end(WIDE_FORM);
      else if (path === "/covered-slider") response.end(COVERED_SLIDER);
      else if (path === "/moved-slider") response.end(MOVED_SLIDER);
      else if (path === "/slider-covering") response.end(coveringSlider);
      else if (slider)
        response.end(
          framed ? framedSlider(slider) : slider === "late" ? LATE_PAGE : sliderPage(slider),
        );
      else if (path.startsWith("/hop/")) response.end(hopPage(Number(path.slice(5))));
      else if (path.startsWith("/turn/")) response.end(turnPage(Number(path.slice(6))));
      else if (path === "/ticking") response.end(TICKING_PAGE);
      else if (path === "/changing") response.end(CHANGING_PAGE);
      else response.end(path === "/finger" ? FINGER_PAGE : LONG_PAGE);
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
    "keeps the finger on the spot and the picture moving while the card and the full screen sharpen the same page at once",
    async () => {
      await act({ action: "open", url: "http://shape.invalid/changing", place: placeOf(PHONE) });
      const [card, full] = [
        browser.watch({ ...PHONE_WATCH, maxWidth: 1134 }),
        browser.watch(PHONE_WATCH),
      ] as const;
      await Promise.all([card, full].map((live) => live.next(({ type }) => type === "ready")));
      await Promise.all([framesFor(card, 4_000), framesFor(full, 4_000)]);
      expect(await framesFor(full, 1_500)).not.toEqual([]);
      full.send({ type: "control", mode: "takeover" });
      await full.next((message) => message.type === "control");
      const [watching, driving] = [framesFor(card, 2_000), framesFor(full, 2_000)];
      full.send({ type: "tap", x: 200 / PHONE.width, y: 360 / PHONE.height });
      await Promise.all([watching, driving]);
      full.send({ type: "control", mode: "view" });
      expect(await browser.titleBecomes("touched 200,360")).toBe("touched 200,360");
      await Promise.all([card.close(), full.close()]);
    },
    CALL_MS,
  );

  it(
    "tells the full screen how big the page is while the card in the chat still takes its sharp picture",
    async () => {
      await act({ action: "open", url: "http://shape.invalid/ticking", place: placeOf(PHONE) });
      const { width, height } = PHONE;
      const sizes = new Set<string>();
      const card = browser.watch({ ...PHONE_WATCH, maxWidth: 1134 });
      await card.next((message) => message.type === "ready");
      const watching = framesFor(card, 4_000);
      for (let round = 0; round < 8; round += 1) {
        const full = browser.watch(PHONE_WATCH);
        const frame = await full.frame();
        sizes.add(`${frame.width}x${frame.height}`);
        await full.close();
      }
      await watching;
      await card.close();
      expect([...sizes]).toEqual([`${width}x${height}`]);
    },
    CALL_MS,
  );

  it(
    "has the next picture on its way to a far away phone before the last one has arrived",
    async () => {
      const live = browser.watch(PHONE_WATCH);
      onTestFinished(() => live.close());
      await live.next((message) => message.type === "ready");
      live.send({ type: "control", mode: "takeover" });
      await framesFor(live, 1_000, ROUND_TRIP_MS);
      const [frames] = await Promise.all([
        framesFor(live, 6_000, ROUND_TRIP_MS),
        scrollFor(live, 6_000),
      ]);
      const from = Date.now() - 4_000;
      const apart = frames
        .map(({ at }, index) => ({ at, after: at - (frames[index - 1]?.at ?? 0) }))
        .filter(({ at }) => at >= from);
      const together = apart.filter(({ after }) => after < ROUND_TRIP_MS);
      expect(together.length / apart.length).toBeGreaterThan(0.5);
    },
    CALL_MS,
  );

  it(
    "[I-261224-ugnp] still takes pictures after many pages gave way to the next one while their picture was taken",
    async () => {
      await act({ action: "open", url: "http://shape.invalid/", place: placeOf(PHONE) });
      const live = browser.watch(PHONE_WATCH);
      onTestFinished(() => live.close());
      await live.next((message) => message.type === "ready");
      const watching = framesFor(live, 30_000);
      await act({ action: "open", url: `http://hop.invalid/hop/${HOPS}`, place: placeOf(PHONE) });
      expect(await browser.titleBecomes("arrived")).toBe("arrived");
      expect(await act({ action: "read", stepImageQuality: 50 })).toHaveProperty("stepImage");
      await watching;
    },
    CALL_MS,
  );

  it(
    "[I-261224-1qh9] never shows the page before as the blank one that came after it",
    async () => {
      await act({ action: "open", url: "http://shape.invalid/", place: placeOf(PHONE) });
      const live = browser.watch(PHONE_WATCH);
      onTestFinished(() => live.close());
      await live.next((message) => message.type === "ready");
      const said: LiveMessage[] = [];
      const listening = setInterval(() => {
        for (const message of live.messages.splice(0)) {
          said.push(message);
          if (isFrame(message)) live.send({ type: "ack" });
        }
      }, 5);
      onTestFinished(() => clearInterval(listening));
      const turns = 2 * BLANK_PAGES - 1;
      await act({
        action: "open",
        url: `http://turn-drawn.invalid/turn/${turns}`,
        place: placeOf(PHONE),
      });
      const turned = () => said.filter(({ url }) => url?.endsWith("/turn/0"));
      await vi.waitFor(() => expect(turned().length).toBeGreaterThan(0), 60_000);
      let site = "";
      const asBlank = said.flatMap((message) => {
        if (message.type === "state") site = message.state?.site ?? "";
        return isFrame(message) && site === "turn-blank.invalid" ? [message.data ?? ""] : [];
      });
      expect(asBlank).not.toEqual([]);
      expect(asBlank.filter((picture) => !oneColour(picture))).toEqual([]);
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
      const felt = (word: string, touching: () => Promise<void>) => () =>
        visited(`/felt/${word}`, touching);
      await saw(
        "touched clicked:touch",
        felt("clicked:touch", () => tap(50)),
      );
      await saw(
        "touched clicked:touch slid:touch",
        felt("slid:touch", () => swipe({ x: 0.1, y: 250 }, { x: 0.8, y: 250 })),
      );
      await saw("touched clicked:touch slid:touch", async () => {
        await tap(150);
        const ask = await live.next((message) => message.type === "ask");
        expect(ask).toMatchObject({ kind: "choose" });
        live.send({ type: "answer", id: ask.id, value: null });
        await live.next((message) => message.type === "asked");
      });
      await saw(
        "touched clicked:touch slid:touch scrolled",
        felt("scrolled", () => swipe({ x: 0.5, y: 150 }, { x: 0.5, y: 110 })),
      );
      await saw(
        "touched clicked:touch slid:touch scrolled",
        felt("scrolled", () => swipe({ x: 0.5, y: 330 }, { x: 0.5, y: 250 })),
      );
      expect(live.messages.filter(({ type }) => type === "ask")).toEqual([]);
      await live.close();
    },
    CALL_MS,
  );

  it(
    "finds what the owner taps on a page made for a computer, and shows the menu and the keyboard beside it",
    async () => {
      await act({ action: "open", url: "http://shape.invalid/wide-form", place: placeOf(PHONE) });
      const live = browser.watch(PHONE_WATCH);
      await live.next((message) => message.type === "ready");
      live.send({ type: "control", mode: "takeover", asks: true });
      await live.next((message) => message.type === "control");
      const { width = 1, height = 1 } = await live.frame();
      const tall = (height * PAGE_MADE_FOR_A_COMPUTER) / width;
      const boxAt = (top: number) => ({
        x: expect.closeTo(960 / PAGE_MADE_FOR_A_COMPUTER, 2),
        y: expect.closeTo(top / tall, 2),
        width: expect.closeTo(160 / PAGE_MADE_FOR_A_COMPUTER, 2),
        height: expect.closeTo(40 / tall, 2),
      });
      live.send({ type: "tap", x: 1040 / PAGE_MADE_FOR_A_COMPUTER, y: 320 / tall });
      const ask = await live.next((message) => message.type === "ask");
      expect(ask).toMatchObject({ kind: "choose", box: boxAt(300) });
      live.send({ type: "answer", id: ask.id, value: null });
      await live.next((message) => message.type === "asked");
      live.send({ type: "tap", x: 1040 / PAGE_MADE_FOR_A_COMPUTER, y: 420 / tall });
      const focus = await live.next(
        (message) => message.type === "focus" && message.editable === true,
      );
      expect(focus).toMatchObject({ box: boxAt(400) });
      await live.close();
    },
    CALL_MS,
  );

  it.each(
    ["mouse", "touch", "pointer"].flatMap((listensTo) =>
      [
        ["phone", "the page"],
        ["computer", "the page"],
        ["phone", "another site's frame"],
        ["computer", "another site's frame"],
        ...(listensTo === "touch" ? [] : [["Mac", "another site's frame"]]),
      ].map(([version, inside]) => ({ listensTo, version, inside })),
    ),
  )(
    "drags a small slider made for a computer that listens to the $listensTo, in the $version version, inside $inside",
    async ({ listensTo, version, inside }) => {
      const framed = inside !== "the page";
      await act({
        action: "open",
        url: `http://shape.invalid/${framed ? "framed-" : ""}slider-${listensTo}`,
        place: placeOf(version === "Mac" ? DESK : PHONE),
      });
      const live = browser.watch(PHONE_WATCH);
      onTestFinished(() => live.close());
      await live.next((message) => message.type === "ready");
      live.send({ type: "control", mode: "takeover", asks: true });
      await live.next((message) => message.type === "control");
      const desk = version === "computer";
      if (desk) live.send({ type: "shape", desk, screen: PHONE });
      let shown = await live.frame();
      while ((shown.width ?? 0) > 1_000 !== (version !== "phone")) shown = await live.frame();
      const { width = 1, height = 1 } = shown;
      const shrunk = width / PAGE_MADE_FOR_A_COMPUTER;
      const at = (x: number) => (x * shrunk) / width;
      const y = ((SLIDER.top + 20 + (framed ? FRAME_TOP : 0)) * shrunk) / height;
      const start = SLIDER.left + SLIDER.knob / 2;
      live.send({ type: "press", phase: "down", x: at(start), y });
      for (let step = 1; step <= 10; step += 1) {
        await new Promise((resolve) => setTimeout(resolve, 16));
        live.send({ type: "press", phase: "move", x: at(start + (SLIDER.by * step) / 10), y });
      }
      await visited("/let-go", () =>
        live.send({ type: "press", phase: "up", x: at(start + SLIDER.by), y }),
      );
      live.send({ type: "control", mode: "view" });
      await live.next((message) => message.type === "control" && message.mode === "view");
      expect(await browser.titleBecomes(`let go at ${SLIDER.by}`)).toBe(`let go at ${SLIDER.by}`);
    },
    CALL_MS,
  );

  it(
    "puts the finger down in another site's frame only once Chromium has drawn that frame",
    async () => {
      await act({
        action: "open",
        url: "http://shape.invalid/framed-slider-late",
        place: placeOf(PHONE),
      });
      const live = browser.watch(PHONE_WATCH);
      onTestFinished(() => live.close());
      await live.next((message) => message.type === "ready");
      live.send({ type: "control", mode: "takeover", asks: true });
      await live.next((message) => message.type === "control");
      const desk = {
        width: PAGE_MADE_FOR_A_COMPUTER,
        height: (PHONE.height * PAGE_MADE_FOR_A_COMPUTER) / PHONE.width,
      };
      live.send({ type: "shape", desk: true, screen: PHONE });
      await visited("/held", () =>
        live.send({
          type: "tap",
          x: (SLIDER.left + SLIDER.knob / 2) / desk.width,
          y: (SLIDER.top + 20 + FRAME_TOP) / desk.height,
        }),
      );
      live.send({ type: "control", mode: "view" });
      await live.next((message) => message.type === "control" && message.mode === "view");
      expect(await browser.titleBecomes("touched the knob")).toBe("touched the knob");
    },
    CALL_MS,
  );

  it.each([
    ["gave the finger to the page around another site's frame", "covered"],
    ["put the finger down elsewhere in another site's frame", "moved"],
  ])(
    "[I-261224-hrhi] presses again when Chromium %s",
    async (_, slider) => {
      await act({
        action: "open",
        url: `http://shape.invalid/${slider}-slider`,
        place: placeOf(PHONE),
      });
      const live = browser.watch(PHONE_WATCH);
      onTestFinished(() => live.close());
      await live.next((message) => message.type === "ready");
      live.send({ type: "control", mode: "takeover", asks: true });
      await live.next((message) => message.type === "control");
      live.send({ type: "shape", desk: true, screen: PHONE });
      while ((await live.frame()).width !== PAGE_MADE_FOR_A_COMPUTER);
      const deskHeight = (PHONE.height * PAGE_MADE_FOR_A_COMPUTER) / PHONE.width;
      const at = (x: number) => x / PAGE_MADE_FOR_A_COMPUTER;
      const y = (SLIDER.top + 20 + FRAME_TOP) / deskHeight;
      const start = SLIDER.left + SLIDER.knob / 2;
      await visited("/held", () => live.send({ type: "press", phase: "down", x: at(start), y }));
      await visited("/let-go", () => {
        for (let step = 1; step <= 10; step += 1)
          live.send({ type: "press", phase: "move", x: at(start + (SLIDER.by * step) / 10), y });
        live.send({ type: "press", phase: "up", x: at(start + SLIDER.by), y });
      });
      live.send({ type: "control", mode: "view" });
      await live.next((message) => message.type === "control" && message.mode === "view");
      expect(await browser.titleBecomes(`let go at ${SLIDER.by}`)).toBe(`let go at ${SLIDER.by}`);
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

  it(
    "[I-261228-mjnl] draws in memory and never in a file, because the production disk cannot keep up with a finger",
    async () => {
      await act({ action: "open", url: "http://ticking.invalid/ticking", place: placeOf(PHONE) });
      const live = browser.watch(PHONE_WATCH);
      await live.next((message) => message.type === "ready");
      await framesFor(live, 500);
      onTestFinished(() => live.close());
      const drawnIn = execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" })
        .split("\n")
        .filter((line) => line.includes(`--user-data-dir=${browser.home}`))
        .flatMap((line) => {
          const files = `/proc/${line.trim().split(" ")[0]}/fd`;
          return readdirSync(files).map((name) => {
            try {
              return statSync(`${files}/${name}`).size === 0
                ? ""
                : readlinkSync(`${files}/${name}`);
            } catch {
              return "";
            }
          });
        })
        .filter((file) => path.basename(file).startsWith(".org.chromium"))
        .map((file) => path.dirname(file));
      expect(new Set(drawnIn)).toEqual(new Set(["/dev/shm"]));
    },
    CALL_MS,
  );
});
