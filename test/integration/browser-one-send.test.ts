import { createServer, type Server } from "node:http";
import {
  createSecureServer,
  type Http2SecureServer,
  type Http2ServerRequest,
  type Http2ServerResponse,
} from "node:http2";
import { type AddressInfo, connect, type Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { type Browser, type BrowserContext, chromium, type Page } from "@playwright/test";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error
import { OneSend } from "../../packages/runtime-sandbox/computer-image/browser-one-send.mjs";
// @ts-expect-error
import { openWayOut } from "../../packages/runtime-sandbox/computer-image/browser-proxy.mjs";
import { chromiumExecutable } from "../fixtures/browser-tool-harness.ts";
import { siteCertificate } from "../fixtures/sign-in-site.ts";

const TEST_MS = 60_000;
const SENDS_AGAIN_MS = 1_500;
const REPLIES = [
  "answers with a status",
  "stops halfway through its answer",
  "hangs up",
  "says it took too long",
  "sends it on",
  "sends it to the payment company",
  "thinks",
  "ordered",
] as const;
const SHOPS = [
  { protocol: "http/1.1 in the open", scheme: "http", alpn: "http/1.1" },
  { protocol: "http/1.1 over TLS", scheme: "https", alpn: "http/1.1" },
  { protocol: "http/2", scheme: "https", alpn: "h2" },
] as const;

const CHECKOUT = `<title>checkout</title>
  <form method="post" action="/order"><button>pay</button></form>
  <button id="by-script" onclick="order()">pay by script</button>
  <form method="post" action="/order" target="_blank"><button>pay in a new window</button></form>
  <button onclick="impatiently('cart=1')">pay impatiently</button>
  <button onclick="impatiently('cart=2')">pay for something else</button>
  <button onclick="persistently()">pay persistently</button>
  <a href="/orders">my orders</a>
  <script>
    const order = () => fetch("/order", { method: "POST", body: "cart=1" })
      .then((answer) => { document.title = "answered " + answer.status; })
      .catch(() => { document.title = "no answer"; });
    const persistently = async () => {
      for (let tries = 0; tries < 4; tries += 1) {
        const good = await fetch("/order", { method: "POST", body: "cart=1" })
          .then(async (answer) => answer.ok && (await answer.text()))
          .catch(() => false);
        if (good) break;
      }
      document.title = "gave up";
    };
    const impatiently = (body) => {
      document.title = "waiting";
      fetch("/order", { method: "POST", body, signal: AbortSignal.timeout(500) })
        .catch((error) => { document.title = "stopped: " + error.name; });
    };
  </script>`;

interface Line {
  readonly taken: Promise<void>;
  readonly cut: () => void;
  readonly release: () => void;
}

let shop: Server | Http2SecureServer;
let way: Server;
let wayOut: {
  readonly server: string;
  readonly leadTo: (proxy: { server: string }) => void;
  readonly oneLine: (host: string) => Promise<Line>;
  readonly close: () => Promise<void>;
};
let browser: Browser;
let context: BrowserContext;
let once: { start: () => Promise<void>; stop: () => Promise<void> } | null = null;
let reply: (typeof REPLIES)[number] = "hangs up";
let status = 200;
let orders: string[] = [];
let visits = 0;
let origin = "";

const companyOf = (at: string) => at.replace("shop", "pay-company-of-shop");

const listen = (server: Server | Http2SecureServer) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );

function answerAs(request: Http2ServerRequest, response: Http2ServerResponse) {
  const { pathname } = new URL(request.url, "http://shop.invalid");
  const hangUp = () =>
    request.stream?.session ? request.stream.session.destroy() : request.socket.destroy();
  const page = (body: string) => {
    response.setHeader("content-type", "text/html");
    if (request.httpVersion === "1.1") response.setHeader("connection", "keep-alive");
    response.end(body);
  };
  if (request.method !== "POST") {
    page(pathname === "/orders" ? "<title>my orders</title>" : CHECKOUT);
    return;
  }
  if (pathname !== "/order" && pathname !== "/order-here") {
    response.end();
    return;
  }
  request.resume();
  orders.push(pathname);
  if (reply === "ordered") page("<title>ordered</title>");
  else if (reply === "hangs up") hangUp();
  else if (reply === "answers with a status") {
    response.statusCode = status;
    page("<title>not now</title>");
  } else if (reply === "stops halfway through its answer") {
    response.setHeader("content-length", "1000");
    response.write("half");
    setTimeout(hangUp, 50);
  } else if (reply === "says it took too long") {
    response.statusCode = 408;
    page("<title>too long</title>");
  } else if (reply === "sends it to the payment company") {
    if (pathname === "/order") {
      response.statusCode = 307;
      response.setHeader("location", `${companyOf(origin)}/order-here`);
      response.end();
    } else hangUp();
  } else if (reply === "sends it on") {
    if (pathname === "/order") {
      response.statusCode = 307;
      response.setHeader("location", "/order-here");
      response.end();
    } else hangUp();
  }
}

