import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Live, LiveBrowser, WATCH } from "../fixtures/live-browser.ts";

const CASE_MS = 120_000;
const MINUTE_MS = 60_000;
const PAGE = "a".repeat(16);
const SHOP = "http://shop.invalid";
const CLOCK = path.resolve(import.meta.dirname, "../fixtures/later-clock.mjs");
const MEMORY = path.resolve(import.meta.dirname, "../fixtures/low-memory.mjs");

class LaterBrowser extends LiveBrowser {
  #laterMs = 0;

  get #file() {
    return path.join(this.home, "later");
  }

  override environment() {
    return {
      ...super.environment(),
      NODE_OPTIONS: `--import=${CLOCK} --import=${MEMORY}`,
      HIMAWARI_TEST_LATER_FILE: this.#file,
      HIMAWARI_TEST_LOW_MEMORY_FILE: this.#lowMemoryFile,
    };
  }

  get #lowMemoryFile() {
    return path.join(this.home, "low-memory");
  }

  async runsLowOnMemory() {
    await writeFile(this.#lowMemoryFile, "");
  }

  async minutesPass(minutes: number) {
    this.#laterMs += minutes * MINUTE_MS;
    await writeFile(this.#file, String(this.#laterMs));
  }
}

let browser: LaterBrowser;
let watching: Live[] = [];

const open = (session: string, url: string) =>
  browser.act({ action: "open", session, run: session, url });

async function isOpen(session: string): Promise<boolean> {
  const { tabs } = (await browser.act({ action: "tabs", task: session })) as {
    tabs: { session: string; run: string | null }[];
  };
  return tabs.some((tab) => tab.session === session && tab.run !== null);
}

async function isPutAway(session: string): Promise<boolean> {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (!(await isOpen(session))) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

const tended = () => new Promise((resolve) => setTimeout(resolve, 11_000));

beforeEach(async () => {
  watching = [];
  browser = new LaterBrowser();
  await browser.start((request, response) => {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      ...(request.url?.endsWith("/sign-in") ? { "set-cookie": "member=andy; Path=/" } : {}),
    });
    response.end(
      `<!doctype html><title>Shop</title><p>Cookies: ${request.headers.cookie ?? "none"}</p>`,
    );
  });
}, CASE_MS);

afterEach(async () => {
  for (const live of watching) await live.close();
  await browser.stop();
}, CASE_MS);

describe("[ADR-0415] a page nobody uses is put away, and only the page", () => {
  it(
    "puts the last page away after 15 minutes, and comes back to it still signed in",
    async () => {
      await open(PAGE, `${SHOP}/sign-in`);
      await browser.minutesPass(14);
      await tended();
      expect(await isOpen(PAGE)).toBe(true);
      await browser.minutesPass(2);
      expect(await isPutAway(PAGE)).toBe(true);
      const live = browser.watch({ ...WATCH, session: PAGE });
      watching.push(live);
      expect(await live.next(({ type }) => type === "end" || type === "frame")).toMatchObject({
        type: "end",
        reason: "BROWSER_NO_PAGE",
      });
      const back = JSON.stringify(await browser.act({ action: "read", session: PAGE }));
      expect(back).toContain(`${SHOP}/sign-in`);
      expect(back).toContain("member=andy");
    },
    CASE_MS,
  );

  it(
    "closes the page at once when asked, even with nothing open, and stays signed in",
    async () => {
      await open(PAGE, `${SHOP}/sign-in`);
      expect(await browser.act({ action: "close", session: PAGE })).toMatchObject({ ok: true });
      expect(await isOpen(PAGE)).toBe(false);
      expect(await browser.act({ action: "close", session: PAGE })).toMatchObject({ ok: true });
      const back = JSON.stringify(await browser.act({ action: "read", session: PAGE }));
      expect(back).toContain("member=andy");
    },
    CASE_MS,
  );

  it(
    "keeps a page the owner still has to act on or is watching, and counts 15 minutes from when that ends",
    async () => {
      const page = {
        signIn: "1".repeat(16),
        card: "2".repeat(16),
        cardThenGoesOn: "3".repeat(16),
        watched: "4".repeat(16),
        nobody: "5".repeat(16),
      };
      for (const session of Object.values(page)) await open(session, `${SHOP}/cart`);
      const live = browser.watch({ ...WATCH, session: page.watched });
      watching.push(live);
      await live.frame();
      await browser.act({ action: "ask_owner", session: page.signIn, waiting: true });
      for (const session of [page.card, page.cardThenGoesOn])
        await browser.act({ action: "ask_owner", session, waiting: true, approval: true });
      await browser.act({ action: "read", session: page.cardThenGoesOn });
      await browser.minutesPass(16);
      expect(await isPutAway(page.nobody)).toBe(true);
      expect(await isPutAway(page.cardThenGoesOn)).toBe(true);
      const kept = [page.signIn, page.card, page.watched];
      expect(await Promise.all(kept.map(isOpen))).toEqual([true, true, true]);
      await live.close();
      await browser.act({ action: "ask_owner", session: page.signIn, waiting: false });
      await browser.act({
        action: "ask_owner",
        session: page.card,
        waiting: false,
        approval: true,
      });
      await tended();
      expect(await Promise.all(kept.map(isOpen))).toEqual([true, true, true]);
      await browser.minutesPass(16);
      expect(await Promise.all(kept.map(isPutAway))).toEqual([true, true, true]);
    },
    CASE_MS,
  );

  it(
    "[I-261229-fev8] gives up the page used longest ago when memory runs low, and keeps the one being worked on",
    async () => {
      const [older, working] = ["6".repeat(16), "7".repeat(16)];
      await open(older, `${SHOP}/older`);
      await open(working, `${SHOP}/working`);
      await browser.runsLowOnMemory();
      expect(await isPutAway(older)).toBe(true);
      await tended();
      expect(await isOpen(working)).toBe(true);
    },
    CASE_MS,
  );

  it(
    "does not start the browser again just to say that a card is over",
    async () => {
      expect(
        await browser.act({ action: "ask_owner", session: PAGE, waiting: false, approval: true }),
      ).toMatchObject({ ok: true });
      expect(await isOpen(PAGE)).toBe(false);
    },
    CASE_MS,
  );
});
