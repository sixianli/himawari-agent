import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CALL_MS,
  call,
  computer,
  installBrowserToolHarness,
  pending,
  refOf,
  respond,
  Stopped,
  use,
} from "../fixtures/browser-tool-harness.ts";

installBrowserToolHarness();

const SITE = "http://forms.invalid";

const BOOKING = `<!doctype html><title>booking</title>
  <div id="notices"></div>
  <label>Family name <input id="family"></label>
  <label>Given name <input id="given"></label>
  <label>Phone <input id="phone" type="tel"></label>
  <label>Day <input id="day" type="date"></label>
  <label>Prefecture <select id="prefecture"><option>Choose</option><option>Osaka</option><option>Kyoto</option></select></label>
  <label>City <select id="city"><option>Choose</option></select></label>
  <label>Requests <textarea id="wishes"></textarea></label>
  <label><input type="checkbox" id="news" checked> Send me news</label>
  <label><input type="radio" name="seat" id="counter"> Counter</label>
  <label><input type="radio" name="seat" id="table"> Table</label>
  <label>Coupon <input id="coupon" disabled></label>
  <button onclick="out.textContent = [family.value, given.value, phone.value, day.value, prefecture.value, city.value, wishes.value, news.checked, counter.checked, table.checked].join(' / ')">Check</button>
  <button onclick="notices.innerHTML = '<button>Open now</button>'">Any news</button>
  <p id="out"></p>
  <script>
    prefecture.onchange = () => setTimeout(() => {
      city.innerHTML = "<option>Choose</option>" + (prefecture.value === "Kyoto" ? "<option>Uji</option>" : "<option>Sakai</option>");
    }, 100);
  </script>`;

let pageServer: Server;
let steps = 0;

beforeAll(async () => {
  pageServer = createServer((request, response) => {
    if (!request.headers["proxy-authorization"]) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="egress"' });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(BOOKING);
  });
  await new Promise<void>((resolve) => pageServer.listen(0, "127.0.0.1", resolve));
  const address = pageServer.address();
  computer.pageProxy = `http://job:secret@127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}, CALL_MS);

afterAll(async () => {
  computer.pageProxy = null;
  pageServer.closeAllConnections();
  await new Promise<void>((resolve) => pageServer.close(() => resolve()));
}, CALL_MS);

interface Answer {
  readonly text: string;
  readonly unfilled?: readonly { readonly ref: string; readonly problem: string }[];
}

async function act(args: Record<string, unknown>): Promise<Answer> {
  steps += 1;
  const step = call(`forms-${steps}`, args);
  const result = await use(step).catch(async (error: unknown) => {
    if (!(error instanceof Stopped)) throw error;
    await respond(await pending(), "approved");
    return use(step);
  });
  return result.value as Answer;
}

describe("filling a whole form in one step", () => {
  it(
    "fills text, date, drop-downs, ticks and choices together, also a list that loads after another choice",
    async () => {
      const { text } = await act({ action: "open", url: `${SITE}/booking` });
      const ref = (name: string) => refOf(text, new RegExp(`^\\w+ ${name}$`, "u"));
      const sentBefore = computer.calls.length;
      const filled = await act({
        action: "fill",
        entries: [
          { ref: ref("Family name"), text: "山田" },
          { ref: ref("Given name"), text: "太郎" },
          { ref: ref("Phone"), text: "090-0000-0000" },
          { ref: ref("Day"), text: "2026-12-29" },
          { ref: ref("Prefecture"), text: "Kyoto" },
          { ref: ref("City"), text: "Uji" },
          { ref: ref("Requests"), text: "窓側\n静かな席" },
          { ref: ref("Send me news"), checked: false },
          { ref: ref("Table"), checked: true },
        ],
      });
      expect(computer.calls.length - sentBefore).toBe(1);
      expect(filled.unfilled).toBeUndefined();
      const checked = await act({ action: "click", ref: ref("Check") });
      expect(checked.text).toContain(
        "山田 / 太郎 / 090-0000-0000 / 2026-12-29 / Kyoto / Uji / 窓側 静かな席 / false / false / true",
      );
    },
    CALL_MS,
  );

  it(
    "keeps what could be filled and says which fields could not and why",
    async () => {
      const { text } = await act({ action: "open", url: `${SITE}/booking` });
      const ref = (name: string) => refOf(text, new RegExp(`^\\w+ ${name}$`, "u"));
      const filled = await act({
        action: "fill",
        entries: [
          { ref: ref("Family name"), text: "山田" },
          { ref: ref("Coupon"), text: "FREE" },
          { ref: ref("Prefecture"), text: "Tokyo" },
          { ref: ref("Given name"), text: "太郎" },
        ],
      });
      expect(filled.unfilled).toEqual([
        { ref: ref("Coupon"), problem: expect.stringContaining("disabled") },
        { ref: ref("Prefecture"), problem: expect.stringContaining('"Osaka", "Kyoto"') },
      ]);
      expect(filled.text).toContain('textbox "Family name" (value "山田")');
      expect(filled.text).toContain('textbox "Given name" (value "太郎")');
    },
    CALL_MS,
  );
});

describe("numbers on the page", () => {
  it(
    "stay with the same field when something new appears above it",
    async () => {
      const { text } = await act({ action: "open", url: `${SITE}/booking` });
      const phone = refOf(text, /^textbox Phone$/u);
      const later = await act({ action: "click", ref: refOf(text, /^button Any news$/u) });
      expect(later.text.indexOf('button "Open now"')).toBeLessThan(later.text.indexOf("Phone"));
      expect(refOf(later.text, /^textbox Phone$/u)).toBe(phone);
    },
    CALL_MS,
  );
});
