const REFUSED_STATUSES = new Set([403, 429, 451]);
const CHALLENGE_HEADER = "cf-mitigated";
const BLANK_URL = "about:blank";
const SAME_PAGE_MOVES = new Set(["sameDocument", "historySameDocument"]);
const NO_PICTURE = new Set(["idle", "opening", "unanswered", "failed"]);
export const REFUSED_LATELY = "lately";
const NOT_DRAWN = Number.POSITIVE_INFINITY;
const HALF_A_FRAME_MS = 8;
const UNSEEN = {
  loader: null,
  url: BLANK_URL,
  painted: false,
  loaded: false,
  drawnAt: NOT_DRAWN,
};
const PAINTS = new Set(["firstPaint", "firstContentfulPaint"]);
const FAILURES = [
  [/BROWSER_SITE_NOT_ALLOWED/, "not_allowed"],
  [/Timeout \d+ms exceeded/, "silent"],
  [/ERR_NAME_NOT_RESOLVED/, "no_such_site"],
  [/ERR_CERT_|ERR_SSL_/, "certificate"],
  [
    /ERR_CONNECTION_(RESET|CLOSED|REFUSED|ABORTED)|ERR_EMPTY_RESPONSE|ERR_HTTP2_|ERR_QUIC_/,
    "hung_up",
  ],
];

