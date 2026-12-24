import { readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CALL_MS,
  call,
  computer,
  home,
  installBrowserToolHarness,
  pending,
  respond,
  Stopped,
  tools,
  use,
} from "../fixtures/browser-tool-harness.ts";

installBrowserToolHarness();

const SHOP = "http://shop.invalid";
const OTHER_SHOP = "http://other-shop.invalid";
const SHOPPING = "thread-shopping";
const COOKING = "thread-cooking";

let pageServer: Server;
let steps = 0;

const cartOf = (cookie: string | undefined) => /cart=([^;]*)/.exec(cookie ?? "")?.[1] ?? "";

beforeAll(async () => {
  pageServer = createServer((request, response) => {
    if (computer.calls.at(-1)?.allowedDomains.length === 0) {
      response.writeHead(403, { "x-himawari-egress-error": "EGRESS_TARGET_DENIED" }).end();
      return;
    }
    const url = new URL(request.url ?? "", SHOP);
    const kept = cartOf(request.headers.cookie);
    const added = url.pathname === "/add" ? url.searchParams.get("item") : null;
    const cart = [kept, added].filter(Boolean).join("+");
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      ...(added ? { "set-cookie": `cart=${cart}; Path=/` } : {}),
    });
    response.end(
      `<!doctype html><title>${url.hostname}</title><p>Cart: ${cart || "empty"}</p><a href="/checkout">Go to checkout</a>`,
    );
  });
  await new Promise<void>((resolve) => pageServer.listen(0, "127.0.0.1", resolve));
  const address = pageServer.address();
  computer.pageProxy = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}, CALL_MS);

afterAll(async () => {
  computer.pageProxy = null;
  pageServer.closeAllConnections();
  await new Promise<void>((resolve) => pageServer.close(() => resolve()));
}, CALL_MS);

function inThread(threadId: string, args: Record<string, unknown>) {
  const invocation = call(`call:kept:${++steps}`, args);
  return use({ ...invocation, context: { ...invocation.context, threadId } as never });
}

async function pageText(threadId: string, args: Record<string, unknown>): Promise<string> {
  return JSON.stringify((await inThread(threadId, args)).value);
}

async function openInTheOwnersBrowser(id: string) {
  const opening = call(id, {
    action: "open",
    browser: "owner",
    url: "http://owner-only.invalid/",
  });
  await expect(use(opening)).rejects.toBeInstanceOf(Stopped);
  await respond(await pending(), "approved");
  await use(opening);
}

const turnTheComputerOff = () =>
  computer.run(["stop"], new Uint8Array(), new Date(Date.now() + CALL_MS).toISOString());

