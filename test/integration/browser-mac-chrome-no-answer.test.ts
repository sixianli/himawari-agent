import { createServer, type Server } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { TOOL_RESULT_BROWSER_SITE_NOT_OPENED } from "@himawari-agent/prompt-catalog";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import type { ProductionBrowserTools } from "../../apps/agent-service/src/production-browser-tools.js";
import {
  MacChromeBridge,
  type MacChromeMessage,
} from "../../apps/agent-service/src/production-mac-chrome.js";
import {
  browserTools,
  CALL_MS,
  call,
  installBrowserToolHarness,
  pending,
  refOf,
  respond,
  Stopped,
  use,
} from "../fixtures/browser-tool-harness.ts";
import { launchMacChrome, type MacChrome } from "../fixtures/chrome-extension.ts";
import { AGENT_ID, OWNER_ID } from "../fixtures/sqlite-capability-invocation-fixture.js";

const HOST = "no-answer.invalid";
const SITE = `http://${HOST}`;
const PAGE_WAIT_MS = 4_000;
const RUN_LEFT_MS = 30_000;
const SPARE_MS = 500;
const SLOW_PAGE_MS = 1_500;
const SOON_MS = PAGE_WAIT_MS * 2;
const NOT_LOADED = /this page has not finished loading/;
const SILENT = `${HOST} no response`;

const PAGES: Record<string, string> = {
  "/shop": `<title>shop</title><p>shop words</p>
    <a href="/never">Buy now</a> <a href="/slow">Slow page</a>
    <a href="/file">Receipt</a> <a href="/empty">Save</a>`,
  "/slow": "<title>slow</title><p>slow words</p>",
  "/dead-script": `<title>dead script</title><p>what the page says</p><script src="/never"></script>`,
  "/framed": `<title>framed</title><p>outer words</p><iframe src="/never"></iframe>`,
};

let pages: Server;
let link: Server;
let bridge: MacChromeBridge;
let chrome: MacChrome;
let tools: ProductionBrowserTools;
let steps = 0;
let onceLeft = 1;

installBrowserToolHarness();

const openBridge = () =>
  new MacChromeBridge({
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    now: () => new Date().toISOString(),
  });

const onMac = (macChrome: MacChromeBridge) =>
  browserTools({
    macChrome,
    slowAfterMs: PAGE_WAIT_MS / 4,
    reopenAfterMs: PAGE_WAIT_MS / 2,
    giveUpAfterMs: PAGE_WAIT_MS,
    actionTimeoutMs: SPARE_MS,
    responseReserveMs: SPARE_MS,
  });

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

beforeAll(async () => {
  pages = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", SITE);
    const html = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
    if (pathname === "/never") return;
    if (pathname === "/once" && onceLeft-- < 1) return;
    if (pathname === "/half") {
      response.writeHead(200, html);
      response.write(`<title>half</title><p>first half</p>${" ".repeat(4096)}`);
      return;
    }
    if (pathname === "/empty") {
      response.writeHead(204).end();
      return;
    }
    const headers =
      pathname === "/file"
        ? { ...html, "content-disposition": "attachment; filename=receipt.html" }
        : html;
    const answer = () =>
      response.writeHead(200, headers).end(PAGES[pathname] ?? "<title>other</title><p>other</p>");
    if (pathname === "/slow") setTimeout(answer, SLOW_PAGE_MS);
    else answer();
  });
  bridge = openBridge();
  link = createServer();
  const sockets = new WebSocketServer({
    server: link,
    handleProtocols: (offered) => [...offered][0] ?? false,
  });
  sockets.on("connection", (socket) => {
    const connection = bridge.open({ ownerId: OWNER_ID, agentId: AGENT_ID, deviceId: "mac" });
    connection.onMessage((message) => socket.send(JSON.stringify(message)));
    connection.onClose(() => socket.close());
    socket.on("message", (data) =>
      connection.send(JSON.parse(data.toString()) as MacChromeMessage),
    );
    socket.on("close", () => connection.close());
  });
  chrome = await launchMacChrome({
    origin: await listen(link),
    token: async () => "ticket",
    pageProxy: await listen(pages),
  });
  for (let waited = 0; !bridge.connected() && waited < 300; waited += 1) await delay(100);
  expect(bridge.connected()).toBe(true);
  tools = onMac(bridge);
}, CALL_MS);

afterAll(async () => {
  await chrome?.close();
  await close(link);
  await close(pages);
}, CALL_MS);

async function step(args: Record<string, unknown>, through = tools) {
  steps += 1;
  const invocation = {
    ...call(`mac-${steps}`, {
      ...args,
      ...(args["action"] === "open" ? { where: "mac", because: "asked", purpose: "看这一页" } : {}),
    }),
    executionDeadlineAt: new Date(Date.now() + RUN_LEFT_MS).toISOString(),
  };
  const attempt = async () => {
    const started = Date.now();
    const outcome = await use(invocation, through).then(
      ({ value }) => ({ ok: true, ...(value as { page: { title: string }; text: string }) }),
      (error: Error & { code?: string; detail?: string; note?: string }) => {
        if (error instanceof Stopped) throw error;
        return { ok: false, code: error.code, detail: error.detail, note: error.note };
      },
    );
    return { tookMs: Date.now() - started, ...outcome } as {
      readonly tookMs: number;
      readonly ok: boolean;
      readonly code?: string;
      readonly detail?: string;
      readonly text?: string;
      readonly unfinished?: string;
    };
  };
  try {
    return await attempt();
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    await respond(await pending(), "approved");
    return attempt();
  }
}

const open = (pathname: string) => step({ action: "open", url: `${SITE}${pathname}` });

async function press(name: RegExp) {
  const shop = await open("/shop");
  return step({ action: "click", ref: refOf(shop.text ?? "", name) });
}

