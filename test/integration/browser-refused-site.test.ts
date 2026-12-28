import type { RequestListener, ServerResponse } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CALL_MS } from "../fixtures/browser-tool-harness.ts";
import { LiveBrowser, type LiveMessage, WATCH } from "../fixtures/live-browser.ts";

const KEEP_MS = 3_600_000;
const browser = new LiveBrowser();
const asked = new Map<string, number>();

function html(response: ServerResponse, body: string, status = 200) {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8" });
  response.end(`<!doctype html><title>page</title>${body}`);
}

const site: RequestListener = (request, response) => {
  const { hostname, pathname } = new URL(request.url ?? "/", `http://${request.headers.host}`);
  const place = `${hostname}${pathname}`;
  const times = (asked.get(place) ?? 0) + 1;
  asked.set(place, times);
  if (pathname === "/go-away") {
    response.writeHead(302, { location: "/blocked?by=wall" });
    response.end();
    return;
  }
  if (pathname === "/bare") {
    response.writeHead(403);
    response.end();
    return;
  }
  if (pathname === "/slow-down") return html(response, "too many", 429);
  if (pathname === "/open-later" && times > 1) return html(response, "welcome");
  if (["/no", "/blocked", "/open-later"].includes(pathname)) return html(response, "no entry", 403);
  html(response, "fine");
};

const at = (host: string, path: string) => `http://www.${host}.invalid${path}`;
const open = (url: string, more: Record<string, unknown> = { refusalKeepMs: KEEP_MS }) =>
  browser.act({ action: "open", url, ...more });
const stateOf = (answer: Record<string, unknown>) => answer["state"] as Record<string, unknown>;
const visits = (host: string, path: string) => asked.get(`www.${host}.invalid${path}`) ?? 0;
const inPhase = (phase: string) => (message: LiveMessage) => message.state?.phase === phase;

async function watching(use: (live: ReturnType<LiveBrowser["watch"]>) => Promise<void>) {
  const live = browser.watch({ ...WATCH });
  try {
    await use(live);
  } finally {
    await live.close();
  }
}

beforeAll(() => browser.start(site), CALL_MS);
afterAll(() => browser.stop(), CALL_MS);
beforeEach(() => asked.clear());

describe("[ADR-0392] a site that refused the cloud browser", () => {
  it(
    "is not tried again at once, and is really tried when it is asked for once more",
    async () => {
      expect(stateOf(await open(at("walled", "/no")))).toMatchObject({ phase: "refused" });
      const spared = await open(at("walled", "/other"));
      expect(spared).toMatchObject({
        ok: false,
        error: { code: "BROWSER_SITE_REFUSED_LATELY", detail: "walled.invalid" },
      });
      expect(stateOf(spared)).toMatchObject({
        phase: "refused",
        why: "lately",
        site: "walled.invalid",
      });
      expect(visits("walled", "/other")).toBe(0);
      expect(await open(at("walled", "/other"))).toMatchObject({ ok: true });
      expect(visits("walled", "/other")).toBe(1);
      expect(await open(at("walled", "/third"))).toMatchObject({ ok: true });
    },
    CALL_MS,
  );

  it(
    "counts as well when it refuses without sending a page",
    async () => {
      expect(stateOf(await open(at("bare", "/bare")))).toMatchObject({ phase: "refused" });
      expect(await open(at("bare", "/fine"))).toMatchObject({
        ok: false,
        error: { code: "BROWSER_SITE_REFUSED_LATELY" },
      });
      expect(visits("bare", "/fine")).toBe(0);
    },
    CALL_MS,
  );

  it(
    "is tried again once the refusal is too old",
    async () => {
      await open(at("aged", "/no"));
      expect(await open(at("aged", "/fine"), { refusalKeepMs: 1 })).toMatchObject({ ok: true });
    },
    CALL_MS,
  );

  it(
    "does not count when only one page refuses, when it asks to slow down, or when nobody keeps count",
    async () => {
      await open(at("mostly", "/fine"));
      await open(at("mostly", "/no"));
      expect(await open(at("mostly", "/fine"))).toMatchObject({ ok: true });
      await open(at("hurried", "/slow-down"));
      expect(await open(at("hurried", "/fine"))).toMatchObject({ ok: true });
      await open(at("uncounted", "/no"), {});
      expect(await open(at("uncounted", "/fine"))).toMatchObject({ ok: true });
    },
    CALL_MS,
  );

  it(
    "tells the phone the address to open itself, and never tells the model or the log",
    async () => {
      const wanted = at("sent-off", "/go-away?q=1");
      await open(at("elsewhere", "/fine"));
      await watching(async (live) => {
        const refused = await open(wanted);
        expect((await live.next(inPhase("refused"))).state?.url).toBe(wanted);
        expect(stateOf(refused)).not.toHaveProperty("url");
        const next = at("sent-off", "/next?q=2");
        expect(stateOf(await open(next))).toMatchObject({ onPhone: false });
        const spared = await live.next((message) => message.state?.why === "lately");
        expect(spared.state).toMatchObject({ url: next });
      });
    },
    CALL_MS,
  );

  it(
    "is really tried when the owner presses try again on the phone",
    async () => {
      await open(at("second-chance", "/open-later"));
      await watching(async (live) => {
        await open(at("second-chance", "/open-later"));
        await live.next((message) => message.state?.why === "lately");
        live.send({ type: "again" });
        await live.next(inPhase("shown"));
        await live.frame();
      });
      expect(visits("second-chance", "/open-later")).toBe(2);
    },
    CALL_MS,
  );
});
