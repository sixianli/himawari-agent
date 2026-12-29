import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { noLine } from "./browser-proxy.mjs";

const WEB_PAGE = /^https?:/;
const BROWSER_PROCESS = /^\d+$/;
const EMPTY = { cookies: [], tabs: {}, sites: {}, refusals: {} };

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

async function killProgramOf(directory) {
  for (const pid of await readdir("/proc")) {
    if (!BROWSER_PROCESS.test(pid)) continue;
    const command = await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "");
    if (command.includes(`--user-data-dir=${directory}`) && !command.includes("--type="))
      process.kill(Number(pid), "SIGKILL");
  }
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

  lose(byItself = false) {
    for (const known of this.#heard.values())
      for (const { event, heard } of known) this.#context.off(event, heard);
    this.#heard.clear();
    this.#arrived.clear();
    this.#lost(byItself);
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
  #open = null;
  #entering = Promise.resolve();
  #where = null;
  #proxy = null;
  #tabs = new Map();
  #pulse = null;
  #kept = null;
  #changing = Promise.resolve();
  #letIn = new Map();

  constructor({ directory, file, launch }) {
    this.#directory = directory;
    this.#file = file;
    this.#launch = launch;
  }

  get directory() {
    return this.#directory;
  }

  get context() {
    return this.#open?.context ?? null;
  }

  get shapes() {
    return this.#open?.shapes ?? null;
  }

  async oneLine(host) {
    return this.#open ? this.#open.oneLine(host) : noLine();
  }

  enter(tabs, proxy, request, lost) {
    return this.#alone(() => this.#enter(tabs, proxy, request, lost));
  }

  #alone(work) {
    const done = this.#entering.then(work);
    this.#entering = done.catch(() => undefined);
    return done;
  }

  open({ screen, ...where } = {}) {
    return this.#alone(async () => {
      if (!this.#open) await this.start(where.locale ? where : undefined, screen);
      return this.context;
    });
  }

  async #enter(tabs, proxy, { place = this.#where, action, screen }, { lost, inUse }) {
    const moved = action === "open" && JSON.stringify(place) !== JSON.stringify(this.#where);
    const alone = [...this.#tabs.keys()].every(
      (other) => other === tabs || !this.#tabs.get(other)(),
    );
    if (this.#open && moved && alone) await this.#shut();
    if (!this.#open) await this.start(place, screen);
    if (proxy) this.#proxy = proxy;
    if (this.#proxy) this.#open.leadTo(this.#proxy);
    if (tabs && this.#tabs.has(tabs)) return tabs;
    const entered = new Tabs(this.context, (byItself) => {
      this.#tabs.delete(entered);
      lost(entered, byItself);
    });
    this.#tabs.set(entered, inUse);
    return entered;
  }

  async start(place = this.#where, screen) {
    await mkdir(this.#directory, { recursive: true, mode: 0o700 });
    const open = await this.#launch(this.#directory, place, screen);
    const { context } = open;
    this.#where = place;
    const { cookies } = await this.kept();
    for (const cookie of cookies) await context.addCookies([cookie]).catch(() => undefined);
    this.#open = open;
    context.once("close", () => {
      if (this.#open === open) this.#left(true);
    });
  }

  #left(byItself = false) {
    this.#open = null;
    this.#pulse = null;
    for (const tabs of [...this.#tabs.keys()]) tabs.lose(byItself);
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
      refusals: entries(saved?.refusals, isTime),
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
      sites: { ...kept.sites, [host]: at },
    }));
  }

  async refusedSince(site, since) {
    return Date.parse((await this.kept()).refusals[site]) >= since;
  }

  async noteAnswer(site, refused, keepMs, now = Date.now()) {
    const since = now - keepMs;
    const { [site]: known, ...others } = (await this.kept()).refusals;
    if (!refused) this.#letIn.set(site, now);
    const counts = refused && !(this.#letIn.get(site) >= since);
    if (!counts && known === undefined) return;
    const fresh = Object.entries(others).filter(([, at]) => Date.parse(at) >= since);
    const refusals = {
      ...Object.fromEntries(fresh),
      ...(counts ? { [site]: new Date(now).toISOString() } : {}),
    };
    await this.#change((kept) => ({ ...kept, refusals }));
  }

  async takeIn({ tabs, sites }) {
    await this.#change((kept) => ({
      ...kept,
      tabs: { ...tabs, ...kept.tabs },
      sites: { ...sites, ...kept.sites },
    }));
  }

  async forgetTabs(before) {
    const { tabs } = await this.kept();
    if (Object.values(tabs).every(({ at }) => Date.parse(at) >= before)) return;
    await this.#change((kept) => ({
      ...kept,
      tabs: Object.fromEntries(
        Object.entries(kept.tabs).filter(([, { at }]) => Date.parse(at) >= before),
      ),
    }));
  }

  async answers(ms) {
    const { context } = this;
    if (!context) return true;
    const asked = (async () => {
      this.#pulse ??= await context.browser().newBrowserCDPSession();
      await this.#pulse.send("Browser.getVersion");
      return true;
    })().catch(() => this.context !== context);
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    });
    return Promise.race([asked, late]).finally(() => clearTimeout(timer));
  }

  kill() {
    return killProgramOf(this.#directory);
  }

  async forget(gone) {
    await this.#change((kept) => ({
      ...kept,
      tabs: Object.fromEntries(
        Object.entries(kept.tabs).filter(([, { url }]) => !gone(new URL(url).hostname)),
      ),
      sites: Object.fromEntries(Object.entries(kept.sites).filter(([host]) => !gone(host))),
      refusals: Object.fromEntries(Object.entries(kept.refusals).filter(([host]) => !gone(host))),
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
    const cookies = this.#open
      ? (await this.#open.context.cookies()).filter(({ expires }) => expires === -1)
      : kept.cookies;
    this.#kept = { ...kept, cookies };
    const draft = `${this.#file}.new`;
    await mkdir(path.dirname(this.#file), { recursive: true, mode: 0o700 });
    await writeFile(draft, JSON.stringify(this.#kept), { mode: 0o600 });
    await rename(draft, this.#file);
  }

  close() {
    return this.#alone(() => this.#shut());
  }

  async #shut() {
    const { context } = this;
    if (!context) return;
    await this.#change((kept) => kept).catch(() => undefined);
    this.#left();
    await context.close().catch(() => undefined);
  }

  wipe() {
    return this.#alone(async () => {
      await this.#shut();
      this.#kept = null;
      await rm(this.#file, { force: true });
      await rm(this.#directory, { recursive: true, force: true });
    });
  }
}
