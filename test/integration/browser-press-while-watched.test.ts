import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CALL_MS } from "../fixtures/browser-tool-harness.ts";
import { LiveBrowser, WATCH } from "../fixtures/live-browser.ts";

const PHONE = { width: 402, height: 720, scale: 3, mobile: true };
const PRESSES = 25;

const PAGE = `<!doctype html><html><head><title>search</title>
<style>li { position: relative; width: 900px } [role=link] { position: absolute; inset: 1px } .row { position: relative; padding: 24px; cursor: pointer }</style></head><body>
<input aria-label="Words"><button onclick="document.title = 'searched ' + (times += 1)">Search</button>
<ul><li><div role="link" tabindex="0" aria-label="Select this flight"></div>
<div class="row" onclick="document.title = 'picked ' + (times += 1)">22:20 – 1:10</div></li></ul>
<p id="clock" style="font-size: 40px">0</p>
<script>let times = 0; setInterval(() => { clock.textContent = Number(clock.textContent) + 1; }, 40);</script></body></html>`;

const WIDE_PAGE = `<!doctype html><html><head><title>wide</title></head><body style="margin: 0">
<button aria-label="Anywhere" style="display: block; width: 900px; height: 600px; font-size: 40px"><span id="clock">0</span></button>
<script>let times = 0; const where = []; const button = document.querySelector("button");
for (const type of ["mousedown", "mouseup"]) button.addEventListener(type, ({ clientX, clientY }) => where.push([clientX, clientY].map(Math.round).join()));
button.addEventListener("click", () => { document.title = "pressed " + (times += 1) + " at " + [...new Set(where)].join(" and "); });
setInterval(() => { clock.textContent = Number(clock.textContent) + 1; }, 40);</script></body></html>`;

const browser = new LiveBrowser();

beforeAll(
  () =>
    browser.start((request, response) => {
      response
        .writeHead(200, { "content-type": "text/html; charset=utf-8" })
        .end(String(request.url).includes("wide.invalid") ? WIDE_PAGE : PAGE);
    }),
  CALL_MS,
);

afterAll(() => browser.stop(), CALL_MS);

async function pressed(
  url: string,
  named: RegExp,
  check: (title: string, press: number, answer: string) => void,
) {
  const opened = await browser.act({
    action: "open",
    url,
    place: { locale: "zh-CN", timeZone: "Asia/Tokyo", screen: PHONE },
  });
  const ref = named.exec(String(opened["text"]))?.[1];
  const live = browser.watch({ ...WATCH, maxWidth: 1206, maxHeight: 2160, quality: 70 });
  await live.next(({ type }) => type === "ready");
  let pictures = 0;
  const looking = setInterval(() => {
    for (const { type } of live.messages.splice(0))
      if (type === "frame") {
        pictures += 1;
        live.send({ type: "ack" });
      }
  }, 5);
  try {
    for (let press = 1; press <= PRESSES; press += 1) {
      const answer = await browser.act({ action: "click", ref });
      const whole = `press ${press}: ${JSON.stringify(answer)}`;
      expect(answer["ok"], whole).toBe(true);
      check(String((answer["page"] as { title?: string }).title), press, whole);
    }
  } finally {
    clearInterval(looking);
    await live.close();
  }
  expect(pictures).toBeGreaterThan(PRESSES);
}

describe("[I-261231-yepe] Himawari presses a page while the owner watches it on the phone", () => {
  it.each([
    ["a button", /\[(e\d+) button "Search"/u, "searched"],
    ["a link under the words of its own row", /\[(e\d+) link "Select this flight"/u, "picked"],
  ])(
    "every press on %s lands, once, while pictures of the page are being taken",
    (_, named, said) =>
      pressed("http://watched.invalid/", named, (title, press, answer) =>
        expect(title, answer).toBe(`${said} ${press}`),
      ),
    2 * CALL_MS,
  );

  it(
    "no picture is taken between the press and the letting go, so both are at one and the same place every time",
    () =>
      pressed("http://wide.invalid/", /\[(e\d+) button "Anywhere"/u, (title, press, answer) =>
        expect(title, answer).toMatch(new RegExp(`^pressed ${press} at \\d+,\\d+$`, "u")),
      ),
    2 * CALL_MS,
  );
});
