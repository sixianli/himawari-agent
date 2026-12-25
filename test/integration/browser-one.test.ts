import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { type BrowserContext, chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromiumEnv } from "../fixtures/browser-tool-harness.ts";
import { LiveBrowser, type LiveMessage, WATCH, withLimits } from "../fixtures/live-browser.ts";

const MARGIN_MS = 120_000;
const TALKING = "a".repeat(16);
const PLANNING = "b".repeat(16);
const SHOP = "shop.invalid";
const BANK = "bank.invalid";
const NEXT_YEAR = Math.round(Date.now() / 1000) + 365 * 24 * 60 * 60;

const browser = new LiveBrowser();
let slowAnswers: (() => void)[] = [];

const cookiesOf = (request: IncomingMessage) => request.headers.cookie ?? "";

function serve(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? "", "http://site.invalid");
  const page = (body: string, headers: Record<string, string | string[]> = {}) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", ...headers });
    response.end(`<!doctype html><title>${url.pathname}</title>${body}`);
  };
  if (url.pathname === "/slow") {
    slowAnswers.push(() => page("<p>late</p>"));
    return;
  }
  if (url.pathname === "/to-bank") {
    response.writeHead(302, { location: `http://${BANK}/account` });
    response.end();
    return;
  }
  if (url.pathname === "/sign-in")
    return page(
      `<form method="post" action="/enter"><input type="password" name="secret" autofocus style="position:fixed;inset:0;width:100%;height:50%"></form><button style="position:fixed;bottom:0;width:100%;height:40%" onclick="document.forms[0].submit()">Sign in</button>`,
    );
  if (url.pathname === "/enter")
    return page("<p>Welcome</p>", {
      "set-cookie": "session=owner; Path=/; HttpOnly; Max-Age=31536000",
    });
  if (url.pathname === "/browse")
    return page(
      `<button style="position:fixed;inset:0;width:100%;height:100%" onclick="document.cookie='cart=1; Path=/; Max-Age=31536000'; document.title='added'">Add</button>`,
      { "set-cookie": "visitor=1; Path=/; HttpOnly; Max-Age=31536000" },
    );
  if (url.pathname === "/frame")
    return page(
      `<p>Outside</p><iframe src="http://${BANK}/account" width="300" height="200"></iframe>`,
    );
  return page(`<p>Cookies: ${cookiesOf(request) || "none"}</p>`);
}

const place = (...parts: string[]) => path.join(browser.home, ".himawari", "browser", ...parts);

const isThere = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

async function inProfile(directory: string, work: (context: BrowserContext) => Promise<void>) {
  const { HIMAWARI_BROWSER_EXECUTABLE: executablePath, ...env } = chromiumEnv() as Record<
    string,
    string
  >;
  const context = await chromium.launchPersistentContext(directory, {
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    env,
  });
  await work(context);
  await context.close();
}

const KEEP_A_BASKET = `new Promise((resolve) => {
  localStorage.setItem("basket", "eggs");
  const opening = indexedDB.open("basket", 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore("items");
  opening.onsuccess = () => {
    const adding = opening.result.transaction("items", "readwrite");
    adding.objectStore("items").put("salt", "first");
    adding.oncomplete = () => {
      opening.result.close();
      resolve();
    };
  };
})`;

async function onSite(context: BrowserContext, host: string, work: string | (() => unknown)) {
  const page = await context.newPage();
  await page.route("**", (route) => route.fulfill({ contentType: "text/html", body: "" }));
  await page.goto(`https://${host}/`);
  await (typeof work === "string" ? page.evaluate(work) : page.evaluate(work));
  await page.close();
}

const cookie = (domain: string, name: string, value: string, expires = NEXT_YEAR) => ({
  name,
  value,
  domain,
  path: "/",
  expires,
  httpOnly: true,
});

