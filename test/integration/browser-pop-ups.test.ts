import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CALL_MS,
  call,
  chromiumEnv,
  computer,
  home,
  installBrowserToolHarness,
  liveOnThisMachine,
  pending,
  refOf,
  respond,
  Stopped,
  use,
} from "../fixtures/browser-tool-harness.ts";

installBrowserToolHarness();

const SITE = "http://pop-ups.invalid";
const PAGE_WAIT_MS = 8_000;
const ACTION_WAIT_MS = 3_000;
const QUIET_MS = 300;
const STEP_LIMIT_MS = 30_000;
const THINKING_MS = ACTION_WAIT_MS + 1_000;

let pageServer: Server;
let sent: string[] = [];

const PAGES: Readonly<Record<string, string>> = {
  "/booking": `<title>booking</title><p id="out">booked</p>
    <button onclick="document.querySelector('#out').textContent = confirm('Cancel this booking [no refund]?') ? 'cancelled for good' : 'kept'">Cancel booking</button>
    <button onclick="document.querySelector('#out').textContent = 'other pressed'">Other</button>`,
  "/name": `<title>name</title><p id="out">nobody</p>
    <button onclick="document.querySelector('#out').textContent = 'Hello ' + prompt('Your name?', 'someone')">Say hello</button>`,
  "/saved": `<title>saved</title><p id="out">draft</p>
    <button onclick="alert('Your order number is 4417'); document.querySelector('#out').textContent = 'sent'">Send</button>`,
  "/greeting": `<title>greeting</title><p id="out">start</p><script>
    document.querySelector('#out').textContent = confirm('Are you over 18?') ? 'grown up words' : 'go away';
  </script>`,
  "/form": `<title>form</title><form action="/done" method="post" onsubmit="return confirm('Send it?')"><input name="note" aria-label="Note"><button>Send form</button></form>`,
  "/unsaved": `<title>unsaved</title><input aria-label="Draft"><script>
    addEventListener("beforeunload", (event) => { event.preventDefault(); event.returnValue = "x"; });
  </script>`,
  "/stubborn": `<title>stubborn</title><p>pay up</p><script>while (!confirm("Allow notifications?")) {}</script>`,
  "/plain": "<title>plain</title><p>plain words</p>",
  "/later": `<title>later</title><p id="out">waiting</p><button onclick="setTimeout(() => {
    document.querySelector('#out').textContent = confirm('Still there?') ? 'still here' : 'gone';
  }, 100)">Wait</button>`,
};

