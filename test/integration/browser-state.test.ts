import type { RequestListener, ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CALL_MS } from "../fixtures/browser-tool-harness.ts";
import { descendantsOf, LiveBrowser, type LiveMessage, WATCH } from "../fixtures/live-browser.ts";

const SITE = "http://www.states.invalid";
const NAME = "states.invalid";
const REOPEN_MS = 1_500;
const WAITS = { slowAfterMs: 500, reopenAfterMs: REOPEN_MS, giveUpAfterMs: REOPEN_MS * 2 };

const browser = new LiveBrowser();
const asked = new Map<string, number>();
let finishLate: () => void = () => undefined;

function html(response: ServerResponse, body: string, status = 200, headers = {}) {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
  response.end(`<!doctype html>${body}`);
}

const site: RequestListener = (request, response) => {
  const { pathname } = new URL(request.url ?? "/", SITE);
  const times = (asked.get(pathname) ?? 0) + 1;
  asked.set(pathname, times);
  if (pathname === "/never" || pathname === "/order") return;
  if (pathname === "/second-time" && times === 1) return;
  if (pathname === "/white") {
    response.writeHead(200, { "content-type": "text/html" });
    response.write(`<!doctype html><title>white</title>${" ".repeat(4096)}`);
    return;
  }
  if (pathname === "/late") {
    response.writeHead(200, { "content-type": "text/html" });
    response.write(`<!doctype html><title>late</title>${" ".repeat(4096)}`);
    finishLate = () =>
      response.end("<button onclick=\"this.textContent='hit'\">late page</button>");
    return;
  }
  if (pathname === "/moving")
    return html(
      response,
      "<title>moving</title><style>@keyframes glow{to{background:red}}body{animation:glow 1s infinite alternate}</style>",
    );
  if (pathname === "/leads-on")
    return html(
      response,
      `<title>leads on</title><style>*{margin:0}a{position:fixed;inset:0}</style><a href="/late">go on</a>`,
    );
  if (pathname === "/hangs-up") return void request.socket.destroy();
  if (pathname === "/shut-without-a-word") return void response.writeHead(403).end();
  if (pathname === "/shut") return html(response, "<title>no</title>Access Denied", 403);
  if (pathname === "/check")
    return html(response, "<title>wait</title>Verify", 403, { "cf-mitigated": "challenge" });
  html(
    response,
    `<title>${pathname}</title><style>a, button { position: fixed; left: 0; width: 100%; height: 200px }</style>
      <a href="/never" style="top: 0">to a dead page</a>
      <form method="post" action="/order"><button style="top: 250px">order</button></form>`,
  );
};

const open = (path: string) => browser.act({ action: "open", url: `${SITE}${path}`, ...WAITS });
const stateOf = (answer: Record<string, unknown>) => answer["state"] as Record<string, unknown>;
const inPhase = (phase: string) => (message: LiveMessage) => message.state?.phase === phase;

async function watching<T>(use: (live: ReturnType<LiveBrowser["watch"]>) => Promise<T>) {
  const live = browser.watch({ ...WATCH });
  try {
    return await use(live);
  } finally {
    await live.close();
  }
}

beforeAll(() => browser.start(site), CALL_MS);
afterAll(() => browser.stop(), CALL_MS);

describe("[I-270101-izvc] the processes of the browser under test", () => {
  it("finds a page's process that was numbered before its parent, once the numbers start over", () => {
    const processes = [
      { pid: "12", parent: "32001" },
      { pid: "31990", parent: "1" },
      { pid: "32000", parent: "31990" },
      { pid: "32001", parent: "32000" },
      { pid: "32002", parent: "1" },
    ];
    expect(descendantsOf(processes, "31990")).toEqual(["32000", "32001", "12"]);
  });
});