async function twoOldBrowsers() {
  const at = new Date().toISOString();
  await mkdir(place(), { recursive: true });
  await inProfile(place("profile"), async (context) => {
    await context.addCookies([cookie(BANK, "session", "owner"), cookie(SHOP, "cart", "old")]);
  });
  await inProfile(place("public-kept"), async (context) => {
    await context.addCookies([cookie(BANK, "session", "stranger"), cookie(SHOP, "cart", "milk")]);
    await onSite(context, "store.invalid", KEEP_A_BASKET);
  });
  await writeFile(
    place("public-kept.json"),
    JSON.stringify({
      cookies: [cookie(SHOP, "visit", "this-one", -1)],
      tabs: { [TALKING]: { url: `http://${SHOP}/cart`, at } },
      sites: { [SHOP]: at, "store.invalid": at, [BANK]: at },
    }),
  );
  await writeFile(place("signed-in.json"), JSON.stringify({ [BANK]: at }));
}

const step = (session: string, request: Record<string, unknown>) =>
  browser.act({ session, mayUse: [], ...request });

const isDriving = (message: LiveMessage) =>
  message.type === "control" && message.mode === "takeover";

async function ownerOn(
  url: string,
  work: (tap: () => Promise<void>, type: (text: string) => void) => Promise<void>,
) {
  const view = browser.watch({
    ...WATCH,
    session: PLANNING,
    open: withLimits({ url, run: "run-planning", task: PLANNING }),
  });
  await view.next(({ type, state }) => type === "state" && state?.phase === "shown");
  await view.frame();
  view.send({ type: "control", mode: "takeover" });
  await view.next(isDriving);
  await work(
    async () => {
      view.send({ type: "tap", x: 0.5, y: 0.9 });
      await new Promise((resolve) => setTimeout(resolve, 1500));
    },
    (text) => view.send({ type: "text", text }),
  );
  view.send({ type: "control", mode: "view" });
  await view.next(({ type, mode }) => type === "control" && mode === "view");
  await view.close();
}

const sites = async () =>
  (await browser.act({ action: "sites" })) as unknown as {
    signedIn: { host: string }[];
    kept: { host: string }[];
  };

beforeAll(async () => {
  await browser.start(serve);
  await twoOldBrowsers();
}, MARGIN_MS);

afterAll(async () => {
  for (const answer of slowAnswers) answer();
  await browser.stop();
}, MARGIN_MS);