export function siteName(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function failureReason(error) {
  const words = `${error?.code ?? ""} ${error?.detail ?? error?.message ?? ""}`;
  return FAILURES.find(([pattern]) => pattern.test(words))?.[1] ?? "other";
}

function headerOf(headers, name) {
  const found = Object.keys(headers).find((key) => key.toLowerCase() === name);
  return found ? headers[found] : undefined;
}

const clockTime = (seconds) => Date.now() + seconds * 1000 - Number(process.hrtime.bigint()) / 1e6;

export class Sight {
  #pages = new Map();
  #answers = new Map();
  #lastStatus = null;
  #currentPage;
  #eventsOf;
  #driver;
  #shape;
  #himawariWaits = false;
  #changed;
  #drawable;
  #opening = null;
  #asked = null;
  #over = null;
  #asking = false;
  #slowMs = null;
  #settleMs = 0;
  #told = "";
  #lastSite = "";
  #openedMs = null;
  #last = { phase: "idle" };
  #timer = null;
  #waiting = new Set();

  constructor({ currentPage, driver, shape, changed, drawable, eventsOf }) {
    this.#eventsOf = eventsOf;
    this.#currentPage = currentPage;
    this.#driver = driver;
    this.#shape = shape;
    this.#changed = changed;
    this.#drawable = drawable;
  }

  follow(page) {
    const view = { doc: UNSEEN, next: null, since: Date.now() };
    this.#pages.set(page, view);
    page.once("close", () => {
      this.#pages.delete(page);
      this.look();
    });
    view.listening = this.#listen(page, view).catch(() => undefined);
    this.look();
  }

  listens(page) {
    return this.#pages.get(page)?.listening ?? Promise.resolve();
  }

  async #listen(page, view) {
    const events = this.#eventsOf(page);
    const channel = await page.context().newCDPSession(page);
    const mainFrame = (await channel.send("Page.getFrameTree")).frameTree.frame;
    const isMain = (frameId) => frameId === mainFrame.id;
    const arrive = (loader) => {
      if (view.doc.loader === loader) return;
      const next = view.next?.loader === loader ? view.next : null;
      const stays = this.#visible(view.doc) ? view.doc.url : view.doc.stays;
      view.doc = { ...UNSEEN, loader, url: next?.url ?? page.url(), readyAt: Date.now(), stays };
      view.since = next?.at ?? Date.now();
      if (next) view.next = null;
    };
    arrive(mainFrame.loaderId);
    events.on("Page.frameStartedNavigating", ({ frameId, url, loaderId, navigationType }) => {
      if (!isMain(frameId) || SAME_PAGE_MOVES.has(navigationType)) return;
      view.next = { loader: loaderId, url, at: Date.now() };
      this.#lastStatus = null;
      this.look();
    });
    events.on("Page.frameStoppedLoading", ({ frameId }) => {
      if (!isMain(frameId)) return;
      view.next = null;
      this.look();
    });
    events.on("Page.frameNavigated", ({ frame }) => {
      if (!isMain(frame.id)) return;
      arrive(frame.loaderId);
      view.doc.url = frame.unreachableUrl ?? frame.url;
      view.doc.unreachable = Boolean(frame.unreachableUrl);
      this.look();
    });
    const lived = ({ frameId, loaderId, name, timestamp }) => {
      if (!isMain(frameId)) return;
      arrive(loaderId);
      const { doc } = view;
      if (PAINTS.has(name)) doc.drawnAt = Math.min(doc.drawnAt, clockTime(timestamp));
      if (name === "firstContentfulPaint") doc.painted = true;
      if (name === "load") {
        doc.loaded = true;
        doc.readyAt = Date.now();
      }
      this.look();
    };
    events.on("Page.lifecycleEvent", lived);
    events.on("Network.responseReceived", ({ frameId, loaderId, type, response }) => {
      if (type !== "Document" || !isMain(frameId)) return;
      for (const loader of this.#answers.keys())
        if (loader !== view.doc.loader) this.#answers.delete(loader);
      this.#answers.set(loaderId, {
        status: response.status,
        challenged: headerOf(response.headers, CHALLENGE_HEADER) === "challenge",
      });
      this.#lastStatus = response.status;
      this.look();
    });
    channel.on("Page.lifecycleEvent", lived);
    await channel.send("Page.setLifecycleEventsEnabled", { enabled: true });
    await channel.detach();
    this.look();
  }

  open({ url, slowAfterMs, settleMs }) {
    this.#slowMs = slowAfterMs;
    this.#settleMs = settleMs;
    this.#over = null;
    this.#asking = false;
    this.#lastStatus = null;
    const doc = this.#view()?.doc ?? UNSEEN;
    this.#opening = { site: siteName(url), url, at: Date.now(), attempt: 1, left: doc.loader };
    this.look();
  }

  openAgain() {
    this.#opening = { ...this.#opening, attempt: this.#opening.attempt + 1 };
    this.look();
  }

  opened() {
    if (this.#opening) this.#asked = { url: this.#opening.url, loader: this.document };
    this.#opening = null;
    this.look();
  }

  giveUp(phase, why) {
    if (!this.#opening) return;
    const { site, url, at, attempt } = this.#opening;
    const loader = this.document;
    this.#opening = null;
    const ended = phase === "failed" ? this.#notOpened(why) : { phase, ...(why ? { why } : {}) };
    this.#over = { ...ended, site, url, attempt, ms: Date.now() - at, loader };
    this.look();
  }

  stopped() {
    this.#opening = null;
    this.#asking = false;
    this.#over = { phase: "failed", site: this.#lastSite, why: "stopped", loader: null };
    this.look();
  }

  get asking() {
    return this.#asking;
  }

  askOwner(asking) {
    this.#asking = asking;
    this.look();
  }

  holdHimawari(waits) {
    this.#himawariWaits = waits;
    this.look();
  }

  shows(page) {
    const view = this.#pages.get(page);
    return Boolean(view) && view.doc.loader !== this.#opening?.left && this.#visible(view.doc);
  }

  get picture() {
    const { phase, why, quiet } = this.#facts();
    return !quiet && !NO_PICTURE.has(phase) && why !== REFUSED_LATELY;
  }

  get showsAnotherPage() {
    const { stays, url } = this.#view()?.doc ?? UNSEEN;
    return stays !== undefined && stays !== url && !this.picture;
  }

  get address() {
    const { phase, url } = this.#facts();
    if (url) return url;
    const asked = this.#opening ?? (this.#asked?.loader === this.document ? this.#asked : null);
    if (phase === "refused" && asked) return asked.url;
    const at = this.#currentPage()?.url() ?? BLANK_URL;
    return at === BLANK_URL ? null : at;
  }

  get document() {
    return this.#view()?.doc.loader ?? null;
  }

  drew({ drawnAt, asked, answeredAt }) {
    const doc = this.#view()?.doc ?? UNSEEN;
    if (doc === UNSEEN) return true;
    if (asked && doc.drawnAt === NOT_DRAWN && drawnAt >= doc.readyAt) {
      doc.drawnAt = answeredAt + HALF_A_FRAME_MS;
      return true;
    }
    return drawnAt >= doc.drawnAt - HALF_A_FRAME_MS;
  }

  until(check, ms) {
    if (check()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const look = () => {
        if (check()) done(true);
      };
      const done = (met) => {
        clearTimeout(timer);
        this.#waiting.delete(look);
        resolve(met);
      };
      const timer = setTimeout(() => done(false), ms);
      this.#waiting.add(look);
    });
  }

  report() {
    const { at, quiet: _quiet, url: _url, loading, ...facts } = this.#facts();
    const now = Date.now();
    return {
      ...facts,
      ...(at === undefined ? {} : { ms: now - at }),
      ...(loading ? { loading: { site: loading.site, ms: now - loading.at } } : {}),
      ...(this.#openedMs === null ? {} : { openedMs: this.#openedMs }),
      ...(this.#slowMs === null ? {} : { slowMs: this.#slowMs }),
      ...this.#hands(),
    };
  }

  look() {
    for (const look of [...this.#waiting]) look();
    clearTimeout(this.#timer);
    const facts = this.#facts();
    const early = facts.quiet ? (facts.at ?? facts.loading.at) + this.#settleMs - Date.now() : 0;
    if (early > 0) {
      this.#timer = setTimeout(() => this.look(), early);
      this.#timer.unref?.();
      return;
    }
    const telling = JSON.stringify([facts, this.#hands()]);
    if (telling === this.#told) {
      if (this.picture) this.#drawable();
      return;
    }
    this.#told = telling;
    const before = this.#last.phase;
    if (before === "opening" && facts.phase !== "opening")
      this.#openedMs = Date.now() - this.#last.at;
    if (facts.phase === "opening") this.#openedMs = null;
    this.#last = facts;
    this.#lastSite = facts.site || this.#lastSite;
    this.#changed(this.report(), before);
  }

  #hands() {
    return {
      driver: this.#driver(),
      shape: this.#shape(),
      ...(this.#himawariWaits ? { himawariWaits: true } : {}),
    };
  }

  #view() {
    const page = this.#currentPage();
    return page ? this.#pages.get(page) : undefined;
  }

  #notOpened(why) {
    if (REFUSED_STATUSES.has(this.#lastStatus))
      return { phase: "refused", status: this.#lastStatus };
    return { phase: "failed", ...(why ? { why } : {}) };
  }

  #visible(doc) {
    return doc.painted || (doc.loaded && doc.url !== BLANK_URL);
  }

  #facts() {
    const view = this.#view();
    const doc = view?.doc ?? UNSEEN;
    const visible = this.#visible(doc);
    if (this.#over && !(visible && doc.loader !== this.#over.loader && !doc.unreachable)) {
      const { loader: _loader, ...over } = this.#over;
      return over;
    }
    if (this.#opening && !(visible && doc.loader !== this.#opening.left)) {
      const { site, url, at, attempt } = this.#opening;
      return { phase: "opening", site, url, at, attempt };
    }
    if (!view) return { phase: "idle" };
    const next = view.next ? { site: siteName(view.next.url), at: view.next.at } : null;
    if (!visible) {
      if (doc.url === BLANK_URL && !next) return { phase: "idle" };
      const url = view.next?.url ?? doc.url;
      const site = siteName(url);
      const at = next?.at ?? view.since;
      if (doc.stays !== undefined)
        return { phase: "shown", site: siteName(doc.stays), loading: { site, at }, quiet: true };
      return { phase: "opening", site, url, at, attempt: 1, quiet: true };
    }
    const site = siteName(doc.url);
    if (doc.unreachable) return { ...this.#notOpened("other"), site };
    const answer = this.#answers.get(doc.loader);
    const loading = next ? { loading: { site: next.site, at: next.at } } : {};
    if (this.#asking || answer?.challenged) return { phase: "needs_you", site, ...loading };
    if (REFUSED_STATUSES.has(answer?.status))
      return { phase: "refused", site, status: answer.status, ...loading };
    return { phase: "shown", site, ...loading };
  }
}