function startShop(alpn: string, scheme: string, certificate: { key: string; cert: string }) {
  if (scheme === "http")
    return createServer({ keepAliveTimeout: 0 }, (request, response) =>
      answerAs(
        request as unknown as Http2ServerRequest,
        response as unknown as Http2ServerResponse,
      ),
    );
  const secure = createSecureServer(
    { ...certificate, allowHTTP1: true, ALPNProtocols: [alpn] },
    answerAs,
  );
  secure.on("sessionError", () => undefined);
  return secure;
}

async function openTab(at = origin) {
  const page = await context.newPage();
  await page.goto(`${at}/checkout`);
  return page;
}

async function payingOn(page: Page, meanwhile: () => Promise<unknown> = async () => undefined) {
  const sending = new OneSend(page, async (host: string) => {
    const line = await wayOut.oneLine(host);
    await meanwhile();
    return line;
  });
  once = sending;
  await sending.start();
}

const press = (page: Page, name = "pay") =>
  page.getByRole("button", { name, exact: true }).click({ noWaitAfter: true });

const lookAtTheShop = (page: Page) =>
  page.evaluate(() => fetch("/checkout").then((answer) => answer.text()));

describe.each(SHOPS)("[ADR-0398] one yes sends one payment, $protocol", ({ alpn, scheme }) => {
  const sockets = new Set<Socket>();

  beforeAll(async () => {
    const certificate = await siteCertificate("shop.invalid");
    shop = startShop(alpn, scheme, certificate);
    shop.on("connection", (socket: Socket) => sockets.add(socket));
    const port = await listen(shop);
    way = createServer();
    way.on("connect", (request, client, head) => {
      if (!request.url?.includes("shop")) {
        client.destroy();
        return;
      }
      const onward = connect(port, "127.0.0.1", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        onward.write(head);
        onward.pipe(client);
        client.pipe(onward);
      });
      onward.on("error", () => client.destroy());
      onward.on("close", () => client.destroy());
      client.on("error", () => onward.destroy());
      client.on("close", () => onward.destroy());
    });
    const wayPort = scheme === "http" ? port : await listen(way);
    wayOut = await openWayOut();
    wayOut.leadTo({ server: `http://127.0.0.1:${wayPort}` });
    browser = await chromium.launch({
      executablePath: chromiumExecutable(),
      proxy: { server: wayOut.server },
      args: [`--ignore-certificate-errors-spki-list=${certificate.spki}`],
    });
  }, TEST_MS);

  afterAll(async () => {
    await browser?.close();
    await wayOut?.close();
    for (const socket of sockets) socket.destroy();
    await Promise.all(
      [shop, way]
        .filter((server) => server.listening)
        .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
  }, TEST_MS);

  beforeEach(async () => {
    orders = [];
    visits += 1;
    origin = `${scheme}://shop${visits}.invalid`;
    context = await browser.newContext();
  });

  afterEach(async () => {
    await once?.stop();
    once = null;
    await context.close();
  });

  it(
    "REVERSE: this browser alone sends the order twice when the shop hangs up",
    async () => {
      reply = "hangs up";
      const page = await openTab();
      await press(page);
      await expect.poll(() => orders).toEqual(["/order", "/order"]);
    },
    TEST_MS,
  );

  it(
    "even when another tab of the shop warms up a line just before the order leaves",
    async () => {
      reply = "hangs up";
      const other = await openTab();
      const page = await openTab();
      await payingOn(page, () => lookAtTheShop(other));
      await press(page);
      await expect.poll(() => orders).toHaveLength(1);
      await sleep(SENDS_AGAIN_MS);
      expect(orders).toEqual(["/order"]);
    },
    TEST_MS,
  );

  it(
    "when the shop answers that the order took too long",
    async () => {
      reply = "says it took too long";
      const other = await openTab();
      const page = await openTab();
      await payingOn(page, () => lookAtTheShop(other));
      await press(page);
      await expect.poll(() => orders).toHaveLength(1);
      await sleep(SENDS_AGAIN_MS);
      expect(orders).toEqual(["/order"]);
    },
    TEST_MS,
  );

  it(
    "when the shop sends the order on to another of its pages, which hangs up",
    async () => {
      reply = "sends it on";
      const other = await openTab();
      const page = await openTab();
      await payingOn(page, () => lookAtTheShop(other));
      await press(page);
      await expect.poll(() => orders).toHaveLength(2);
      await sleep(SENDS_AGAIN_MS);
      expect(orders).toEqual(["/order", "/order-here"]);
    },
    TEST_MS,
  );

  it(
    "when the shop sends the order on to a payment company the browser already has several lines to",
    async () => {
      reply = "sends it to the payment company";
      const company = await openTab(companyOf(origin));
      const page = await openTab();
      await page.evaluate(
        (at) =>
          Promise.all([1, 2, 3].map((n) => fetch(`${at}/checkout?${n}`, { mode: "no-cors" }))).then(
            () => undefined,
          ),
        companyOf(origin),
      );
      await payingOn(page, () => Promise.all([1, 2, 3].map(() => lookAtTheShop(company))));
      await press(page);
      await expect.poll(() => orders).toHaveLength(2);
      await sleep(SENDS_AGAIN_MS);
      expect(orders).toEqual(["/order", "/order-here"]);
    },
    TEST_MS,
  );

  it(
    "when the money is taken on the payment company's own page",
    async () => {
      reply = "hangs up";
      const other = await openTab(companyOf(origin));
      const page = await openTab();
      await payingOn(page, () => lookAtTheShop(other));
      await page.evaluate(`location.href = "${companyOf(origin)}/checkout"`);
      await page.waitForURL(`${companyOf(origin)}/checkout`);
      await press(page);
      await expect.poll(() => orders).toHaveLength(1);
      await sleep(SENDS_AGAIN_MS);
      expect(orders).toEqual(["/order"]);
    },
    TEST_MS,
  );

  it(
    "when the shop's own page tries again after no answer",
    async () => {
      reply = "hangs up";
      const page = await openTab();
      await payingOn(page);
      await press(page, "pay by script");
      await expect.poll(() => page.title()).toBe("no answer");
      await page.evaluate('document.title = "trying again"');
      await press(page, "pay by script");
      await expect.poll(() => page.title()).toBe("no answer");
      expect(orders).toEqual(["/order"]);
    },
    TEST_MS,
  );

  const keepsOrdering = async () => {
    const other = await openTab();
    const page = await openTab();
    await payingOn(page, () => lookAtTheShop(other));
    await press(page, "pay persistently");
    await expect.poll(() => page.title(), { timeout: 10_000 }).toBe("gave up");
  };

  it.each(["hangs up", "says it took too long", "stops halfway through its answer"] as const)(
    "when the shop %s and its own page keeps ordering until it gets a good answer",
    async (answer) => {
      reply = answer;
      await keepsOrdering();
      expect(orders).toEqual(["/order"]);
    },
    TEST_MS,
  );

  it.each([400, 402, 404, 409, 418, 422, 425, 429, 500, 502, 503, 504, 520, 599])(
    "when the shop answers %i and its own page keeps ordering until it gets a good answer",
    async (code) => {
      reply = "answers with a status";
      status = code;
      await keepsOrdering();
      expect(orders).toEqual(["/order"]);
    },
    TEST_MS,
  );

  it.each([401, 403])(
    "REVERSE: a shop that turned the order away at the door with %i hears it again",
    async (code) => {
      reply = "answers with a status";
      status = code;
      await keepsOrdering();
      expect(orders).toHaveLength(4);
    },
    TEST_MS,
  );

  it(
    "when the shop's own page sends the order twice at once",
    async () => {
      reply = "ordered";
      const page = await openTab();
      await payingOn(page);
      await page.evaluate(() =>
        Promise.allSettled(
          [1, 2].map(() => fetch("/order", { method: "POST", body: "cart=1" })),
        ).then(() => undefined),
      );
      expect(orders).toEqual(["/order"]);
    },
    TEST_MS,
  );

  it(
    "REVERSE: once the shop has answered well, its page may ask the same thing again and again",
    async () => {
      reply = "ordered";
      const page = await openTab();
      await payingOn(page);
      const answers = await page.evaluate(async () => {
        const heard: number[] = [];
        for (let asked = 0; asked < 40; asked += 1) {
          const answer = await fetch("/order", { method: "POST", body: "status of B-1" });
          await answer.text();
          heard.push(answer.status);
        }
        return heard;
      });
      expect(new Set(answers)).toEqual(new Set([200]));
      expect(orders).toHaveLength(40);
    },
    TEST_MS,
  );

  it(
    "when the shop's own page tries again after the browser had a used line at hand for the first try",
    async () => {
      reply = "hangs up";
      const other = await openTab();
      const page = await openTab();
      await payingOn(page, () => lookAtTheShop(other));
      for (let tries = 0; tries < 3; tries += 1) {
        await page.evaluate('document.title = "trying"');
        await press(page, "pay by script");
        await expect.poll(() => page.title()).not.toBe("trying");
      }
      expect(orders).toEqual(["/order"]);
      expect(await page.title()).toBe("no answer");
    },
    TEST_MS,
  );

  it(
    "when the shop's own page tries again after the browser had a used line at hand for the first try",
    async () => {
      reply = "hangs up";
      const other = await openTab();
      const page = await openTab();
      await payingOn(page, () => lookAtTheShop(other));
      for (let tries = 0; tries < 3; tries += 1) {
        await page.evaluate('document.title = "trying"');
        await press(page, "pay by script");
        await expect.poll(() => page.title()).not.toBe("trying");
      }
      expect(orders).toEqual(["/order"]);
      expect(await page.title()).toBe("no answer");
    },
    TEST_MS,
  );

  it(
    "when the shop's own page stops waiting and tries again, though another order still goes out",
    async () => {
      reply = "thinks";
      const page = await openTab();
      await payingOn(page);
      await press(page, "pay impatiently");
      await expect.poll(() => page.title()).toBe("stopped: TimeoutError");
      await press(page, "pay impatiently");
      await expect.poll(() => page.title()).toBe("stopped: TypeError");
      expect(orders).toEqual(["/order"]);
      await press(page, "pay for something else");
      await expect.poll(() => orders).toEqual(["/order", "/order"]);
    },
    TEST_MS,
  );

  it(
    "when the order opens a window of its own",
    async () => {
      reply = "hangs up";
      const other = await openTab();
      const page = await openTab();
      await payingOn(page, () => lookAtTheShop(other));
      await press(page, "pay in a new window");
      await expect.poll(() => orders).toHaveLength(1);
      await sleep(SENDS_AGAIN_MS);
      expect(orders).toEqual(["/order"]);
    },
    TEST_MS,
  );

  it(
    "and leaving a shop that never answers opens its other pages without sending again",
    async () => {
      reply = "thinks";
      const page = await openTab();
      await payingOn(page);
      await press(page, "pay by script");
      await expect.poll(() => orders).toHaveLength(1);
      await page.getByRole("link", { name: "my orders" }).click();
      await page.waitForURL("**/orders", { timeout: 10_000 });
      expect(orders).toEqual(["/order"]);
    },
    TEST_MS,
  );

  it(
    "REVERSE: a shop that answers gets its order, and its tabs talk to it again",
    async () => {
      reply = "ordered";
      const other = await openTab();
      const page = await openTab();
      await payingOn(page, () => lookAtTheShop(other));
      await press(page);
      await page.waitForURL("**/order");
      expect(await page.title()).toBe("ordered");
      expect(await lookAtTheShop(other)).toContain("checkout");
      expect(await lookAtTheShop(page)).toContain("checkout");
      expect(orders).toEqual(["/order"]);
    },
    TEST_MS,
  );
});