describe("one browser for the owner and every conversation", () => {
  it(
    "[ADR-0392] moves what the signed-out browser kept into the one browser, reads it back, and lets the owner's own sign-in win",
    async () => {
      const cart = await step(TALKING, { action: "open", url: `http://${SHOP}/cart` });
      expect(cart["text"]).toContain("cart=milk");
      expect(cart["text"]).toContain("visit=this-one");
      const account = await browser.act({ action: "open", url: `http://${BANK}/account` });
      expect(account["text"]).toContain("session=owner");
      expect(await browser.log()).toContain(
        `"event":"browser.moved","sites":3,"cookiesMissing":0,"storageMissing":0,"signedInAlready":1,"oldCopy":"kept"`,
      );
      expect(await isThere(place("public-kept"))).toBe(false);
      expect(await isThere(place("public-kept.left"))).toBe(true);
      const kept = JSON.parse(await readFile(place("owner-pages.json"), "utf8")) as {
        sites: Record<string, string>;
      };
      expect(Object.keys(kept.sites)).toEqual(expect.arrayContaining([SHOP, "store.invalid"]));
    },
    MARGIN_MS,
  );

  it(
    "[ADR-0392] keeps a conversation working while another one waits for a site that does not answer",
    async () => {
      const waiting = step(PLANNING, {
        action: "open",
        url: "http://slow.invalid/slow",
        timeoutMs: 20_000,
        navigationTimeoutMs: 20_000,
        reopenAfterMs: 20_000,
        giveUpAfterMs: 40_000,
      });
      while (slowAnswers.length === 0) await new Promise((resolve) => setTimeout(resolve, 50));
      const read = await step(TALKING, { action: "read" });
      expect(read["text"]).toContain("cart=milk");
      expect(slowAnswers).toHaveLength(1);
      for (const answer of slowAnswers.splice(0)) answer();
      expect((await waiting)["text"]).toContain("late");
      slowAnswers = [];
    },
    MARGIN_MS,
  );

  it(
    "[ADR-0392][reverse] does not open a site the owner is signed in to, or show it after a link lands there, until the conversation may use it",
    async () => {
      expect(await step(TALKING, { action: "open", url: `http://${BANK}/account` })).toMatchObject({
        ok: false,
        error: { code: "BROWSER_SIGNED_IN_SITE", detail: BANK },
      });
      const landed = await step(TALKING, {
        action: "open",
        url: `http://${SHOP}/to-bank`,
        stepImageQuality: 50,
      });
      expect(landed).toMatchObject({
        ok: true,
        withheld: true,
        signedInSite: BANK,
        page: { url: `http://${BANK}/`, title: "" },
      });
      expect(JSON.stringify(landed)).not.toContain("session=owner");
      expect(landed).not.toHaveProperty("stepImage");
      expect(await step(TALKING, { action: "read" })).toMatchObject({
        error: { code: "BROWSER_SIGNED_IN_SITE", detail: BANK },
      });
      const allowed = await step(TALKING, { action: "read", mayUse: [BANK] });
      expect(allowed).toMatchObject({ signedInSite: BANK });
      expect(allowed["text"]).toContain("session=owner");
      const framed = await step(TALKING, { action: "open", url: `http://${SHOP}/frame` });
      expect(framed["text"]).toContain("Outside");
      expect(framed["text"]).toContain(`signed in to ${BANK}, not shown`);
      expect(framed["text"]).not.toContain("session=owner");
    },
    MARGIN_MS,
  );

  it(
    "[ADR-0392] knows a site is signed in from what happened there, not from the owner having been there",
    async () => {
      await ownerOn("http://market.invalid/browse", async (tap) => tap());
      expect((await sites()).signedIn.map(({ host }) => host)).not.toContain("market.invalid");
      expect((await sites()).kept.map(({ host }) => host)).toContain("market.invalid");
      await ownerOn("http://club.invalid/sign-in", async (tap, type) => {
        type("not-a-real-secret");
        await new Promise((resolve) => setTimeout(resolve, 300));
        await tap();
      });
      expect((await sites()).signedIn.map(({ host }) => host)).toContain("club.invalid");
      expect((await sites()).kept.map(({ host }) => host)).not.toContain("club.invalid");
    },
    MARGIN_MS,
  );

  it(
    "[ADR-0392] empties every site the owner is not signed in to, the old copy as well, and keeps the sign-ins",
    async () => {
      expect(
        await browser.act({ action: "sign_out", everything: true, timeoutMs: 60_000 }),
      ).toMatchObject({ ok: true, kept: [] });
      expect((await sites()).signedIn.map(({ host }) => host)).toEqual(
        expect.arrayContaining([BANK, "club.invalid"]),
      );
      expect(await isThere(place("public-kept.left"))).toBe(false);
      expect(
        (await step(TALKING, { action: "open", url: `http://${SHOP}/cart` }))["text"],
      ).toContain("Cookies: none");
    },
    MARGIN_MS,
  );

  it(
    "[ADR-0392] notices a browser that stopped answering, starts it again and puts the page back in front of the owner",
    async () => {
      await step(PLANNING, { action: "open", url: `http://${SHOP}/again` });
      const view = browser.watch({ ...WATCH, session: PLANNING });
      await view.next(({ type, state }) => type === "state" && state?.phase === "shown");
      browser.freeze();
      await view.next(({ type, state }) => type === "state" && state?.phase !== "shown");
      await view.next(({ type, state }) => type === "state" && state?.phase === "shown");
      expect(await browser.log()).toContain(`"event":"browser.hung"`);
      expect((await step(PLANNING, { action: "read" }))["text"]).toContain("Cookies: none");
      await view.close();
    },
    MARGIN_MS,
  );
});