beforeAll(async () => {
  pageServer = createServer((request, response) => {
    if (!request.headers["proxy-authorization"]) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="egress"' });
      response.end();
      return;
    }
    const { pathname } = new URL(request.url ?? "/", SITE);
    sent.push(`${request.method} ${pathname}`);
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      `<!doctype html>${pathname === "/done" ? "<title>done</title><p>form arrived</p>" : (PAGES[pathname] ?? "<title>other</title>")}`,
    );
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
  readonly ok: boolean;
  readonly page?: { readonly url: string; readonly title: string };
  readonly text?: string;
  readonly popUp?: boolean;
  readonly stepImage?: unknown;
  readonly error?: { readonly code: string; readonly detail?: string };
  readonly ms: number;
}

async function step(request: Record<string, unknown>): Promise<Answer> {
  const started = Date.now();
  const result = await computer.run(
    [],
    new TextEncoder().encode(
      JSON.stringify({
        profile: "owner",
        timeoutMs: STEP_LIMIT_MS,
        navigationTimeoutMs: PAGE_WAIT_MS,
        actionTimeoutMs: ACTION_WAIT_MS,
        settleMs: QUIET_MS,
        slowAfterMs: 8_000,
        reopenAfterMs: 20_000,
        giveUpAfterMs: 30_000,
        maxTextChars: 20_000,
        ...request,
      }),
    ),
    new Date(Date.now() + STEP_LIMIT_MS).toISOString(),
  );
  const answer = new TextDecoder().decode(result.stdout);
  if (!answer) throw new Error(`the step never answered: ${JSON.stringify(request)}`);
  return { ...(JSON.parse(answer) as Omit<Answer, "ms">), ms: Date.now() - started };
}

const open = (page: string) => step({ action: "open", url: `${SITE}${page}` });

async function press(page: string, button: RegExp, extra: Record<string, unknown> = {}) {
  const shown = await open(page);
  return step({ action: "click", ref: refOf(shown.text ?? "", button), ...extra });
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("Himawari answers the boxes a page pops up", () => {
  it(
    "[I-261220-qou7] shows what the page asks and says yes only when Himawari does",
    async () => {
      const asked = await press("/booking", /^button Cancel booking$/u, { stepImageQuality: 40 });
      expect(asked).toMatchObject({ ok: true, popUp: true });
      expect(asked.page).toEqual({ url: `${SITE}/booking`, title: "booking" });
      expect(asked.text).toContain("Cancel this booking [no refund]?");
      expect(asked.text).toContain('[d1 button "OK: Cancel this booking (no refund)?"]');
      expect(asked.text).toContain('[d2 button "Cancel: Cancel this booking (no refund)?"]');
      expect(asked.ms).toBeLessThan(PAGE_WAIT_MS);
      await pause(THINKING_MS);
      const agreed = await step({ action: "click", ref: "d1", stepImageQuality: 40 });
      expect(agreed.text).toContain("cancelled for good");
      expect(agreed.popUp).toBeUndefined();
      expect(agreed.stepImage).toBeDefined();
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] says no, and an answer that was thought over for long still counts once",
    async () => {
      await press("/booking", /^button Cancel booking$/u);
      const kept = await step({ action: "click", ref: "d2" });
      expect(kept.text).toContain("kept");
      const twice = await step({ action: "click", ref: "d2" });
      expect(twice).toMatchObject({ ok: false, error: { code: "BROWSER_REF_UNKNOWN" } });
      const again = refOf(kept.text ?? "", /^button Other$/u);
      expect((await step({ action: "click", ref: again })).text).toContain("other pressed");
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] types the answer a page asks for",
    async () => {
      const asked = await press("/name", /^button Say hello$/u);
      expect(asked.text).toContain('[d3 textbox "Your name?" (value "someone")]');
      const typed = await step({ action: "type", ref: "d3", text: "Ada" });
      expect(typed.text).toContain('(value "Ada")');
      expect((await step({ action: "click", ref: "d1" })).text).toContain("Hello Ada");
      await press("/name", /^button Say hello$/u);
      const sentAtOnce = await step({ action: "type", ref: "d3", text: "Bo", submit: true });
      expect(sentAtOnce.text).toContain("Hello Bo");
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] closes a notice by itself and passes on what it said, once",
    async () => {
      const told = await press("/saved", /^button Send$/u);
      expect(told.popUp).toBeUndefined();
      expect(told.text).toContain("Your order number is 4417");
      expect(told.text).toContain("sent");
      expect((await step({ action: "read" })).text).not.toContain("4417");
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] answers a question asked before the page finished loading or a moment later",
    async () => {
      const asked = await open("/greeting");
      expect(asked).toMatchObject({ ok: true, popUp: true });
      expect(asked.ms).toBeLessThan(PAGE_WAIT_MS);
      await pause(THINKING_MS);
      const shown = await step({ action: "click", ref: "d1" });
      expect(shown.text).toContain("grown up words");
      const later = await press("/later", /^button Wait$/u);
      const question = later.popUp ? later : await step({ action: "read" });
      expect(question.text).toContain("Still there?");
      expect((await step({ action: "click", ref: "d1" })).text).toContain("still here");
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] sends a form after saying yes and reads the page it leads to",
    async () => {
      const asked = await press("/form", /^button Send form$/u);
      expect(asked.popUp).toBe(true);
      sent = [];
      const done = await step({ action: "click", ref: "d1" });
      expect(done.text).toContain("form arrived");
      expect(done.page?.title).toBe("done");
      expect(sent.filter((line) => line === "POST /done")).toHaveLength(1);
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] refuses anything else on the page while it waits, and leaves by saying no",
    async () => {
      const shown = await open("/booking");
      const other = refOf(shown.text ?? "", /^button Other$/u);
      await step({ action: "click", ref: refOf(shown.text ?? "", /^button Cancel booking$/u) });
      for (const request of [
        { action: "click", ref: other },
        { action: "press", key: "Enter" },
        { action: "screenshot" },
      ]) {
        const refused = await step(request);
        expect(refused).toMatchObject({
          ok: false,
          error: { code: "BROWSER_POP_UP_OPEN", detail: "Cancel this booking [no refund]?" },
        });
        expect(refused.ms).toBeLessThan(ACTION_WAIT_MS);
      }
      const read = await step({ action: "read" });
      expect(read).toMatchObject({ ok: true, popUp: true });
      expect(read.text).toContain("[d1 ");
      expect((await open("/plain")).text).toContain("plain words");
      expect((await step({ action: "read" })).text).toContain("plain words");
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] gets away from a page that keeps asking until it hears yes",
    async () => {
      expect((await open("/stubborn")).popUp).toBe(true);
      const away = await open("/plain");
      expect(away.text).toContain("plain words");
      expect(away.popUp).toBeUndefined();
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] leaves a page that asks whether to leave",
    async () => {
      const page = await open("/unsaved");
      await step({
        action: "type",
        ref: refOf(page.text ?? "", /^textbox Draft$/u),
        text: "half a word",
      });
      const left = await open("/plain");
      expect(left.text).toContain("plain words");
      expect(left.popUp).toBeUndefined();
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] lets the user take over a page that was asking, and tells what was not answered",
    async () => {
      await press("/booking", /^button Cancel booking$/u);
      const live = liveOnThisMachine(() => ({
        ...chromiumEnv(),
        PATH: process.env["PATH"] ?? "",
        HOME: home,
      })).live({
        ownerId: "owner",
        profile: "owner",
        maxWidth: 640,
        maxHeight: 640,
        quality: 50,
        controlLimitMs: 60_000,
        controlWarnMs: 0,
        maxFileBytes: 1_000_000,
      } as never);
      const channel = await live;
      const inControl = new Promise<void>((resolve) => {
        channel.onMessage((message) => {
          if (message["type"] === "control" && message["mode"] === "takeover") resolve();
        });
      });
      channel.send({ type: "control", mode: "takeover" });
      await inControl;
      channel.send({ type: "control", mode: "view" });
      await pause(QUIET_MS);
      channel.close();
      const back = await step({ action: "read" });
      expect(back.popUp).toBeUndefined();
      expect(back.text).toContain("Cancel this booking [no refund]?");
      expect(back.text).toContain("kept");
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] asks the user before saying yes in the public browser, not before saying no",
    async () => {
      const page = `${SITE}/booking`;
      const shown = await use(call("open", { action: "open", url: page }));
      const button = refOf((shown.value as { text: string }).text, /^button Cancel booking$/u);
      const first = call("press", { action: "click", ref: button });
      await expect(use(first)).rejects.toBeInstanceOf(Stopped);
      await respond(await pending(), "approved");
      const asked = (await use(first)).value as { text: string; note: string };
      expect(asked.text).toContain("[d1 ");
      expect(asked.note).toContain("d1");
      const yes = call("yes", { action: "click", ref: "d1" });
      await expect(use(yes)).rejects.toBeInstanceOf(Stopped);
      const card = await pending();
      expect(card.display?.bodyPreview).toContain("OK: Cancel this booking (no refund)?");
      await respond(card, "denied");
      const no = await use(call("no", { action: "click", ref: "d2" }));
      expect((no.value as { text: string }).text).toContain("kept");
    },
    CALL_MS,
  );
});
