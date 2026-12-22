import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  approveThenUse,
  browserTools,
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

const SITE = "http://long-page.invalid";
const PART_CHARACTERS = 600;
const ROWS = Array.from({ length: 60 }, (_, index) => `row ${index + 1} of the price list`);

let pageServer: Server;

const PAGE = `<!doctype html><title>prices</title>
  <button onclick="this.textContent = 'first pressed'">First button</button>
  ${ROWS.map((row) => `<p>${row}</p>`).join("")}
  <button onclick="document.querySelector('#out').textContent = 'order placed'">Last button</button>
  <p id="out">nothing ordered</p>`;

beforeAll(async () => {
  pageServer = createServer((request, response) => {
    if (!request.headers["proxy-authorization"]) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="egress"' });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(PAGE);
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

interface Shown {
  readonly text: string;
  readonly truncated: boolean;
  readonly nextOffset?: number;
}

describe("Himawari reads a long page to its end", () => {
  it(
    "[I-261220-qou7] goes on where the last part stopped, without losing or repeating a line, and can press what it found there",
    async () => {
      const small = browserTools({ maxTextChars: PART_CHARACTERS });
      const url = `${SITE}/prices`;
      const parts: Shown[] = [];
      let shown = (await use(call("open", { action: "open", url }), small)).value as Shown;
      parts.push(shown);
      while (shown.nextOffset !== undefined && parts.length < 20) {
        const offset = shown.nextOffset;
        shown = (await use(call(`read-${offset}`, { action: "read", offset }), small))
          .value as Shown;
        parts.push(shown);
      }
      expect(parts.length).toBeGreaterThan(2);
      expect(parts.slice(0, -1).every((part) => part.truncated)).toBe(true);
      expect(parts.at(-1)).toMatchObject({ truncated: false });
      expect(parts.every((part) => part.text.length <= PART_CHARACTERS)).toBe(true);
      const lines = parts.flatMap((part) => part.text.split("\n")).filter(Boolean);
      expect(lines.filter((line) => line.startsWith("row "))).toEqual(ROWS);

      const last = refOf(parts.at(-1)?.text ?? "", /^button Last button$/u);
      const press = call("press-last", { action: "click", ref: last });
      await expect(use(press, small)).rejects.toBeInstanceOf(Stopped);
      const card = await pending();
      expect(card.display?.bodyPreview).toContain("Last button");
      await respond(card, "approved");
      await use(press, small);

      const first = refOf(parts[0]?.text ?? "", /^button First button$/u);
      await approveThenUse(call("press-first", { action: "click", ref: first }));
      const all = (await use(call("read-all", { action: "read" }))).value as Shown;
      expect(all.text).toContain("order placed");
      expect(all.text).toContain("first pressed");
    },
    CALL_MS,
  );

  it(
    "[reverse] refuses a place to read from that is not a place, or on anything but read",
    async () => {
      for (const args of [
        { action: "read", offset: -1 },
        { action: "read", offset: 1.5 },
        { action: "open", url: `${SITE}/prices`, offset: 10 },
      ])
        await expect(use(call("bad", args))).rejects.toMatchObject({
          code: "BROWSER_INPUT_INVALID",
        });
      const past = (await use(call("past", { action: "read", offset: 1_000_000 }))).value;
      expect(past).toMatchObject({ text: "", truncated: false });
    },
    CALL_MS,
  );
});
