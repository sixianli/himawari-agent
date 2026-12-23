import { createServer, type Server, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CALL_MS,
  computer,
  installBrowserToolHarness,
  refOf,
} from "../fixtures/browser-tool-harness.ts";

installBrowserToolHarness();

const SITE = "http://ready.invalid";
const PAGE_WAIT_MS = 10_000;
const ACTION_WAIT_MS = 3_000;
const QUIET_MS = 500;
const STEP_LIMIT_MS = 30_000;
const CHECK_MS = 700;
const ANSWER_MS = 1_200;
const BUSY_MS = 1_000;

let pageServer: Server;

const PAGES: Readonly<Record<string, string>> = {
  "/check": `<title></title><div id="challenge"></div><script>
    setTimeout(async () => {
      await fetch("/token");
      document.cookie = "passed=1";
      location.reload();
    }, ${CHECK_MS});
  </script>`,
  "/late": `<title>late</title><p id="out">Loading</p><script>
    fetch("/answer").then((r) => r.text()).then((t) => { document.querySelector("#out").textContent = t; });
  </script>`,
  "/chain": `<title>chain</title><p id="out">Loading</p><script>
    fetch("/answer").then(() => fetch("/answer")).then((r) => r.text()).then((t) => { document.querySelector("#out").textContent = "second " + t; });
  </script>`,
  "/busy": `<title>busy</title><p id="out">Loading</p><script>
    setTimeout(() => {
      const until = Date.now() + ${BUSY_MS};
      while (Date.now() < until);
      fetch("/answer").then((r) => r.text()).then((t) => { document.querySelector("#out").textContent = "after work " + t; });
    }, 100);
  </script>`,
  "/splash": `<title>splash</title><div id="out"><img hidden src="data:,"></div><script>
    setTimeout(() => { document.querySelector("#out").textContent = "the map"; }, ${ANSWER_MS});
  </script>`,
  "/app": `<title>app</title><button onclick="fetch('/answer').then((r) => r.text()).then((t) => { document.querySelector('#out').textContent = t; })">Search</button>
    <input aria-label="Words" onkeydown="if (event.key === 'Enter') fetch('/answer').then((r) => r.text()).then((t) => { document.querySelector('#out').textContent = 'typed ' + t; })">
    <p id="out">nothing yet</p>`,
  "/listening": `<title>listening</title><p>ready words</p><script>
    const listen = () => fetch("/never").finally(listen);
    listen();
  </script>`,
  "/leaving": `<title>leaving</title><p>leaving words</p><a href="/late">Next</a>
    <iframe srcdoc="<script>setTimeout(() => fetch('/never', { method: 'POST', keepalive: true, body: 'inside' }), 50)</script>"></iframe><script>
    addEventListener("beforeunload", () => fetch("/never", { method: "POST", keepalive: true, body: "left" }));
  </script>`,
  "/plain": "<title>plain</title><p>plain words</p>",
  "/restless": `<title>restless</title><p>old words</p><script>
    setTimeout(() => location.reload(), 1500);
  </script>`,
  "/blank": "<title>blank</title>",
};

function html(response: ServerResponse, body: string) {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(`<!doctype html>${body}`);
}

beforeAll(async () => {
  pageServer = createServer((request, response) => {
    if (!request.headers["proxy-authorization"]) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="egress"' });
      response.end();
      return;
    }
    const { pathname } = new URL(request.url ?? "/", SITE);
    if (pathname === "/never") return;
    if (pathname === "/answer")
      return void setTimeout(() => {
        response.writeHead(200, { "content-type": "text/plain" });
        response.end("the answer");
      }, ANSWER_MS);
    if (pathname === "/slow")
      return void setTimeout(
        () => html(response, "<title>slow</title><p>slow words</p>"),
        ANSWER_MS * 2,
      );
    if (pathname === "/check" && request.headers.cookie?.includes("passed=1"))
      return html(response, "<title>shop</title><p>shop words</p>");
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

describe("Himawari reads a page once it shows what a person would see", () => {
  it(
    "[I-261220-qou7] waits out a browser check that shows a blank page and then reloads itself",
    async () => {
      const shop = await open("/check");
      expect(shop.text).toContain("shop words");
      expect(shop.page?.title).toBe("shop");
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] does not take a page that shows nothing yet for one that is done",
    async () => {
      expect((await open("/splash")).text).toContain("the map");
    },
    CALL_MS,
  );

  it.each([
    ["/late", "the answer"],
    ["/chain", "second the answer"],
    ["/busy", "after work the answer"],
  ])(
    "[I-261220-qou7] reads what %s asks its own server for",
    async (page, words) => {
      expect((await open(page)).text).toContain(words);
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] reads what a button and the Enter key bring without leaving the page",
    async () => {
      const app = await open("/app");
      const pressed = await step({
        action: "click",
        ref: refOf(app.text ?? "", /^button Search$/u),
      });
      expect(pressed.text).toContain("the answer");
      const typed = await step({
        action: "type",
        ref: refOf(pressed.text ?? "", /^textbox Words$/u),
        text: "sunflower",
        submit: true,
      });
      expect(typed.text).toContain("typed the answer");
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7][reverse] does not wait for a page that keeps listening to its server, or for a plain one",
    async () => {
      const plain = await open("/plain");
      expect(plain.text).toContain("plain words");
      expect(plain.unfinished).toBeUndefined();
      const listening = await open("/listening");
      expect(listening.text).toContain("ready words");
      expect(listening.unfinished).toBeUndefined();
      expect(listening.ms - plain.ms).toBeLessThan(ACTION_WAIT_MS + 1_000);
      const blank = await open("/blank");
      expect(blank.ok).toBe(true);
      expect(blank.ms - plain.ms).toBeLessThan(ACTION_WAIT_MS + 1_000);
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] reads the next page without waiting for what the page being left still had to send",
    async () => {
      const patient = { actionTimeoutMs: STEP_LIMIT_MS };
      const leave = () => open("/leaving");
      await leave();
      const opened = await step({ action: "open", url: `${SITE}/late`, ...patient });
      expect(opened.error).toBeUndefined();
      expect(opened.text).toContain("the answer");
      const left = await leave();
      const pressed = await step({
        action: "click",
        ref: refOf(left.text ?? "", /^link Next$/u),
        ...patient,
      });
      expect(pressed.error).toBeUndefined();
      expect(pressed.text).toContain("the answer");
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] opens the next page even when the page being left reloads itself meanwhile",
    async () => {
      expect((await open("/restless")).text).toContain("old words");
      const next = await open("/slow");
      expect(next.error).toBeUndefined();
      expect(next.text).toContain("slow words");
    },
    CALL_MS,
  );
});
