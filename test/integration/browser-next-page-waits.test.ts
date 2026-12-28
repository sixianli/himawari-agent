import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LiveBrowser, WATCH } from "../fixtures/live-browser.ts";

const PHONE = { width: 402, height: 720, scale: 3, mobile: true };
const SIZE = { ...WATCH, maxWidth: 1206, maxHeight: 2160, quality: 70 };
const CALL_MS = 60_000;

const here = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>here</title>
<style>body{margin:0}a,button{display:block;width:100%;height:240px}</style></head>
<body><a href="/next">next</a><button>count</button><script>
let taps = 0;
document.querySelector("button").addEventListener("click", () => { taps += 1; fetch("/tapped?" + taps); });
</script></body></html>`;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("[I-261228-mjnl] the owner's finger while the next page's site has not answered yet", () => {
  const browser = new LiveBrowser();
  const tapped: string[] = [];
  let asked = 0;
  let answer: () => void = () => undefined;

  beforeAll(
    () =>
      browser.start((request, response) => {
        const { pathname, search } = new URL(request.url ?? "/", "http://page.invalid");
        response.setHeader("content-type", "text/html");
        if (pathname === "/tapped") {
          tapped.push(search);
          response.end("ok");
        } else if (pathname === "/next") {
          asked += 1;
          answer = () => response.end("<!doctype html><title>next</title><h1>arrived</h1>");
        } else response.end(here);
      }),
    CALL_MS,
  );
  afterAll(() => browser.stop(), CALL_MS);

  it(
    "still gives every tap to the page that is on the screen, and lets the phone change the picture size without holding up the finger",
    async () => {
      const place = { locale: "zh-CN", timeZone: "Asia/Tokyo", screen: PHONE };
      await browser.act({ action: "open", url: "http://here.invalid/", place });
      const live = browser.watch(SIZE);
      await live.next(({ type }) => type === "ready");
      live.send({ type: "control", mode: "takeover", asks: true });
      await live.next(({ type }) => type === "control");
      await live.picturesUntilStill(600);
      live.send({ type: "tap", x: 0.5, y: 0.1 });
      await expect.poll(() => asked).toBe(1);
      await live.picturesUntilStill(600);
      for (const count of [1, 2]) {
        live.send({ type: "frame", maxWidth: 1206, maxHeight: 2160 - count, quality: 70 });
        live.send({ type: "tap", x: 0.5, y: 0.5 });
        await pause(1_500);
      }
      const whileWaiting = [...tapped];
      answer();
      await live.next(({ state }) => state?.url?.endsWith("/next") === true);
      await live.close();
      expect(whileWaiting).toEqual(["?1", "?2"]);
      expect(await browser.log()).not.toContain('"step":"stuck"');
    },
    CALL_MS,
  );
});