describe("[I-261220-qou7] a site that never answers, in the owner's Chrome on the Mac", () => {
  it(
    "gives up on the site within the time for one page, names it, and the next step works at once",
    async () => {
      expect(await open("/shop")).toMatchObject({ ok: true, page: { title: "shop" } });
      const opened = await open("/never");
      expect(opened).toMatchObject({
        ok: false,
        code: "BROWSER_NAVIGATION_FAILED",
        detail: SILENT,
        note: expect.stringContaining(TOOL_RESULT_BROWSER_SITE_NOT_OPENED.text),
      });
      expect(opened.tookMs).toBeLessThan(SOON_MS);
      const read = await step({ action: "read" });
      expect(read).toMatchObject({ ok: true, page: { title: "shop" } });
      expect(read.text).toMatch(/shop words/);
      expect(read.text).not.toMatch(NOT_LOADED);
      expect(read.tookMs).toBeLessThan(PAGE_WAIT_MS);
    },
    CALL_MS,
  );

  it.each([
    ["/half", /first half/],
    ["/dead-script", /what the page says/],
  ])(
    "reads what %s already shows although the rest never comes, and says so",
    async (pathname, words) => {
      const opened = await open(pathname);
      expect(opened.ok).toBe(true);
      expect(opened.text).toMatch(words);
      expect(opened.text).toMatch(NOT_LOADED);
      expect(opened.tookMs).toBeLessThan(SOON_MS);
      const read = await step({ action: "read" });
      expect(read.text).toMatch(words);
      expect(read.tookMs).toBeLessThan(PAGE_WAIT_MS);
    },
    CALL_MS,
  );

  it(
    "does not wait for a frame inside the page that never answers",
    async () => {
      const opened = await open("/framed");
      expect(opened).toMatchObject({ ok: true, page: { title: "framed" } });
      expect(opened.text).toMatch(/outer words/);
      expect(opened.text).not.toMatch(NOT_LOADED);
      expect(opened.tookMs).toBeLessThan(PAGE_WAIT_MS);
    },
    CALL_MS,
  );

  it(
    "reports a press as done when the page it leads to never comes",
    async () => {
      const pressed = await press(/Buy now/);
      expect(pressed).toMatchObject({ ok: true, page: { title: "shop" }, unfinished: SILENT });
      expect(pressed.tookMs).toBeLessThan(SOON_MS);
    },
    CALL_MS,
  );

  it(
    "says so when the page before no longer answers",
    async () => {
      await open("/once");
      await open("/shop");
      const back = await step({ action: "back" });
      expect(back).toMatchObject({ ok: false, code: "BROWSER_NAVIGATION_FAILED", detail: SILENT });
      expect(back.tookMs).toBeLessThan(SOON_MS);
    },
    CALL_MS,
  );

  it(
    "[reverse] shows a page that is only slow",
    async () => {
      const pressed = await press(/Slow page/);
      expect(pressed).toMatchObject({ ok: true, page: { title: "slow" } });
      expect(pressed.text).toMatch(/slow words/);
      expect(pressed.unfinished).toBeUndefined();
    },
    CALL_MS,
  );

  it.each([[/Receipt/], [/Save/]])(
    "[reverse] does not wait for a page after a press that brings none: %s",
    async (name) => {
      const pressed = await press(name);
      expect(pressed).toMatchObject({ ok: true, page: { title: "shop" } });
      expect(pressed.unfinished).toBeUndefined();
      expect(pressed.tookMs).toBeLessThan(PAGE_WAIT_MS);
    },
    CALL_MS,
  );

  it(
    "an extension that never answers does not hold the step until the run's own deadline",
    async () => {
      const bridge = openBridge();
      const silent = bridge.open({ ownerId: OWNER_ID, agentId: AGENT_ID, deviceId: "mac" });
      silent.send({ type: "hello", extension: "1.0.0", chrome: "151.0.0.0" });
      const opened = await step({ action: "open", url: `${SITE}/shop` }, onMac(bridge));
      expect(opened).toMatchObject({
        ok: false,
        code: "BROWSER_MAC_CHROME_TIMEOUT",
        detail: SILENT,
        note: expect.stringContaining(TOOL_RESULT_BROWSER_SITE_NOT_OPENED.text),
      });
      expect(opened.tookMs).toBeLessThan(SOON_MS);
    },
    CALL_MS,
  );
});

describe("[I-261223-xkg9] two jobs using the owner's Chrome on the Mac at the same time", () => {
  const ask = (run: string, request: Record<string, unknown>) =>
    bridge.exec(
      { run, allowedHosts: [HOST], timeoutMs: PAGE_WAIT_MS, maxTextChars: 20_000, ...request },
      CALL_MS,
    ) as Promise<{ ok: boolean; text?: string }>;

  it(
    "the earlier job cannot act in the page the later one opened, and a later job goes on after it",
    async () => {
      const first = await ask("run-first", { action: "open", url: `${SITE}/shop` });
      const ref = refOf(first.text ?? "", /./);
      await ask("run-second", { action: "open", url: `${SITE}/shop` });
      for (const request of [
        { action: "click", ref },
        { action: "type", ref, text: "for the first job" },
        { action: "press", key: "Enter" },
        { action: "read" },
        { action: "back" },
        { action: "screenshot" },
      ])
        expect(await ask("run-first", request)).toMatchObject({
          ok: false,
          error: { code: "BROWSER_PAGE_TAKEN" },
        });
      expect(await ask("run-third", { action: "read", follows: "run-second" })).toMatchObject({
        ok: true,
        page: { url: `${SITE}/shop` },
      });
      bridge.release("run-third", true);
    },
    CALL_MS,
  );
});
