import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { oneColour } from "../../scripts/operations/browser-walk/picture.mjs";
import { LiveBrowser, WATCH } from "../fixtures/live-browser.ts";

const PHONE = { width: 402, height: 720, scale: 3, mobile: true };
const SIZE = { ...WATCH, maxWidth: 1206, maxHeight: 2160, quality: 70 };
const BUSY_MS = 5_000;
const FOLLOWS_WITHIN_MS = 1_500;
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

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("[I-261228-mjnl] the owner's finger on a page that is busy with itself", () => {
  const browser = new LiveBrowser();
  let letGo: () => void = () => undefined;
  let doneAt = 0;
  let doneSaid: () => void = () => undefined;
  let done = Promise.resolve();

  beforeAll(
    () =>
      browser.start((request, response) => {
        const { pathname } = new URL(request.url ?? "/", "http://page.invalid");
        if (pathname === "/go") letGo = () => response.end("go");
        else if (pathname === "/done") {
          doneAt = Date.now();
          doneSaid();
          response.end("ok");
        } else {
          response.writeHead(200, { "content-type": "text/html" });
          response.end(page);
        }
      }),
    CALL_MS,
  );
  afterAll(() => browser.stop(), CALL_MS);

  async function takeOverBusyPage(name: string) {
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

  async function pictureAfter(live: Live, startedAt: number, plain: boolean) {
    for (;;) {
      const { data = "" } = await live.next(({ type }) => type === "frame");
      live.send({ type: "ack" });
      if (oneColour(data) === plain) return Date.now() - startedAt;
    }
  }

  const readPage = async () => JSON.stringify(await browser.act({ action: "read" }));

  it(
    "scrolls with the finger, swipe after swipe, before the page has a moment for it",
    async () => {
      const live = await takeOverBusyPage("swipes");
      let startedAt = Date.now();
      await swipe(live, 0.95, 0.05);
      expect(await pictureAfter(live, startedAt, true)).toBeLessThan(FOLLOWS_WITHIN_MS);
      startedAt = Date.now();
      await swipe(live, 0.05, 0.95);
      expect(await pictureAfter(live, startedAt, false)).toBeLessThan(FOLLOWS_WITHIN_MS);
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
      const startedAt = Date.now();
      await swipe(live, 0.95, 0.05, 40);
      expect(await pictureAfter(live, startedAt, true)).toBeLessThan(FOLLOWS_WITHIN_MS);
      expect(doneAt).toBe(0);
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
      const startedAt = Date.now();
      await swipe(live, 0.95, 0.05);
      expect(await pictureAfter(live, startedAt, true)).toBeLessThan(FOLLOWS_WITHIN_MS);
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
