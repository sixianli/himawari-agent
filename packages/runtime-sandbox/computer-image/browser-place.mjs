import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const WEB_PAGE = /^https?:/;
const EMPTY = { cookies: [], tabs: {}, sites: {} };

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const isTime = (at) => typeof at === "string" && !Number.isNaN(Date.parse(at));

export function pageOf(request) {
  try {
    return request.frame().page();
  } catch {
    return null;
  }
}

export function webHost(page) {
  if (!page || page.isClosed() || !WEB_PAGE.test(page.url())) return null;
  return new URL(page.url()).hostname.toLowerCase();
}

export class Tabs {
  #context;
  #own = new Set();
  #heard = new Map();
  #told = new WeakSet();
  #arrived = new Set();
  #lost;

  constructor(context, lost) {
    this.#context = context;
    this.#lost = lost;
  }

  on(event, listener) {
    if (event === "page") {
      this.#arrived.add(listener);
      return;
    }
    const heard = (subject) => {
      if (this.#concerns(event, subject)) listener(subject);
    };
    this.#heard.set(listener, [...(this.#heard.get(listener) ?? []), { event, heard }]);
    this.#context.on(event, heard);
  }

  off(event, listener) {
    for (const known of this.#heard.get(listener) ?? [])
      if (known.event === event) this.#context.off(event, known.heard);
  }

  #concerns(event, subject) {
    if (event === "dialog") return this.#own.has(subject.page());
    const request = event === "response" ? subject.request() : subject;
    if (this.#told.has(request)) return true;
    const page = pageOf(request);
    if (page !== null && !this.#own.has(page)) return false;
    this.#told.add(request);
    return true;
  }

  #adopt(page) {
    this.#own.add(page);
    page.on("popup", (opened) => this.#adopt(opened));
    page.once("close", () => this.#own.delete(page));
    for (const listener of this.#arrived) listener(page);
  }

  pages() {
    return [...this.#own];
  }

  async newPage() {
    const page = await this.#context.newPage();
    this.#adopt(page);
    return page;
  }

  newCDPSession(page) {
    return this.#context.newCDPSession(page);
  }

  lose() {
    for (const known of this.#heard.values())
      for (const { event, heard } of known) this.#context.off(event, heard);
    this.#heard.clear();
    this.#arrived.clear();
    this.#lost();
  }

  async close() {
    const pages = this.pages();
    this.lose();
    for (const page of pages) await page.close({ runBeforeUnload: false }).catch(() => undefined);
  }
}

export class BrowserPlace {
  #directory;
  #file;
  #launch;
  #keepsVisits;
  #context = null;
  #shapes = null;
  #key = null;
  #where = null;
  #tabs = new Set();
  #kept = null;
  #changing = Promise.resolve();
  #entering = Promise.resolve();

  constructor({ directory, file, launch, keepsVisits }) {
    this.#directory = directory;
    this.#file = file;
    this.#launch = launch;
    this.#keepsVisits = keepsVisits;
  }

  get directory() {
    return this.#directory;
  }

  get context() {
    return this.#context;
  }

  get shapes() {
    return this.#shapes;
  }

  enter(tabs, proxy, request, lost) {
    const entered = this.#entering.then(() => this.#enter(tabs, proxy, request, lost));
    this.#entering = entered.catch(() => undefined);
    return entered;
  }

  async #enter(tabs, proxy, { place = this.#where, action, screen }, lost) {
    const key = JSON.stringify(proxy);
    const moved = action === "open" && JSON.stringify(place) !== JSON.stringify(this.#where);
    const alone = [...this.#tabs].every((other) => other === tabs);
    if (!this.#context || this.#key !== key || (moved && alone)) {
      await this.close();
      await this.start(proxy, place, screen);
    }
    if (tabs && this.#tabs.has(tabs)) return tabs;
    const entered = new Tabs(this.#context, () => {
      this.#tabs.delete(entered);
      lost(entered);
    });
    this.#tabs.add(entered);
    return entered;
  }

  async start(proxy, place = this.#where, screen) {
    await mkdir(this.#directory, { recursive: true, mode: 0o700 });
    const { context, shapes } = await this.#launch(this.#directory, proxy, place, screen);
    this.#key = JSON.stringify(proxy);
    this.#where = place;
    const { cookies } = await this.kept();
    for (const cookie of cookies) await context.addCookies([cookie]).catch(() => undefined);
    this.#context = context;
    this.#shapes = shapes;
    context.once("close", () => {
      if (this.#context === context) this.#left();
    });
  }

  #left() {
    this.#context = null;
    this.#shapes = null;
    this.#key = null;
    for (const tabs of [...this.#tabs]) tabs.lose();
  }

  async kept() {
    if (this.#kept) return this.#kept;
    let saved;
    try {
      saved = JSON.parse(await readFile(this.#file, "utf8"));
    } catch {}
    const entries = (value, holds) =>
      Object.fromEntries(
        Object.entries(isRecord(value) ? value : {}).filter(([, one]) => holds(one)),
      );
    this.#kept = {
      cookies: Array.isArray(saved?.cookies) ? saved.cookies.filter(isRecord) : EMPTY.cookies,
      tabs: entries(saved?.tabs, (tab) => WEB_PAGE.test(tab?.url) && isTime(tab.at)),
      sites: entries(saved?.sites, isTime),
    };
    return this.#kept;
  }

  async lastPage(name) {
    return (await this.kept()).tabs[name]?.url ?? null;
  }

  async pagesOf(task) {
    const { tabs } = await this.kept();
    return Object.entries(tabs)
      .filter(([name, tab]) => (tab.task ?? name) === task)
      .map(([name, { at }]) => ({ name, at }));
  }

  async remember({ name, task, url }, page, now = Date.now()) {
    const host = webHost(page);
    if (host === null) return;
    const at = new Date(now).toISOString();
    const tab = { url: url ?? page.url(), at, task };
    await this.#change((kept) => ({
      ...kept,
      tabs: { ...kept.tabs, [name]: tab },
      sites: this.#keepsVisits ? { ...kept.sites, [host]: at } : kept.sites,
    }));
  }

  async forget(gone) {
    await this.#change((kept) => ({
      ...kept,
      tabs: Object.fromEntries(
        Object.entries(kept.tabs).filter(([, { url }]) => !gone(new URL(url).hostname)),
      ),
      sites: Object.fromEntries(Object.entries(kept.sites).filter(([host]) => !gone(host))),
    }));
  }

  #change(update) {
    const changed = this.#changing.then(async () => {
      const kept = update(await this.kept());
      await this.#write(kept);
    });
    this.#changing = changed.catch(() => undefined);
    return changed;
  }

  async #write(kept) {
    const cookies =
      this.#keepsVisits && this.#context
        ? (await this.#context.cookies()).filter(({ expires }) => expires === -1)
        : kept.cookies;
    this.#kept = { ...kept, cookies };
    const draft = `${this.#file}.new`;
    await mkdir(path.dirname(this.#file), { recursive: true, mode: 0o700 });
    await writeFile(draft, JSON.stringify(this.#kept), { mode: 0o600 });
    await rename(draft, this.#file);
  }

  async close() {
    const context = this.#context;
    if (!context) return;
    await this.#change((kept) => kept).catch(() => undefined);
    this.#left();
    await context.close().catch(() => undefined);
  }

  async wipe() {
    const context = this.#context;
    this.#left();
    await context?.close().catch(() => undefined);
    await this.#changing;
    this.#kept = null;
    await rm(this.#file, { force: true });
    await rm(this.#directory, { recursive: true, force: true });
  }
}