describe("[ADR-0392] one state of the browser for the phone, the model and the log", () => {
  it(
    "says which site is opening, then that it can be seen, and sends no blank picture before that",
    async () => {
      await open("/first");
      await watching(async (live) => {
        await live.next(inPhase("shown"));
        await live.frame();
        const opening = open("/never");
        const state = (await live.next(inPhase("opening"))).state;
        expect(state).toMatchObject({ site: NAME, attempt: 1, slowMs: 500, driver: "himawari" });
        live.forget();
        await live.next((message) => message.state?.attempt === 2);
        const over = (await live.next(inPhase("unanswered"))).state;
        expect(over).toMatchObject({ site: NAME, attempt: 2 });
        expect(live.messages.filter(inPhase("shown"))).toEqual([]);
        const answer = await opening;
        expect(answer).toMatchObject({ ok: false, error: { code: "BROWSER_NAVIGATION_FAILED" } });
        expect(stateOf(answer)).toMatchObject({ phase: "unanswered", site: NAME, onPhone: false });
        expect(live.messages.filter((message) => message.type === "frame")).toEqual([]);
        const shown = await open("/second");
        await live.next(inPhase("shown"));
        expect((await live.frame()).width).toBeGreaterThan(0);
        expect(stateOf(shown)).toMatchObject({ phase: "shown", site: NAME });
      });
      expect(asked.get("/never")).toBe(2);
    },
    CALL_MS,
  );

  it(
    "opens a page in a new tab when the first try stays silent",
    async () => {
      const answer = await open("/second-time");
      expect(answer).toMatchObject({ ok: true, page: { title: "/second-time" } });
      expect(asked.get("/second-time")).toBe(2);
    },
    CALL_MS,
  );

  it(
    "does not call a page open while it is still white",
    async () => {
      const answer = await open("/white");
      expect(answer).toMatchObject({ ok: false });
      expect(stateOf(answer)).toMatchObject({ phase: "unanswered" });
    },
    CALL_MS,
  );

  it(
    "tells apart a site that refuses, one that wants the owner and one that hangs up",
    async () => {
      expect(stateOf(await open("/shut"))).toMatchObject({ phase: "refused", status: 403 });
      const wordless = await open("/shut-without-a-word");
      expect(wordless).toMatchObject({ ok: false });
      expect(stateOf(wordless)).toMatchObject({ phase: "refused", status: 403 });
      expect(stateOf(await open("/check"))).toMatchObject({ phase: "needs_you" });
      expect(stateOf(await open("/hangs-up"))).toMatchObject({ phase: "failed" });
      expect(stateOf(await open("/fine"))).toMatchObject({ phase: "shown" });
    },
    CALL_MS,
  );

  it(
    "knows a refusal on the very first page of a new conversation",
    async () => {
      for (const session of ["1", "2", "3"].map((digit) => digit.repeat(32))) {
        const url = `${SITE}/shut`;
        const answer = await browser.act({ action: "open", url, session, ...WAITS });
        expect(stateOf(answer)).toMatchObject({ phase: "refused", status: 403 });
      }
    },
    CALL_MS,
  );

  it(
    "says the phone shows the page once the phone received it",
    async () => {
      await open("/seen");
      await watching(async (live) => {
        await live.frame();
        await expect
          .poll(async () => stateOf(await browser.act({ action: "status" }))["onPhone"])
          .toBe(true);
      });
      await expect
        .poll(async () => stateOf(await browser.act({ action: "status" }))["onPhone"])
        .toBe(false);
    },
    CALL_MS,
  );

  it(
    "says a page the owner pressed for is loading, and never sends what they pressed twice",
    async () => {
      await open("/press");
      await watching(async (live) => {
        await live.frame();
        live.send({ type: "control", mode: "takeover" });
        await live.next((message) => message.state?.driver === "owner");
        live.send({ type: "tap", x: 0.5, y: 0.5 });
        const waiting = await live.next((message) => message.state?.loading !== undefined);
        expect(waiting.state).toMatchObject({ phase: "shown", loading: { site: NAME } });
        await new Promise((resolve) => setTimeout(resolve, REOPEN_MS * 2));
        expect(asked.get("/order")).toBe(1);
      });
    },
    CALL_MS,
  );

  it(
    "leaves the page the owner pressed on in view until the next one has something to show, and lets no press through meanwhile",
    async () => {
      await open("/leads-on");
      await watching(async (live) => {
        await live.next(inPhase("shown"));
        await live.frame();
        live.send({ type: "control", mode: "takeover" });
        await live.next((message) => message.type === "control");
        await live.picturesUntilStill(400);
        live.forget();
        live.send({ type: "tap", x: 0.5, y: 0.5 });
        await expect.poll(() => asked.get("/late")).toBe(1);
        await new Promise((resolve) => setTimeout(resolve, REOPEN_MS));
        live.send({ type: "tap", x: 0.05, y: 0.02 });
        await new Promise((resolve) => setTimeout(resolve, 300));
        const said = live.messages.filter(({ type }) => type === "state");
        expect(said.length).toBeGreaterThan(0);
        expect(said.map(({ state }) => state)).toEqual(
          said.map(() => expect.objectContaining({ phase: "shown", loading: expect.anything() })),
        );
        live.forget();
        finishLate();
        const { state } = await live.next(
          (message) => message.type === "state" && message.state?.loading === undefined,
        );
        expect(state).toMatchObject({ phase: "shown" });
        await live.frameOf(`${SITE}/late`);
      });
      const read = JSON.stringify(await browser.act({ action: "read" }));
      expect(read).toContain("late page");
      expect(read).not.toContain("hit");
    },
    CALL_MS,
  );

  it(
    "[I-270101-izvc] keeps showing a page that never stops moving after the watcher skipped the pictures so far",
    async () => {
      await open("/moving");
      await watching(async (live) => {
        await live.next(inPhase("shown"));
        await live.frame();
        await expect
          .poll(() => live.messages.filter(({ type }) => type === "frame").length)
          .toBeGreaterThan(1);
        live.forget();
        await live.frameOf(`${SITE}/moving`);
      });
    },
    CALL_MS,
  );

  it(
    "opens the page again when the owner asks for it on the phone",
    async () => {
      asked.delete("/never");
      await open("/never");
      await watching(async (live) => {
        expect((await live.next(inPhase("unanswered"))).state).toMatchObject({ site: NAME });
        live.send({ type: "again" });
        await live.next(inPhase("opening"));
        live.send({ type: "again" });
        expect(await live.next((message) => message.type === "refused")).toMatchObject({
          reason: "BROWSER_BUSY",
        });
        await live.next(inPhase("unanswered"));
      });
      expect(asked.get("/never")).toBe(4);
      expect(await open("/after")).toMatchObject({ ok: true });
    },
    CALL_MS,
  );

  it(
    "goes to another site through another way out without starting over, and shows the phone the new page even when it looks the same",
    async () => {
      await open("/one-door");
      await watching(async (live) => {
        await live.frame();
        const url = `${SITE}/other-door`;
        const opened = await browser.act({ action: "open", url, ...WAITS }, "another-door");
        expect(opened).toMatchObject({ ok: true, page: { title: "/other-door" } });
        await live.next(inPhase("opening"));
        await live.next(inPhase("shown"));
        await live.next((message) => message.type === "frame" && message.url === url);
        expect(live.messages.filter((message) => message.type === "end")).toEqual([]);
        expect(await browser.log()).not.toContain('"event":"browser.lost"');
      });
    },
    CALL_MS,
  );

  it(
    "says it waits for the owner from asking until they are done",
    async () => {
      await open("/ask");
      await browser.act({ action: "ask_owner", waiting: true });
      expect(stateOf(await browser.act({ action: "status" }))).toMatchObject({
        phase: "needs_you",
      });
      expect(stateOf(await browser.act({ action: "hand_back" }))).toMatchObject({ phase: "shown" });
    },
    CALL_MS,
  );

  it(
    "says the browser stopped by itself, and puts the page back by itself, once a minute at most",
    async () => {
      for (const [lost, part, byItself] of [
        ["page.lost", "renderer", true],
        ["browser.lost", "browser", false],
      ] as const) {
        await open("/first");
        await watching(async (live) => {
          await live.next(inPhase("shown"));
          await live.frame();
          live.forget();
          browser.kill(part);
          const over = (await live.next(inPhase("failed"))).state;
          expect(over).toMatchObject({ site: NAME, why: "stopped" });
          if (!byItself) {
            await new Promise((resolve) => setTimeout(resolve, 1_000));
            expect(live.messages.filter(inPhase("shown"))).toEqual([]);
            live.send({ type: "again" });
          }
          await live.next(inPhase("shown"));
          await live.frame();
        });
        expect(await browser.log()).toContain(`"event":"${lost}"`);
        expect(await open("/second")).toMatchObject({ ok: true, page: { title: "/second" } });
      }
    },
    CALL_MS,
  );
});
