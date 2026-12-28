import { createServer, type Server, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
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

const SITE = "http://errands.invalid";
const PAGE_WAIT_MS = 2_000;
const SLOW_PAGE_MS = 1_000;
const STEP_LIMIT_MS = 15_000;

let pageServer: Server;
let orders = 0;

const PAGES: Readonly<Record<string, string>> = {
  "/shop": `<title>shop</title><form method="post" action="/order"><button>Buy now</button></form>
    <form method="post" action="/order-slow"><button>Buy slowly</button></form>
    <a href="/never">Dead link</a>
    <a href="/slow" target="_blank">New tab</a>
    <a href="/never" target="_blank">Dead tab</a>
    <button onclick="document.title = 'pressed'">Just press</button>
    <form method="post" action="/order"><input aria-label="Note"></form>
    <form method="post" action="/sign-in"><input aria-label="Account"></form>`,
  "/framed": `<title>framed</title><p>outer words</p><iframe src="/never"></iframe>`,
  "/dead-script": `<title>dead script</title><p>what the page says</p><button>Order</button><script src="/never"></script>`,
  "/slow": "<title>slow</title><p>slow words</p>",
  "/fine": "<title>fine</title><p>fine words</p>",
};

function html(response: ServerResponse, body: string) {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(`<!doctype html>${body}`);
}

let refusals = 0;

beforeAll(async () => {
  pageServer = createServer((request, response) => {
    if (!request.headers["proxy-authorization"]) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="egress"' });
      response.end();
      return;
    }
    const { pathname } = new URL(request.url ?? "/", SITE);
    if (pathname === "/shut") refusals += 1;
    if (request.method === "POST") orders += 1;
    if (pathname === "/sign-in")
      return void setTimeout(() => {
        response.writeHead(303, { location: "/slow" });
        response.end();
      }, SLOW_PAGE_MS / 2);
    if (pathname === "/shut") {
      response.writeHead(403, { "content-type": "text/html" });
      response.end("<!doctype html><title>shut</title><p>Access Denied</p>");
      return;
    }
    if (pathname === "/never" || pathname === "/order") return;
    if (pathname === "/order-slow")
      return void setTimeout(
        () => html(response, "<title>ordered</title><p>order placed</p>"),
        SLOW_PAGE_MS,
      );
    if (pathname === "/slow")
      return void setTimeout(() => html(response, PAGES["/slow"] ?? ""), SLOW_PAGE_MS);
    html(response, PAGES[pathname] ?? "<title>other</title>");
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
  readonly unfinished?: string;
  readonly error?: { readonly code: string };
}

async function step(request: Record<string, unknown>): Promise<Answer> {
  const result = await computer.run(
    [],
    new TextEncoder().encode(
      JSON.stringify({
        timeoutMs: STEP_LIMIT_MS,
        navigationTimeoutMs: PAGE_WAIT_MS,
        actionTimeoutMs: 1_000,
        settleMs: 100,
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
  return JSON.parse(answer) as Answer;
}

async function press(pattern: RegExp): Promise<Answer> {
  const shop = await step({ action: "open", url: `${SITE}/shop` });
  return step({ action: "click", ref: refOf(shop.text ?? "", pattern) });
}

describe("a page that answers late or never", () => {
  it(
    "[I-261220-qou7] reports a submit that got through as done, and says the next page never came",
    async () => {
      orders = 0;
      const pressed = await press(/Buy now/);
      expect(orders).toBe(1);
      expect(pressed).toMatchObject({ ok: true, page: { url: `${SITE}/shop` } });
      expect(pressed.unfinished).toMatch(/errands\.invalid no response/);
      expect(pressed.text).toMatch(/Buy now/);
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] waits longer than one press for the page a submit leads to",
    async () => {
      orders = 0;
      const pressed = await press(/Buy slowly/);
      expect(orders).toBe(1);
      expect(pressed).toMatchObject({ ok: true, page: { title: "ordered" } });
      expect(pressed.text).toMatch(/order placed/);
      expect(pressed.unfinished).toBeUndefined();
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] reports typing with Enter as done when the next page never comes",
    async () => {
      const shop = await step({ action: "open", url: `${SITE}/shop` });
      orders = 0;
      const typed = await step({
        action: "type",
        ref: refOf(shop.text ?? "", /Note/),
        text: "hello",
        submit: true,
      });
      expect(orders).toBe(1);
      expect(typed).toMatchObject({ ok: true });
      expect(typed.unfinished).toMatch(/errands\.invalid no response/);
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] follows a sign-in that redirects before it shows the next page",
    async () => {
      const shop = await step({ action: "open", url: `${SITE}/shop` });
      const typed = await step({
        action: "type",
        ref: refOf(shop.text ?? "", /Account/),
        text: "me",
      });
      expect(typed).toMatchObject({ ok: true });
      expect(await step({ action: "press", key: "Enter" })).toMatchObject({
        ok: true,
        page: { url: `${SITE}/slow`, title: "slow" },
      });
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] keeps working after a page that never opened",
    async () => {
      await step({ action: "open", url: `${SITE}/fine` });
      expect(await step({ action: "open", url: `${SITE}/never` })).toMatchObject({
        ok: false,
        error: { code: "BROWSER_NAVIGATION_FAILED" },
      });
      const read = await step({ action: "read" });
      expect(read).toMatchObject({ ok: true, page: { title: "fine" } });
      expect(read.text).toMatch(/fine words/);
      expect(await step({ action: "screenshot" })).toMatchObject({ ok: true });
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] shows what a page already says when one of its scripts never answers",
    async () => {
      const opened = await step({ action: "open", url: `${SITE}/dead-script` });
      expect(opened).toMatchObject({ ok: true, page: { title: "dead script" } });
      expect(opened.text).toMatch(/what the page says/);
      expect(opened.text).toMatch(/button "Order"/);
      expect(opened.text).toMatch(
        /has not finished loading \(waiting for errands\.invalid script\)/,
      );
      expect(opened.unfinished).toBeUndefined();
      const fine = await step({ action: "open", url: `${SITE}/fine` });
      expect(fine).toMatchObject({ ok: true, page: { title: "fine" } });
      expect(fine.text).not.toMatch(/has not finished loading/);
    },
    CALL_MS,
  );

  it(
    "[I-261222-2kpb] tells the model the phone still shows the browser when a page never opened",
    async () => {
      const failure = await use(
        call("call:never-opened", { action: "open", url: `${SITE}/never` }),
        browserTools({ navigationTimeoutMs: PAGE_WAIT_MS }),
      ).catch((error: unknown) => error);
      expect(failure).toMatchObject({
        code: "BROWSER_NAVIGATION_FAILED",
        note: expect.stringContaining("用户在手机上的 Himawari 里能看到它的实时画面"),
      });
      expect((failure as { note: string }).note).toMatch(
        /browser: \{"phase":"unanswered","site":"errands\.invalid".*"ownerSees":"此刻没有设备在显示它/u,
      );
    },
    CALL_MS,
  );

  it(
    "[ADR-0392] tells the model a site refused the cloud browser instead of leaving it to guess",
    async () => {
      const { value } = await use(
        call("call:shut", { action: "open", url: "http://shut.invalid/shut" }),
        browserTools(),
      );
      expect(value).toMatchObject({
        page: { title: "shut" },
        browser: { phase: "refused", status: 403, site: "shut.invalid" },
        note: expect.stringMatching(/网站拒绝了云端浏览器[\s\S]*用手机打开/u),
      });
      const again = await use(
        call("call:shut-again", { action: "open", url: "http://shut.invalid/shut" }),
        browserTools(),
      ).catch((error: unknown) => error);
      expect(again).toMatchObject({
        code: "BROWSER_SITE_REFUSED_LATELY",
        note: expect.stringMatching(/最近拒绝过云端浏览器[\s\S]*用手机打开/u),
      });
      expect(refusals).toBe(1);
      const insisted = await use(
        call("call:shut-insisted", { action: "open", url: "http://shut.invalid/shut" }),
        browserTools(),
      );
      expect(insisted.value).toMatchObject({ browser: { phase: "refused", status: 403 } });
      expect(refusals).toBe(2);
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] reads a page although a frame inside it never answers",
    async () => {
      const opened = await step({ action: "open", url: `${SITE}/framed` });
      expect(opened).toMatchObject({ ok: true, page: { title: "framed" } });
      expect(opened.text).toMatch(/outer words/);
      expect(opened.unfinished).toBeUndefined();
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] shows the new tab a link opens although the site takes a moment",
    async () => {
      const pressed = await press(/New tab/);
      expect(pressed).toMatchObject({ ok: true, page: { url: `${SITE}/slow`, title: "slow" } });
      expect(pressed.text).toMatch(/slow words/);
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] says so when the new tab never answers",
    async () => {
      const pressed = await press(/Dead tab/);
      expect(pressed).toMatchObject({ ok: true, page: { url: `${SITE}/shop` } });
      expect(pressed.unfinished).toMatch(/errands\.invalid no response/);
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] does not wait for a page after a press that opens none",
    async () => {
      const shop = await step({ action: "open", url: `${SITE}/shop` });
      const pressed = await step({
        action: "click",
        ref: refOf(shop.text ?? "", /Just press/),
        navigationTimeoutMs: STEP_LIMIT_MS,
      });
      expect(pressed).toMatchObject({ ok: true, page: { title: "pressed" } });
      expect(pressed.unfinished).toBeUndefined();
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] tells Himawari not to repeat a press whose next page never came",
    async () => {
      const tools = browserTools({ navigationTimeoutMs: PAGE_WAIT_MS });
      const opened = await use(
        call("call:unanswered-open", { action: "open", url: `${SITE}/shop` }),
      );
      const text = String((opened.value as { text?: unknown }).text);
      const click = call("call:unanswered-press", {
        action: "click",
        ref: refOf(text, /Buy now/),
      });
      orders = 0;
      const pressed = await use(click, tools).catch(async (error: unknown) => {
        if (!(error instanceof Stopped)) throw error;
        await respond(await pending(), "approved");
        return use(click, tools);
      });
      expect(orders).toBe(1);
      expect(pressed.value).toMatchObject({
        unfinished: expect.stringMatching(/errands\.invalid no response/),
        note: expect.stringMatching(/不要重做/),
      });
    },
    CALL_MS,
  );

  it(
    "[ADR-0392] notes for the operator that a page never opened, without naming the site",
    async () => {
      const troubles: unknown[] = [];
      const limits = { slowAfterMs: 500, reopenAfterMs: 700, giveUpAfterMs: 1_400 };
      const tools = browserTools({ ...limits, onTrouble: (trouble) => troubles.push(trouble) });
      await use(call("open-dead", { action: "open", url: `${SITE}/never` }), tools).catch(
        (error: Error) => error,
      );
      await use(call("open-fine", { action: "open", url: `${SITE}/fine` }), tools);
      expect(troubles).toEqual([
        { event: "browser.trouble", kind: "unanswered", ms: expect.any(Number) },
      ]);
    },
    CALL_MS,
  );
});
