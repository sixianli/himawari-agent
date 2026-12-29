import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { oneColour } from "../../scripts/operations/browser-walk/picture.mjs";
import { LiveBrowser, WATCH } from "../fixtures/live-browser.ts";

const PHONE = { width: 402, height: 720, scale: 3, mobile: true };
const SIZE = { ...WATCH, maxWidth: 1206, maxHeight: 2160, quality: 70 };
const BUSY_MS = 5_000;
const CALL_MS = 60_000;

const page = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>busy</title>
<style>body{margin:0;height:9000px;background:#fff}#lines{height:300px;background:repeating-linear-gradient(45deg,#000 0 3px,#f00 3px 7px)}
button{position:absolute;top:320px;left:0;width:100%;height:120px}</style></head>
<body><div id="lines"></div><button>pay</button><script>
let clicks = 0;
document.querySelector("button").addEventListener("click", (event) => { clicks += 1; event.target.textContent = "clicked " + clicks; });
document.addEventListener("touchstart", () => undefined);
document.addEventListener("pointerdown", () => undefined);
const work = () => { const until = Date.now() + ${BUSY_MS}; while (Date.now() < until); fetch("/done"); };
if (location.host.startsWith("midway")) addEventListener("scroll", work, { once: true });
else fetch("/go").then(work);
</script></body></html>`;

const LAST_MOVE = 30;
const slider = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>slider</title>
<style>body{margin:0}#knob{position:absolute;top:300px;left:0;width:80px;height:80px;background:#06f}</style></head>
<body><div id="knob"></div><script>
const knob = document.getElementById("knob");
let moves = 0;
knob.addEventListener("touchmove", (event) => {
  event.preventDefault();
  const until = Date.now() + (moves === 0 ? 800 : 60);
  while (Date.now() < until);
  moves += 1;
  const x = Math.round(event.touches[0].clientX);
  knob.style.left = x + "px";
  fetch("/at?x=" + x + "&moves=" + moves);
}, { passive: false });
</script></body></html>`;

const BUSY_WHILE_HELD_MS = 3_000;
const mouseOnly = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>mouse</title>
<style>body{margin:0;height:9000px}#lines{height:300px;background:repeating-linear-gradient(45deg,#000 0 3px,#f00 3px 7px)}
#knob{position:absolute;top:340px;left:0;width:80px;height:80px;background:#06f}</style></head>
<body><div id="lines"></div><div id="knob"></div><script>
let held = false;
document.addEventListener("mousedown", ({ target }) => { held = target.id === "knob"; });
document.addEventListener("mousemove", ({ clientX }) => { if (held) document.getElementById("knob").style.left = clientX + "px"; });
document.addEventListener("mouseup", ({ clientX }) => { if (held) fetch("/at?x=" + Math.round(clientX) + "&moves=0"); held = false; });
fetch("/go").then(() => { const until = Date.now() + ${BUSY_WHILE_HELD_MS}; while (Date.now() < until); fetch("/done"); });
</script></body></html>`;

const TURN = 6;
const lateKnob = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>late</title>
<style>body{margin:0;font:14px serif}#knob{position:absolute;left:200px;top:300px;width:100px;height:100px;background:#06f}</style></head>
<body><div id="knob"></div><p id="turns">0</p><script>
document.addEventListener("mousedown", ({ clientX, clientY }) => fetch("/at?x=" + Math.round(clientX) + "&moves=" + Math.round(clientY)), true);
const busy = () => { const until = performance.now() + 350; while (performance.now() < until); };
fetch("/turns").then(async (answer) => {
  const told = answer.body.getReader();
  while (!(await told.read()).done) { document.getElementById("turns").textContent += "."; setTimeout(busy); }
});
</script></body></html>`;

const SLOW_TURNS = 10;
const slowKnob = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>slow</title>
<style>body{margin:0;font:14px serif}#knob{position:absolute;left:40px;top:300px;width:80px;height:80px;background:#06f}</style></head>
<body><div id="knob"></div><p id="drags">0</p><script>
let from = null;
const drags = document.getElementById("drags");
document.addEventListener("mousedown", (event) => { event.preventDefault(); from = Math.round(event.clientX); }, true);
document.addEventListener("mouseup", ({ clientX }) => {
  drags.textContent += ".";
  fetch("/at?x=" + from + "&moves=" + Math.round(clientX));
}, true);
</script></body></html>`;

const plain = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>plain</title></head>
<body style="margin:0;height:600px">plain</body></html>`;

const FRAMES = 12;
const growing = `<!doctype html><title>growing</title><button>add</button><script>
document.querySelector("button").onclick = () => {
  for (let frame = 0; frame < ${FRAMES}; frame += 1) document.body.append(document.createElement("iframe"));
};
</script>`;

class TellingBrowser extends LiveBrowser {
  override environment(proxyPassword?: string) {
    return { ...super.environment(proxyPassword), DEBUG: "pw:protocol" };
  }
}

const pageOf: Record<string, string> = {
  slider,
  growing,
  knob: mouseOnly,
  menus: mouseOnly,
  late: lateKnob,
  slow: slowKnob,
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("[I-261228-mjnl] the owner's finger on a page that is busy with itself", () => {
  const browser = new LiveBrowser();
  let letGo: () => void = () => undefined;
  let turnBusy: () => void = () => undefined;
  let doneAt = 0;
  let doneSaid: () => void = () => undefined;
  let done = Promise.resolve();
  let places: { x: number; moves: number }[] = [];

  beforeAll(
    () =>
      browser.start((request, response) => {
        const { pathname, searchParams } = new URL(request.url ?? "/", "http://page.invalid");
        if (pathname === "/go") letGo = () => response.end("go");
        else if (pathname === "/turns") {
          response.writeHead(200);
          response.flushHeaders();
          turnBusy = () => response.write("x");
        } else if (pathname === "/done") {
          doneAt = Date.now();
          doneSaid();
          response.end("ok");
        } else if (pathname === "/at") {
          places.push({
            x: Number(searchParams.get("x")),
            moves: Number(searchParams.get("moves")),
          });
          response.end("ok");
        } else {
          response.writeHead(200, { "content-type": "text/html" });
          response.end(pageOf[request.headers.host?.split(".")[0] ?? ""] ?? page);
        }
      }),
    CALL_MS,
  );
  afterAll(() => browser.stop(), CALL_MS);

  async function takeOverBusyPage(name: string, busyNow = true) {
    done = new Promise((resolve) => {
      doneSaid = resolve;
    });
    doneAt = 0;
    const place = { locale: "zh-CN", timeZone: "Asia/Tokyo", screen: PHONE };
    await browser.act({ action: "open", url: `http://${name}.invalid/`, place });
    const live = browser.watch(SIZE);
    await live.next(({ type }) => type === "ready");
    live.send({ type: "control", mode: "takeover", asks: true });
    await live.next(({ type }) => type === "control");
    await live.picturesUntilStill(600);
    if (!busyNow) return live;
    letGo();
    await pause(300);
    return live;
  }

  type Live = Awaited<ReturnType<typeof takeOverBusyPage>>;

  async function swipe(live: Live, from: number, to: number, everyMs = 16) {
    live.send({ type: "press", phase: "down", x: 0.5, y: from });
    for (let step = 1; step <= 10; step += 1) {
      await pause(everyMs);
      live.send({ type: "press", phase: "move", x: 0.5, y: from + ((to - from) * step) / 10 });
    }
    live.send({ type: "press", phase: "up", x: 0.5, y: to });
  }

  async function pictureAfter(live: Live, plain: boolean) {
    for (;;) {
      const { data = "" } = await live.next(({ type }) => type === "frame");
      live.send({ type: "ack" });
      if (oneColour(data) === plain) return;
    }
  }

  const readPage = async () => JSON.stringify(await browser.act({ action: "read" }));

  it(
    "scrolls with the finger, swipe after swipe, before the page has a moment for it",
    async () => {
      const live = await takeOverBusyPage("swipes");
      await swipe(live, 0.95, 0.05);
      await pictureAfter(live, true);
      await swipe(live, 0.05, 0.95);
      await pictureAfter(live, false);
      expect(doneAt).toBe(0);
      await done;
      await live.close();
    },
    CALL_MS,
  );

  it(
    "keeps up with a finger that is already moving when the page turns busy under it",
    async () => {
      const live = await takeOverBusyPage("midway");
      await swipe(live, 0.95, 0.05, 40);
      await pictureAfter(live, true);
      expect(doneAt).toBe(0);
      await done;
      await live.close();
    },
    CALL_MS,
  );

  it(
    "drags a slider that only knows the mouse, though the page is busy the whole time the finger is down",
    async () => {
      places = [];
      const live = await takeOverBusyPage("knob", false);
      const y = 380 / PHONE.height;
      live.send({ type: "press", phase: "down", x: 0.1, y });
      await pause(300);
      letGo();
      await pause(100);
      for (let step = 1; step <= 10; step += 1) {
        live.send({ type: "press", phase: "move", x: 0.1 + step * 0.06, y });
        await pause(16);
      }
      live.send({ type: "press", phase: "up", x: 0.7, y });
      await done;
      await live.picturesUntilStill(600);
      expect(places).toEqual([{ x: Math.round(0.7 * PHONE.width), moves: 0 }]);
      await live.close();
    },
    CALL_MS,
  );

  it.each([
    { finger: "stays down longer than the page is busy", stepMs: 400 },
    { finger: "is gone before the page has a moment", stepMs: 16 },
  ])(
    "drags a slider that only knows the mouse, though the page was already busy when the finger came down and the finger $finger",
    async ({ stepMs }) => {
      places = [];
      const live = await takeOverBusyPage("knob");
      const y = 380 / PHONE.height;
      live.send({ type: "press", phase: "down", x: 0.1, y });
      for (let step = 1; step <= 10; step += 1) {
        await pause(stepMs);
        live.send({ type: "press", phase: "move", x: 0.1 + step * 0.06, y });
      }
      live.send({ type: "press", phase: "up", x: 0.7, y });
      await done;
      await expect
        .poll(() => places, { timeout: 10_000 })
        .toEqual([{ x: Math.round(0.7 * PHONE.width), moves: 0 }]);
      await live.close();
    },
    CALL_MS,
  );

  it(
    "[I-261229-xqas] puts the mouse down where the finger was, though the page was too busy to draw itself again after a sharp picture",
    async () => {
      places = [];
      const live = await takeOverBusyPage("late", false);
      const looking = live.picturesUntilStill(TURN * 4_000).catch(() => undefined);
      const y = 350 / PHONE.height;
      for (let turn = 0; turn < TURN; turn += 1) {
        turnBusy();
        await pause(turn * 70);
        turnBusy();
        await pause(60);
        live.send({ type: "press", phase: "down", x: 250 / PHONE.width, y });
        for (let step = 1; step <= 8; step += 1) {
          await pause(30);
          live.send({ type: "press", phase: "move", x: (250 + step * 12) / PHONE.width, y });
        }
        live.send({ type: "press", phase: "up", x: 346 / PHONE.width, y });
        await expect.poll(() => places.length, { timeout: 10_000 }).toBe(turn + 1);
        await pause(700);
      }
      expect(places).toEqual(Array.from({ length: TURN }, () => ({ x: 250, moves: 350 })));
      await live.close();
      await looking;
    },
    CALL_MS,
  );

  it(
    "[I-261229-xqas] drags from where the finger was to where it left, though the page is so slow that the finger is gone first",
    async () => {
      places = [];
      const live = await takeOverBusyPage("slow", false);
      void live.picturesUntilStill(CALL_MS).catch(() => undefined);
      const quicken = browser.stutter(250, 50);
      onTestFinished(quicken);
      const y = 340 / PHONE.height;
      for (let turn = 0; turn < SLOW_TURNS; turn += 1) {
        live.send({ type: "press", phase: "down", x: 80 / PHONE.width, y });
        for (let step = 1; step <= 10; step += 1) {
          await pause(16);
          live.send({ type: "press", phase: "move", x: (80 + step * 20) / PHONE.width, y });
        }
        live.send({ type: "press", phase: "up", x: 280 / PHONE.width, y });
        await expect.poll(() => places.length, { timeout: 10_000 }).toBe(turn + 1);
        await pause(300 + turn * 70);
      }
      expect(places).toEqual(Array.from({ length: SLOW_TURNS }, () => ({ x: 80, moves: 280 })));
      quicken();
      await live.close();
    },
    CALL_MS,
  );

  it.each([
    { swipe: "right across the middle", from: 0.2, to: 0.8, first: "before", ends: "after" },
    { swipe: "left across the middle", from: 0.8, to: 0.2, first: "before", ends: "after" },
    { swipe: "in from the left edge", from: 0.01, to: 0.6, first: "before", ends: "before" },
    {
      swipe: "only a little in from the edge",
      from: 0.01,
      to: 0.1,
      first: "before",
      ends: "after",
    },
    {
      swipe: "in from the edge of the first page",
      from: 0.01,
      to: 0.6,
      first: null,
      ends: "after",
    },
  ])(
    "[I-261229-6y3p] is on the $ends page after the finger swipes $swipe",
    async ({ from, to, first, ends }) => {
      const own = new LiveBrowser();
      await own.start((_, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end(plain);
      });
      onTestFinished(() => own.stop());
      const place = { locale: "zh-CN", timeZone: "Asia/Tokyo", screen: PHONE };
      if (first) await own.act({ action: "open", url: `http://${first}.invalid/`, place });
      await own.act({ action: "open", url: "http://after.invalid/", place });
      const live = own.watch(SIZE);
      live.send({ type: "control", mode: "takeover", asks: true });
      await live.next(({ type }) => type === "control");
      await live.picturesUntilStill(600);
      live.send({ type: "press", phase: "down", x: from, y: 0.4 });
      for (let step = 1; step <= 10; step += 1) {
        await pause(16);
        live.send({ type: "press", phase: "move", x: from + ((to - from) * step) / 10, y: 0.4 });
      }
      live.send({ type: "press", phase: "up", x: to, y: 0.4 });
      await pause(1_000);
      live.send({ type: "control", mode: "view" });
      await live.next(({ type, mode }) => type === "control" && mode === "view");
      const { page: now } = await own.act({ action: "read" });
      expect(now).toMatchObject({ url: `http://${ends}.invalid/` });
      await live.close();
    },
    CALL_MS,
  );

  it(
    "REVERSE: does not drag with the mouse what a quick swipe has already scrolled",
    async () => {
      places = [];
      const live = await takeOverBusyPage("knob");
      await swipe(live, 0.95, 0.05);
      await pictureAfter(live, true);
      await done;
      await live.picturesUntilStill(600);
      expect(places).toEqual([]);
      await live.close();
    },
    CALL_MS,
  );

  it(
    "still scrolls a busy page that only knows the mouse",
    async () => {
      const live = await takeOverBusyPage("menus", false);
      live.send({ type: "press", phase: "down", x: 0.5, y: 0.95 });
      await pause(300);
      letGo();
      await pause(100);
      for (let step = 1; step <= 10; step += 1) {
        live.send({ type: "press", phase: "move", x: 0.5, y: 0.95 - step * 0.09 });
        await pause(16);
      }
      await pictureAfter(live, true);
      expect(doneAt).toBe(0);
      live.send({ type: "press", phase: "up", x: 0.5, y: 0.05 });
      await done;
      await live.close();
    },
    CALL_MS,
  );

  it.each([8, 12, 16])(
    "goes as far as the finger went when the page turns busy under a quick swipe, one move every %i ms",
    async (everyMs) => {
      const live = await takeOverBusyPage("midway");
      await swipe(live, 0.95, 0.05, everyMs);
      await pictureAfter(live, true);
      await done;
      await live.close();
    },
    CALL_MS,
  );

  it(
    "does not make a swipe wait for a tap the page has not answered, and does not land that tap on whatever is there by then",
    async () => {
      const live = await takeOverBusyPage("tap-then-swipe");
      live.send({ type: "press", phase: "down", x: 0.5, y: 0.5 });
      live.send({ type: "press", phase: "up", x: 0.5, y: 0.5 });
      await pause(200);
      await swipe(live, 0.95, 0.05);
      await pictureAfter(live, true);
      expect(doneAt).toBe(0);
      await done;
      await pause(300);
      await live.close();
      const read = await readPage();
      expect(read).toContain("pay");
      expect(read).not.toContain("clicked");
    },
    CALL_MS,
  );

  async function dragSlider(name: string) {
    places = [];
    const live = await takeOverBusyPage(name);
    const at = (move: number) => 0.1 + move * 0.02;
    live.send({ type: "press", phase: "down", x: at(0), y: 0.47 });
    for (let move = 1; move <= LAST_MOVE; move += 1) {
      await pause(30);
      live.send({ type: "press", phase: "move", x: at(move), y: 0.47 });
    }
    await expect.poll(() => places.at(-1)?.x, { timeout: 30_000 }).toBe(281);
    const told = places.length;
    live.send({ type: "press", phase: "up", x: at(LAST_MOVE), y: 0.47 });
    await live.close();
    return told;
  }

  it(
    "keeps a slider under the finger on a page that is slower than the finger, by skipping places the finger has left",
    async () => expect(await dragSlider("slider")).toBeLessThan(LAST_MOVE / 2),
    CALL_MS,
  );

  it(
    "asks Chromium to tell of each new frame only once, because telling copies the names of all the page's running scripts",
    async () => {
      const telling = new TellingBrowser();
      await telling.start((_request, response) => response.end(growing));
      onTestFinished(() => telling.stop());
      const opened = await telling.act({ action: "open", url: "http://growing.example/" });
      const live = telling.watch();
      await live.next((message) => message.type === "ready");
      const add = /\[(e\d+) button "add"\]/u.exec(String(opened["text"]))?.[1];
      await telling.act({ action: "click", ref: add });
      const told = async () =>
        (await telling.log()).split('"method":"Page.frameAttached"').length - 1;
      await expect.poll(told, { timeout: 30_000 }).toBeGreaterThanOrEqual(FRAMES);
      await telling.act({ action: "read" });
      await live.close();
      expect(await told()).toBe(FRAMES);
    },
    CALL_MS,
  );

  it(
    "leaves a note of how many pictures the phone got and how long one took, once the owner stops watching",
    async () => {
      const live = await takeOverBusyPage("noted");
      await live.close();
      await expect
        .poll(() => browser.log())
        .toMatch(/"event":"live.line","pictures":[1-9]\d*,"kilobytes":\d+,"backMs":\d+/u);
    },
    CALL_MS,
  );

  it(
    "REVERSE: still gives the page a tap nothing came after, once it has time for it",
    async () => {
      const live = await takeOverBusyPage("tap");
      live.send({ type: "press", phase: "down", x: 0.5, y: 0.5 });
      live.send({ type: "press", phase: "up", x: 0.5, y: 0.5 });
      await done;
      await pause(500);
      await live.close();
      expect(await readPage()).toContain("clicked 1");
    },
    CALL_MS,
  );
});