describe("what the public browser keeps", () => {
  it(
    "[ADR-0381] still has the cart after the computer was turned off, even one the shop kept only until the browser closes",
    async () => {
      await inThread(SHOPPING, { action: "open", url: `${SHOP}/add?item=milk` });
      await turnTheComputerOff();
      expect(await pageText(SHOPPING, { action: "open", url: `${SHOP}/cart` })).toContain(
        "Cart: milk",
      );
    },
    CALL_MS,
  );

  it(
    "[ADR-0381] is one browser for every conversation, each with its own page",
    async () => {
      expect(await pageText(COOKING, { action: "open", url: `${SHOP}/add?item=eggs` })).toContain(
        "Cart: milk+eggs",
      );
      await inThread(COOKING, { action: "open", url: `${OTHER_SHOP}/add?item=salt` });
      const shopping = await pageText(SHOPPING, { action: "read" });
      expect(shopping).toContain(`${SHOP}/cart`);
      expect(shopping).not.toContain("other-shop");
    },
    CALL_MS,
  );

  it(
    "[ADR-0381] goes back to the page a conversation was on, and asks for a fresh look before a number from the old page is used",
    async () => {
      await inThread(SHOPPING, { action: "read" });
      await turnTheComputerOff();
      await expect(inThread(SHOPPING, { action: "click", ref: "e1" })).rejects.toMatchObject({
        code: "BROWSER_PAGE_REOPENED",
      });
      expect(await pageText(SHOPPING, { action: "read" })).toContain("Cart: milk+eggs");
      await expect(inThread(SHOPPING, { action: "click", ref: "e1" })).resolves.toBeDefined();
    },
    CALL_MS,
  );

  it(
    "[ADR-0381] goes back to the page a conversation was on when the first thing it does is read, or look at a picture",
    async () => {
      await turnTheComputerOff();
      const read = await pageText(SHOPPING, { action: "read" });
      expect(read).toContain(`${SHOP}/checkout`);
      expect(read).toContain("Cart: milk+eggs");
      await pageText(SHOPPING, { action: "read" });
      expect(computer.calls.at(-1)?.allowedDomains).toEqual([]);
      await turnTheComputerOff();
      expect(await pageText(SHOPPING, { action: "screenshot" })).toContain(`${SHOP}/checkout`);
    },
    CALL_MS,
  );

  it(
    "[ADR-0381] lists the sites it stayed on, the last one first, and not what the owner opened in their own browser",
    async () => {
      await openInTheOwnersBrowser("call:kept:owner");
      expect((await tools.keptSites()).map(({ host }) => host)).toEqual([
        "shop.invalid",
        "other-shop.invalid",
      ]);
      expect(
        await pageText(COOKING, { action: "open", url: "http://owner-only.invalid/cart" }),
      ).toContain("Cart: empty");
      expect((await tools.signedInSites()).map(({ host }) => host)).not.toContain("shop.invalid");
    },
    CALL_MS,
  );

  it(
    "[ADR-0381] shows an empty page, not an error, when the owner's own browser is read after the computer was turned off: reading opens no site there",
    async () => {
      const read = (id: string) => use(call(id, { action: "read", browser: "owner" }));
      expect(JSON.stringify((await read("call:kept:owner-before")).value)).toContain(
        "owner-only.invalid",
      );
      await turnTheComputerOff();
      for (const id of ["call:kept:owner-after", "call:kept:owner-after-again"])
        expect((await read(id)).value).toMatchObject({ page: { url: "about:blank" } });
      expect(computer.calls.at(-1)?.allowedDomains).toEqual([]);
    },
    CALL_MS,
  );

  it(
    "[ADR-0381] empties one site the owner cleared and leaves the others as they were",
    async () => {
      const left = await tools.clearKeptSite("shop.invalid");
      expect(left.map(({ host }) => host)).not.toContain("shop.invalid");
      expect(left.map(({ host }) => host)).toContain("other-shop.invalid");
      expect(await pageText(COOKING, { action: "open", url: `${SHOP}/cart` })).toContain(
        "Cart: empty",
      );
      expect(await pageText(COOKING, { action: "open", url: `${OTHER_SHOP}/cart` })).toContain(
        "Cart: salt",
      );
    },
    CALL_MS,
  );

  it(
    "[ADR-0381] forgets a site nobody used for the number of days it was told, and keeps one used since",
    async () => {
      await turnTheComputerOff();
      const file = path.join(home, ".himawari/browser/public-kept.json");
      const kept = JSON.parse(await readFile(file, "utf8")) as { sites: Record<string, string> };
      const longAgo = new Date(Date.now() - 31 * 86_400_000).toISOString();
      kept.sites["other-shop.invalid"] = longAgo;
      await writeFile(file, JSON.stringify(kept));
      expect((await tools.keptSites()).map(({ host }) => host)).toContain("shop.invalid");
      expect((await tools.keptSites()).map(({ host }) => host)).not.toContain("other-shop.invalid");
      expect(await pageText(COOKING, { action: "open", url: `${OTHER_SHOP}/cart` })).toContain(
        "Cart: empty",
      );
    },
    CALL_MS,
  );

  it(
    "[ADR-0381] empties every site at once, and leaves the owner's own browser alone",
    async () => {
      await openInTheOwnersBrowser("call:kept:owner-reopened");
      await inThread(SHOPPING, { action: "open", url: `${SHOP}/add?item=milk` });
      expect(await tools.clearAllKeptSites()).toEqual([]);
      expect(await tools.keptSites()).toEqual([]);
      expect(await pageText(SHOPPING, { action: "open", url: `${SHOP}/cart` })).toContain(
        "Cart: empty",
      );
      expect(
        JSON.stringify(
          (await use(call("call:kept:owner-read", { action: "read", browser: "owner" }))).value,
        ),
      ).toContain("owner-only.invalid");
    },
    CALL_MS,
  );
});
