import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BrowserPlace } from "../../packages/runtime-sandbox/computer-image/browser-place.mjs";

const PROXY = { server: "http://127.0.0.1:9" };
const TOKYO = { locale: "ja-JP", timeZone: "Asia/Tokyo" };
const PARIS = { locale: "fr-FR", timeZone: "Europe/Paris" };
const FIRST = { name: "a".repeat(32), task: "a".repeat(32) };
const SECOND = { name: "b".repeat(32), task: "b".repeat(32) };

const showing = (url) => ({ isClosed: () => false, url: () => url });

class Browser extends EventEmitter {
  jar = [];
  open = true;

  async cookies() {
    return this.jar;
  }

  async addCookies(cookies) {
    this.jar.push(...cookies);
  }

  async close() {
    this.open = false;
    this.emit("close");
  }
}

let folder;
let started;

function place(keepsVisits = true) {
  return new BrowserPlace({
    directory: path.join(folder, "profile"),
    file: path.join(folder, "kept.json"),
    keepsVisits,
    launch: async (_directory, _proxy, where, screen) => {
      const context = new Browser();
      started.push({ context, where, screen });
      return { context, shapes: { screen } };
    },
  });
}

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "browser-place-"));
  started = [];
});

afterEach(() => rm(folder, { recursive: true, force: true }));

describe("[ADR-0381] what a browser keeps while it is shut", () => {
  it("goes back to the page each conversation stopped at, and to the cookies that die with a browser", async () => {
    const before = place();
    await before.start(PROXY, TOKYO);
    started[0].context.jar = [
      { name: "cart", value: "3", expires: -1 },
      { name: "saved-by-the-browser-itself", value: "1", expires: 2_000_000_000 },
    ];
    await before.remember(FIRST, showing("https://shop.example.com/cart"));
    await before.remember(SECOND, showing("https://news.example.org/today"));
    await before.close();

    const after = place();
    expect(await after.lastPage(FIRST.name)).toBe("https://shop.example.com/cart");
    expect(await after.lastPage(SECOND.name)).toBe("https://news.example.org/today");
    expect((await after.pagesOf(FIRST.task)).map(({ name }) => name)).toEqual([FIRST.name]);
    await after.start(PROXY, TOKYO);
    expect(started[1].context.jar).toEqual([{ name: "cart", value: "3", expires: -1 }]);
  });

  it("does not remember a page that is no web page", async () => {
    const kept = place();
    await kept.remember(FIRST, showing("about:blank"));
    expect(await kept.lastPage(FIRST.name)).toBeNull();
    expect((await kept.kept()).sites).toEqual({});
  });

  it("forgets one site and leaves the others alone", async () => {
    const kept = place();
    await kept.remember(FIRST, showing("https://shop.example.com/cart"));
    await kept.remember(SECOND, showing("https://news.example.org/today"));
    await kept.forget((host) => host === "shop.example.com");
    expect(await kept.lastPage(FIRST.name)).toBeNull();
    expect(await kept.lastPage(SECOND.name)).toBe("https://news.example.org/today");
    expect(Object.keys((await kept.kept()).sites)).toEqual(["news.example.org"]);
  });

  it("keeps no list of visited sites for the owner's own browser", async () => {
    const own = place(false);
    await own.remember(FIRST, showing("https://bank.example.com/"));
    expect(await own.lastPage(FIRST.name)).toBe("https://bank.example.com/");
    expect((await own.kept()).sites).toEqual({});
  });

  it("[ADR-0382] keeps the address it is told to keep in place of the one that carries a secret", async () => {
    const own = place(false);
    await own.remember(
      { ...FIRST, url: "https://shop.example.com/" },
      showing("https://shop.example.com/confirm?token=Qx81mZ77"),
    );
    expect(await own.lastPage(FIRST.name)).toBe("https://shop.example.com/");
  });

  it("starts empty when what it kept cannot be read", async () => {
    await writeFile(path.join(folder, "kept.json"), "{ half a file");
    expect(await place().kept()).toEqual({ cookies: [], tabs: {}, sites: {} });
  });
});

describe("[ADR-0381] one browser for every conversation", () => {
  const entering = (where, screen) => ({ action: "open", place: where, screen });

  it("lets a second conversation in without starting again, whatever screen it has", async () => {
    const shared = place();
    await shared.enter(null, PROXY, entering(TOKYO, "phone"), () => undefined);
    await shared.enter(null, PROXY, entering(TOKYO, "desk"), () => undefined);
    expect(started.map(({ where, screen }) => ({ where, screen }))).toEqual([
      { where: TOKYO, screen: "phone" },
    ]);
    expect(shared.shapes).toEqual({ screen: "phone" });
  });

  it("moves to another time zone only when no other conversation is in it", async () => {
    const shared = place();
    const first = await shared.enter(null, PROXY, entering(TOKYO), () => undefined);
    const second = await shared.enter(null, PROXY, entering(TOKYO), () => undefined);
    await shared.enter(first, PROXY, entering(PARIS), () => undefined);
    expect(started).toHaveLength(1);
    await second.close();
    await shared.enter(first, PROXY, entering(PARIS), () => undefined);
    expect(started.map(({ where }) => where)).toEqual([TOKYO, PARIS]);
    expect(started[0].context.open).toBe(false);
  });

  it("tells every conversation when the browser is gone", async () => {
    const shared = place();
    const lost = [];
    await shared.enter(null, PROXY, entering(TOKYO), () => lost.push("first"));
    await shared.enter(null, PROXY, entering(TOKYO), () => lost.push("second"));
    await started[0].context.close();
    expect(lost).toEqual(["first", "second"]);
    expect(shared.context).toBeNull();
    expect(shared.shapes).toBeNull();
  });
});
