import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { openSync } from "node:fs";
import { appendFile, mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { freemem, totalmem } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  dragsOnlyByMouse,
  EdgeSwipe,
  fingerOn,
  MOUSE_TAKES_OVER_AFTER,
  mouseOn,
} from "./browser-hand.mjs";
import { within as answeredWithin, Inbox, PAGE_SILENT_MS, Turn } from "./browser-inbox.mjs";
import { carryDatabases, leftOver, moveIn } from "./browser-move.mjs";
import { OneSend } from "./browser-one-send.mjs";
import {
  describedIn,
  describeVaultTarget,
  elementAt,
  feelAfresh,
  feltWithin,
  focusedRef,
  hiddenOnPage,
  hideValue,
  holdPickers,
  hrefOf,
  insideFrame,
  isPlainLink,
  movedByNow,
  offsetAround,
  onceDrawn,
  onElement,
  outFromUnder,
  paymentTarget,
  pickerOf,
  pointedWithin,
  pressedAfterLifting,
  releasePickers,
  scrolledBy,
  scrollsAlong,
  scrollsThePage,
  seenPart,
  snapshotScript,
  takesOneCharacter,
  textWindow,
  watchPointer,
} from "./browser-page-scripts.mjs";
import {
  paymentOn,
  refsOfButton,
  samePayment,
  timesQuoted,
  wordsOnPage,
  wordsSeen,
} from "./browser-payment.mjs";
import { Flight, MOVING_SCALE, Picture } from "./browser-picture.mjs";
import { BrowserPlace, webHost } from "./browser-place.mjs";
import { beforeEachTry, chromium, ownSessionOf } from "./browser-playwright.mjs";
import { openWayOut } from "./browser-proxy.mjs";
import { agentsOf, DESKTOP, deskFor, isShape, Shapes, touched } from "./browser-shape.mjs";
import { failureReason, REFUSED_LATELY, Sight, siteName } from "./browser-sight.mjs";
import {
  cookieApplies,
  cookieDomain,
  HOST_PATTERN,
  OwnerVisit,
  SignIns,
  underDomain,
} from "./browser-sign-in.mjs";

const ACTIONS = new Set([
  "open",
  "read",
  "click",
  "type",
  "fill",
  "press",
  "back",
  "screenshot",
  "status",
  "close",
  "hand_back",
  "ask_owner",
  "vault_check",
  "vault_fill",
  "sites",
  "tabs",
  "warm",
  "sign_out",
  "download",
  "upload",
  "pay_check",
  "pay",
]);
const PAY_ACTIONS = new Set(["pay_check", "pay"]);
const SITE_ACTIONS = new Set(["sites", "sign_out"]);
const TABLESS_ACTIONS = new Set([...SITE_ACTIONS, "warm", "tabs"]);
const LEAVING_ACTIONS = new Set(["open", "back"]);
const UNBROKEN_ACTIONS = new Set(["vault_check", "vault_fill"]);
const SITE_STORAGE_TYPES =
  "cookies,local_storage,indexeddb,file_systems,service_workers,cache_storage";
const VAULT_FIELDS = ["username", "password", "password_again", "code"];
const PASSWORD_FIELDS = new Set(["password", "password_again"]);
const HIDDEN_ATTRIBUTE = "data-himawari-hidden";
const SECRET_PART = /^(?=.*\d)[^/]{8,}$|^[^/]{16,}$/u;
const SECRET_ANSWER_CHARACTERS = 6;
const VAULT_VALUE_LIMIT = 4096;
const TEXT_INPUT_TYPES = new Set(["", "text", "email", "tel", "number", "search", "url"]);
const HIDDEN_MARK = "[hidden]";
const REF_ATTRIBUTE = "data-himawari-ref";
const REF_PATTERN = /^(?:f([1-9][0-9]{0,2}))?e([1-9][0-9]{0,5})$/;
const POP_UP_REFS = { yes: "d1", no: "d2", words: "d3" };
const POP_UP_LABEL_LIMIT = 120;
const POP_UP_NOTICE_LIMIT = 8;
const DOWNLOADS_FOLDER = "himawari-downloads";
const ATTACH_WITHIN_MS = 5_000;
const ATTACH_AGAIN_MS = 50;
const DRAWN_WITHIN_MS = 2_000;
const FELT_WITHIN_MS = 100;
const PRESSES_AGAIN = 3;
const MOUSE_PUT_RIGHT = 8;
const FELT_ASIDE = 4;
const FINGER_DRAGS_AFTER = 15;
const DOWNLOAD_LOOK_MS = 100;
const DOWNLOAD_ID_PATTERN = /^w[1-9][0-9]{0,5}$/;
const UPLOADS_FOLDER = "himawari-uploads";
const UPLOAD_ID_PATTERN = /^[a-f0-9]{32}$/;
const PAGE_CONTENT_TYPES = new Set(["document", "script", "stylesheet", "xhr", "fetch"]);
const SHOWN_SCRIPT = `!!document.body && (document.body.innerText.trim() !== "" || [...document.body.querySelectorAll("a, button, canvas, embed, iframe, img, input, object, svg, video")].some((part) => part.checkVisibility() && part.getBoundingClientRect().width > 1 && part.getBoundingClientRect().height > 1))`;
const shownOnceIdle = (timeout) =>
  `new Promise((idle) => requestIdleCallback(idle, { timeout: ${timeout} })).then(() => ${SHOWN_SCRIPT})`;
const EGRESS_DENIED_HEADER = "x-himawari-egress-error";
const KEY_PATTERN = /^[A-Za-z0-9+]{1,40}$/;
const SESSION_PATTERN = /^[0-9a-f]{16,64}$/;
const SHARED_SESSION = "owner";
const RUN_ID_LIMIT = 256;
const DISPLACED_RUNS_LIMIT = 1000;
const IDLE_TAB_MS = 15 * 60 * 1000;
const TEND_MS = 10_000;
const PULSE_MS = 10_000;
const LOW_MEMORY_SHARE = 0.15;
const COME_BACK_AGAIN_MS = 60_000;
const DAEMON_START_MS = 10_000;
const LIVE_SIZE_RANGE = [64, 4096];
const LIVE_TEXT_LIMIT = 4096;
const LASTING_REFUSALS = new Set([403, 451]);
const LIVE_PRESS_PHASES = new Set(["down", "move", "up"]);
const LIVE_SPOT_TIMEOUT_MS = 2000;
const LIVE_SPOT_AGAIN_MS = 250;
const LIVE_SPOT_WITHIN_MS = 20_000;
const LIVE_STUCK_MS = 3_000;
const LIVE_ANSWER_TIMEOUT_MS = 5000;
const LIVE_ANSWER_LIMIT = 4096;
const LIVE_FILES_LIMIT = 100;
const LIVE_ASK_PATTERN = /^[a-f0-9-]{36}$/;
const LIVE_FOCUS_SCRIPT = `(() => {
  const element = document.activeElement;
  const view = (${seenPart})();
  const editable = !!element && (element.isContentEditable || (element.tagName === "INPUT" && !["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"].includes(element.type)) || element.tagName === "TEXTAREA");
  if (!editable) return { editable: false, view };
  const box = element.getBoundingClientRect();
  return { editable: true, view, box: { x: box.x, y: box.y, width: box.width, height: box.height } };
})()`;
const LIVE_KEYS = new Set([
  "Enter",
  "Backspace",
  "Tab",
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);
const LIVE_MESSAGE_LIMIT = 64 * 1024;
const LIVE_CONTROL_RANGE_MS = [1000, 3_600_000];
const BLOCKED_ERRORS = [
  "net::ERR_TUNNEL_CONNECTION_FAILED",
  "net::ERR_PROXY_CONNECTION_FAILED",
  "net::ERR_PROXY_AUTH_UNSUPPORTED",
];

const INTERRUPTED_ERRORS = ["net::ERR_ABORTED", "is interrupted by another navigation"];

const DOWNLOAD_ERRORS = ["Download is starting", "net::ERR_ABORTED"];

const REQUEST_SUMMARY_LIMIT = 8;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function frameOf(request) {
  try {
    return request.frame();
  } catch {
    return null;
  }
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return "?";
  }
}

async function within(promise, ms, late) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(late), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function titleOf(page, request) {
  return within(
    page.title().catch(() => ""),
    request.actionTimeoutMs,
    "",
  );
}

class Navigations {
  #open = new Map();
  #waiting = new Set();
  #arrivals = [];
  #begun = [];
  #tabs = new Map();
  #sentForms = new WeakSet();

  constructor(context) {
    context.on("request", (request) => {
      if (!request.isNavigationRequest()) return;
      const frame = frameOf(request);
      if (frame && request.method() === "GET") this.#sentForms.delete(frame);
      else if (frame) this.#sentForms.add(frame);
      const from = request.redirectedFrom();
      const entry = { request, at: Date.now(), status: null, finished: false };
      const earlier = from ? this.#begun.findIndex((known) => known.request === from) : -1;
      if (from) this.#open.delete(from);
      if (earlier >= 0) this.#begun[earlier] = entry;
      else this.#begun.push(entry);
      this.#open.set(request, entry);
      this.look();
    });
    context.on("response", (response) => {
      const entry = this.#open.get(response.request());
      if (entry) entry.status = response.status();
    });
    context.on("requestfinished", (request) => {
      const entry = this.#open.get(request);
      if (!entry || REDIRECT_STATUSES.has(entry.status)) return;
      entry.finished = true;
      if (frameOf(request)) this.#close(request);
    });
    context.on("requestfailed", (request) => this.#close(request));
  }

  follow(page) {
    this.watchTabs(page);
    page.on("framenavigated", (frame) => {
      for (const [request, entry] of [...this.#open])
        if (entry.status !== null && frameOf(request) === frame) this.#close(request);
    });
    page.on("close", () => {
      this.#tabs.delete(page);
      for (const request of [...this.#open.keys()])
        if (frameOf(request)?.page() === page) this.#close(request);
      this.look();
    });
    for (const [request, entry] of [...this.#open])
      if (frameOf(request) === page.mainFrame() && (entry.finished || page.url() === request.url()))
        this.#close(request);
    this.#arrivals.push(Date.now());
    this.look();
  }

  startOver() {
    this.#begun = [];
  }

  cameFromSentForm(page) {
    return this.#sentForms.has(page.mainFrame());
  }

  begun(frame) {
    return this.#begun.filter(({ request }) => frameOf(request) === frame);
  }

  arrivedSince(at) {
    return this.#arrivals.some((arrival) => arrival >= at);
  }

  of(frame) {
    return [...this.#open].filter(([request]) => frameOf(request) === frame);
  }

  newTabsSince(at) {
    return [...this.#open].filter(([request, entry]) => entry.at >= at && !frameOf(request));
  }

  describe(entries) {
    return entries
      .map(
        ([request, entry]) =>
          `${hostOf(request.url())} ${entry.status === null ? "no response" : `status ${entry.status}`} after ${Date.now() - entry.at}ms`,
      )
      .join("; ");
  }

  watchTabs(page) {
    const asked = [];
    ownSessionOf(page).on("Page.windowOpen", () => asked.push(Date.now()));
    this.#tabs.set(page, { asked });
  }

  tabAskedSince(page, at) {
    return (this.#tabs.get(page)?.asked ?? []).some((asked) => asked >= at);
  }

  until(check, ms) {
    if (check()) return Promise.resolve(true);
    let look;
    const met = new Promise((resolve) => {
      look = () => {
        if (check()) resolve(true);
      };
      this.#waiting.add(look);
    });
    return within(met, ms, false).finally(() => this.#waiting.delete(look));
  }

  #close(request) {
    if (this.#open.delete(request)) this.look();
  }

  look() {
    for (const look of [...this.#waiting]) look();
  }
}

class Loading {
  #open = new Map();
  #pending = new Set();
  #lastAsked = new WeakMap();
  #lastMoved = new WeakMap();
  #answered = new WeakMap();
  #changed;

  constructor(context, changed) {
    this.#changed = changed;
    context.on("request", (request) => {
      const now = Date.now();
      this.#pending.add(request);
      this.#moved(request, now);
      if (!PAGE_CONTENT_TYPES.has(request.resourceType())) return;
      this.#open.set(request, now);
      const page = frameOf(request)?.page();
      if (page) this.#lastAsked.set(page, now);
    });
    context.on("response", (response) => {
      const request = response.request();
      this.#moved(request, Date.now());
      const frame = request.isNavigationRequest() ? frameOf(request) : null;
      if (frame) this.#answered.set(frame, request);
    });
    for (const over of ["requestfinished", "requestfailed"])
      context.on(over, (request) => {
        this.#pending.delete(request);
        this.#moved(request, Date.now());
        if (this.#open.delete(request)) this.#changed();
      });
    context.on("requestfailed", (request) => {
      const frame = frameOf(request);
      if (frame && this.#answered.get(frame) === request) this.#answered.delete(frame);
    });
  }

  follow(page) {
    page.on("framedetached", (frame) => this.#leave(frame, null));
    page.on("framenavigated", (frame) => {
      const arrived = this.#answered.get(frame);
      if (!arrived) return;
      this.#answered.delete(frame);
      this.#leave(frame, arrived);
    });
  }

  #leave(frame, arrived) {
    for (const request of [...this.#pending]) {
      if (request === arrived || frameOf(request) !== frame) continue;
      this.#pending.delete(request);
      this.#open.delete(request);
    }
    this.#changed();
  }

  #moved(request, at) {
    const page = frameOf(request)?.page();
    if (page) this.#lastMoved.set(page, at);
  }

  movedAt(page) {
    return this.#lastMoved.get(page) ?? 0;
  }

  pendingOf(page) {
    return [...this.#pending].filter((request) => frameOf(request)?.page() === page);
  }

  askedNothingSince(page, at) {
    return (this.#lastAsked.get(page) ?? 0) < at;
  }

  since(page, at) {
    return [...this.#open]
      .filter(([request, started]) => started >= at && frameOf(request)?.page() === page)
      .map(([request]) => request);
  }

  anyOf(requests) {
    return requests.some((request) => this.#open.has(request));
  }
}

function describeStillLoading(pending) {
  const waiting = pending
    .slice(0, REQUEST_SUMMARY_LIMIT)
    .map((request) => `${hostOf(request.url())} ${request.resourceType()}`);
  const waitingFor = waiting.length > 0 ? ` (waiting for ${waiting.join(", ")})` : "";
  return `[this page has not finished loading${waitingFor}; below is what it shows so far, read it again for more]`;
}

function oneLine(words) {
  return words.replace(/\s+/g, " ").trim();
}

function popUpLabel(words) {
  const label = oneLine(words).replaceAll("[", "(").replaceAll("]", ")").replaceAll('"', "'");
  return label.length > POP_UP_LABEL_LIMIT ? `${label.slice(0, POP_UP_LABEL_LIMIT)}…` : label;
}

class PopUps {
  #asking = [];
  #notices = [];
  #waiting = new Set();

  constructor(context, controller) {
    context.on("dialog", (dialog) => {
      const type = dialog.type();
      const asks = type === "confirm" || type === "prompt";
      const user = controller();
      if (user ? user.answers && type !== "beforeunload" : asks) {
        this.#asking.push({ dialog, page: dialog.page(), typed: dialog.defaultValue() });
        user?.askPopUp();
        const waiting = [...this.#waiting];
        this.#waiting.clear();
        for (const resolve of waiting) resolve(true);
        return;
      }
      if (type !== "beforeunload")
        this.#note(dialog, asks ? "answered Cancel while the user was in control" : "closed");
      void (asks ? dialog.dismiss() : dialog.accept()).catch(() => undefined);
    });
  }

  get open() {
    this.#asking = this.#asking.filter(({ page }) => !page?.isClosed());
    return this.#asking[0] ?? null;
  }

  opened() {
    if (this.open) return { met: Promise.resolve(true), stop: () => undefined };
    let resolve;
    const met = new Promise((done) => {
      resolve = done;
    });
    this.#waiting.add(resolve);
    return { met, stop: () => this.#waiting.delete(resolve) };
  }

  async answer(yes, asked = this.open) {
    this.#asking = this.#asking.filter((other) => other !== asked);
    const { dialog, typed } = asked;
    if (!yes) await dialog.dismiss();
    else await (dialog.type() === "prompt" ? dialog.accept(typed) : dialog.accept());
  }

  async leave(why) {
    while (this.open) {
      this.#note(this.open.dialog, why);
      await this.answer(false).catch(() => undefined);
    }
  }

  async forHimawari() {
    for (const asked of this.#asking.filter(({ dialog }) => dialog.type() === "alert")) {
      this.#note(asked.dialog, "closed");
      await this.answer(true, asked).catch(() => undefined);
    }
  }

  describe() {
    const { dialog, typed } = this.open;
    const label = popUpLabel(dialog.message());
    const { yes, no, words } = POP_UP_REFS;
    const box =
      dialog.type() === "prompt" ? `[${words} textbox "${label}" (value "${typed}")] ` : "";
    return [
      `pop-up ${dialog.type()} from ${hostOf(this.open.page?.url() ?? "")}: ${dialog.message()}`,
      `${box}[${yes} button "OK: ${label}"] [${no} button "Cancel: ${label}"]`,
    ].join("\n");
  }

  takeNotices() {
    const notices = this.#notices;
    this.#notices = [];
    return notices;
  }

  #note(dialog, what) {
    this.#notices.push(`pop-up ${dialog.type()} (${what}): ${dialog.message()}`);
    this.#notices = this.#notices.slice(-POP_UP_NOTICE_LIMIT);
  }
}

async function folderBytes(folder) {
  const names = await readdir(folder).catch(() => []);
  const sizes = await Promise.all(
    names.map((name) =>
      stat(path.join(folder, name)).then(
        ({ size }) => size,
        () => 0,
      ),
    ),
  );
  return sizes.reduce((total, size) => total + size, 0);
}

class Downloads {
  #files = new Map();
  #folder;
  #changed;
  #count = 0;

  constructor(folder, changed) {
    this.#folder = folder;
    this.#changed = changed;
  }

  follow(page) {
    page.on("download", (download) => {
      this.#count += 1;
      const file = {
        id: `w${this.#count}`,
        name: download.suggestedFilename(),
        at: Date.now(),
        download,
        path: null,
        bytes: 0,
        problem: null,
        told: false,
      };
      this.#files.set(file.id, file);
      file.arriving = download
        .path()
        .then(async (saved) => {
          file.bytes = (await stat(saved)).size;
          file.path = saved;
        })
        .catch(() => {
          file.problem ??= "failed";
        })
        .finally(this.#changed);
      this.#changed();
    });
  }

  since(at) {
    return [...this.#files.values()].some((file) => file.at >= at);
  }

  async settle(limitBytes, ms) {
    const giveUpAt = Date.now() + ms;
    for (;;) {
      const going = [...this.#files.values()].filter((file) => !file.path && !file.problem);
      if (going.length === 0) return;
      const late = Date.now() >= giveUpAt;
      const problem =
        (await folderBytes(this.#folder)) > limitBytes ? "too large" : late ? "not finished" : null;
      if (!problem) {
        await within(Promise.all(going.map(({ arriving }) => arriving)), DOWNLOAD_LOOK_MS);
        continue;
      }
      for (const file of going) {
        file.problem = problem;
        await file.download.cancel().catch(() => undefined);
      }
    }
  }

  async forgetTold() {
    for (const file of [...this.#files.values()]) if (file.told) await this.#drop(file);
  }

  async tell(limitBytes) {
    const news = [...this.#files.values()].filter(
      (file) => !file.told && (file.path || file.problem),
    );
    for (const file of news) {
      file.told = true;
      if (!file.problem && file.bytes > limitBytes) file.problem = "too large";
      if (file.problem) await this.#drop(file);
    }
    return news.map(({ id, name, bytes, problem }) =>
      problem ? { name, problem } : { id, name, bytes },
    );
  }

  async read(id, offset, length) {
    const file = this.#files.get(id);
    if (!file?.path) throw new BrowserError("BROWSER_DOWNLOAD_UNKNOWN", id);
    const handle = await open(file.path, "r");
    let data;
    try {
      const buffer = Buffer.alloc(Math.min(length, Math.max(0, file.bytes - offset)));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      data = buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
    if (offset + data.length >= file.bytes) await this.#drop(file);
    return { ok: true, data: data.toString("base64"), bytes: file.bytes };
  }

  async #drop(file) {
    this.#files.delete(file.id);
    await file.download.delete().catch(() => undefined);
  }
}

class Uploads {
  #files = new Map();
  #folder;

  constructor(folder) {
    this.#folder = folder;
  }

  async take({ id, name, offset, data }) {
    const file = path.join(this.#folder, id, name);
    if (offset === 0) {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, Buffer.from(data, "base64"), { mode: 0o600 });
    } else if (this.#files.get(id) !== file || (await stat(file)).size !== offset)
      throw new BrowserError("BROWSER_UPLOAD_UNKNOWN", id);
    else await appendFile(file, Buffer.from(data, "base64"));
    this.#files.set(id, file);
    return { ok: true, bytes: (await stat(file)).size };
  }

  pathFor(id, page) {
    const file = this.#files.get(id);
    if (!file) throw new BrowserError("BROWSER_UPLOAD_UNKNOWN", id);
    page.once("close", () => {
      this.#files.delete(id);
      void rm(path.dirname(file), { recursive: true, force: true }).catch(() => undefined);
    });
    return file;
  }

  async drop(id) {
    this.#files.delete(id);
    await rm(path.join(this.#folder, id), { recursive: true, force: true }).catch(() => undefined);
  }
}

async function keepChromiumOutOfTheWay(directory) {
  const file = path.join(directory, "Default", "Preferences");
  let preferences = {};
  try {
    preferences = JSON.parse(await readFile(file, "utf8"));
  } catch {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  }
  const wanted = {
    ...preferences,
    plugins: { ...preferences.plugins, always_open_pdf_externally: true },
    profile: { ...preferences.profile, password_manager_leak_detection: false },
  };
  if (isDeepStrictEqual(wanted, preferences)) return;
  await writeFile(file, JSON.stringify(wanted), { mode: 0o600 });
}

function watchRequests(context) {
  const started = Date.now();
  const requests = new Map();
  const onRequest = (request) =>
    requests.set(request, {
      host: hostOf(request.url()),
      type: request.resourceType(),
      at: Date.now() - started,
      state: "no response",
    });
  const onResponse = (response) => {
    const entry = requests.get(response.request());
    if (entry) entry.state = `status ${response.status()}`;
  };
  const onFinished = (request) => {
    const entry = requests.get(request);
    if (entry) entry.done = true;
  };
  const onFailed = (request) => {
    const entry = requests.get(request);
    if (!entry) return;
    entry.done = true;
    entry.state = request.failure()?.errorText ?? "failed";
  };
  context?.on("request", onRequest);
  context?.on("response", onResponse);
  context?.on("requestfinished", onFinished);
  context?.on("requestfailed", onFailed);
  return {
    stop() {
      context?.off("request", onRequest);
      context?.off("response", onResponse);
      context?.off("requestfinished", onFinished);
      context?.off("requestfailed", onFailed);
    },
    summary() {
      const all = [...requests.values()];
      const open = all.filter((entry) => !entry.done || entry.state.startsWith("net::"));
      const shown = open
        .slice(0, REQUEST_SUMMARY_LIMIT)
        .map((entry) => `${entry.host} ${entry.type} ${entry.state} from ${entry.at}ms`);
      return ` (requests ${all.length}, unfinished or failed ${open.length}${shown.length ? `: ${shown.join("; ")}` : ""})`;
    },
  };
}

function trace(event, fields = {}) {
  process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), event, ...fields })}\n`);
}

const NOTED_WHEN_DONE = new Set(["control", "frame", "shape", "tap", "down", "up"]);

export async function traceTouch({ type, phase }, work, { stuckAfterMs, tell = trace }) {
  const started = Date.now();
  const action = phase ? `${type}.${phase}` : type;
  const note = (step, more) =>
    tell("live.touch", { action, step, ms: Date.now() - started, ...more });
  const stuck = setTimeout(() => note("stuck"), stuckAfterMs);
  try {
    await work();
    if (NOTED_WHEN_DONE.has(phase ?? type)) note("done");
  } catch (error) {
    note("failed", { code: error?.code ?? /\((\w+\.\w+)\)/u.exec(error?.message)?.[1] ?? "" });
    throw error;
  } finally {
    clearTimeout(stuck);
  }
}

async function timed(step, work) {
  const started = Date.now();
  try {
    return await work();
  } finally {
    trace("step", { step, ms: Date.now() - started });
  }
}

function browserHome() {
  const home = process.env["HOME"];
  if (!home || !path.isAbsolute(home)) throw new BrowserError("BROWSER_HOME_UNAVAILABLE");
  return path.join(home, ".himawari", "browser");
}

function paths() {
  const root = browserHome();
  return {
    root,
    profile: path.join(root, "profile"),
    pages: path.join(root, "owner-pages.json"),
    ownProfile: path.join(root, "himawari"),
    ownPages: path.join(root, "himawari-pages.json"),
    publicProfile: path.join(root, "public-kept"),
    publicKept: path.join(root, "public-kept.json"),
    throwaways: path.join(root, "public"),
    socket: path.join(root, "control.sock"),
    signIns: path.join(root, "signed-in.json"),
    log: path.join(root, "daemon.log"),
  };
}

class BrowserError extends Error {
  constructor(code, detail) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

const didNotOpen = (page) => page.url().startsWith("chrome-error:");

class NothingShown extends BrowserError {
  constructor(detail) {
    super("BROWSER_NAVIGATION_FAILED", detail);
  }
}

function proxyFromEnvironment(environment) {
  const raw = environment["HTTPS_PROXY"] || environment["https_proxy"] || environment["HTTP_PROXY"];
  if (!raw) return null;
  const url = new URL(raw);
  if (url.protocol !== "http:") throw new BrowserError("BROWSER_PROXY_UNSUPPORTED");
  const user = decodeURIComponent(url.username);
  const secret = decodeURIComponent(url.password);
  return {
    server: `${url.protocol}//${url.host}`,
    ...(user ? { username: user } : {}),
    ...(secret ? { password: secret } : {}),
  };
}

function isPlace(place) {
  if (typeof place?.locale !== "string" || typeof place.timeZone !== "string") return false;
  if (place.screen !== undefined && !isShape(place.screen)) return false;
  try {
    new Intl.DateTimeFormat(place.locale, { timeZone: place.timeZone });
    return true;
  } catch {
    return false;
  }
}

const launchAt = (place) => ({
  env: {
    ...process.env,
    LC_CTYPE: "C.UTF-8",
    ...(place ? { LANGUAGE: place.locale, TZ: place.timeZone } : {}),
  },
  args: [
    "--disable-auto-reload",
    `--force-device-scale-factor=${MOVING_SCALE}`,
    ...(place ? [`--accept-lang=${place.locale}`] : []),
  ],
});

const isFileName = (name) =>
  typeof name === "string" && name !== "" && !/[/\0]/.test(name) && ![".", ".."].includes(name);

const isRef = (ref) => REF_PATTERN.test(String(ref));

const isShown = (ref) => isRef(ref) || Object.values(POP_UP_REFS).includes(ref);

const isEntry = (entry) =>
  entry !== null &&
  typeof entry === "object" &&
  isRef(entry.ref) &&
  (typeof entry.text === "string") !== (typeof entry.checked === "boolean");

const isFilling = (entries) =>
  Array.isArray(entries) &&
  entries.length > 0 &&
  entries.every(isEntry) &&
  new Set(entries.map(({ ref }) => ref)).size === entries.length;

const isRunId = (run) => typeof run === "string" && run !== "" && run.length <= RUN_ID_LIMIT;
const partOf = (frame, index, content) =>
  index === 0 || !content ? content : `[frame f${index} ${frame.url()}]\n${content}`;

const versionOf = (text) => createHash("sha256").update(wordsSeen(text)).digest("hex");

const areQuotes = (quotes) =>
  Array.isArray(quotes) &&
  quotes.length > 0 &&
  quotes.every((quote) => typeof quote === "string" && quote.trim() !== "");

const isPaying = ({ action, ref, quotes, payment }) =>
  areQuotes(quotes) &&
  (payment === undefined
    ? action === "pay_check" && isRef(ref)
    : typeof payment === "object" &&
      payment !== null &&
      typeof payment.url === "string" &&
      typeof payment.button === "string" &&
      payment.button !== "");

export function validateRequest(request) {
  if (!request || typeof request !== "object" || Array.isArray(request))
    throw new BrowserError("BROWSER_INPUT_INVALID");
  const { action } = request;
  if (!ACTIONS.has(action)) throw new BrowserError("BROWSER_INPUT_INVALID", "action");
  if (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1)
    throw new BrowserError("BROWSER_INPUT_INVALID", "timeoutMs");
  for (const name of ["navigationTimeoutMs", "actionTimeoutMs", "settleMs"])
    if (
      !Number.isSafeInteger(request[name]) ||
      request[name] < 1 ||
      request[name] > request.timeoutMs
    )
      throw new BrowserError("BROWSER_INPUT_INVALID", name);
  for (const name of ["slowAfterMs", "reopenAfterMs", "giveUpAfterMs"])
    if (action === "open" && (!Number.isSafeInteger(request[name]) || request[name] < 1))
      throw new BrowserError("BROWSER_INPUT_INVALID", name);
  if (action === "open" && request.giveUpAfterMs <= request.reopenAfterMs)
    throw new BrowserError("BROWSER_INPUT_INVALID", "giveUpAfterMs");
  if (!Number.isSafeInteger(request.maxTextChars) || request.maxTextChars < 1)
    throw new BrowserError("BROWSER_INPUT_INVALID", "maxTextChars");
  if (
    request.maxDownloadBytes !== undefined &&
    (!Number.isSafeInteger(request.maxDownloadBytes) || request.maxDownloadBytes < 0)
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "maxDownloadBytes");
  if (request.place !== undefined && !isPlace(request.place))
    throw new BrowserError("BROWSER_INPUT_INVALID", "place");
  if (
    action === "download" &&
    !(
      DOWNLOAD_ID_PATTERN.test(String(request.id)) &&
      wholeIn(request.offset, [0, Number.MAX_SAFE_INTEGER]) &&
      wholeIn(request.length, [1, Number.MAX_SAFE_INTEGER])
    )
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "download");
  if (
    action === "upload" &&
    !(
      UPLOAD_ID_PATTERN.test(String(request.id)) &&
      isFileName(request.name) &&
      wholeIn(request.offset, [0, Number.MAX_SAFE_INTEGER]) &&
      typeof request.data === "string"
    )
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "upload");
  if (
    request.upload !== undefined &&
    (action !== "click" || !UPLOAD_ID_PATTERN.test(String(request.upload)) || request.linkOnly)
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "upload");
  if (action === "open") {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      throw new BrowserError("BROWSER_INPUT_INVALID", "url");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:")
      throw new BrowserError("BROWSER_INPUT_INVALID", "url");
  }
  if (
    (action === "click" || action === "type") &&
    !REF_PATTERN.test(String(request.ref)) &&
    !Object.values(POP_UP_REFS).includes(request.ref)
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "ref");
  if (action === "ask_owner" && typeof request.waiting !== "boolean")
    throw new BrowserError("BROWSER_INPUT_INVALID", "waiting");
  if (request.approval !== undefined && (action !== "ask_owner" || request.approval !== true))
    throw new BrowserError("BROWSER_INPUT_INVALID", "approval");
  if (action === "type" && typeof request.text !== "string")
    throw new BrowserError("BROWSER_INPUT_INVALID", "text");
  if (action === "type" && request.submit !== undefined && typeof request.submit !== "boolean")
    throw new BrowserError("BROWSER_INPUT_INVALID", "submit");
  if (action === "fill" && !isFilling(request.entries))
    throw new BrowserError("BROWSER_INPUT_INVALID", "entries");
  if (
    (request.describe !== undefined || request.around !== undefined) &&
    !(
      (action === "read" || action === "fill") &&
      Array.isArray(request.describe) &&
      request.describe.every(isShown) &&
      (request.around === undefined || isShown(request.around))
    )
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "describe");
  if (action === "read" && request.quotes !== undefined && !areQuotes(request.quotes))
    throw new BrowserError("BROWSER_INPUT_INVALID", "quotes");
  if (PAY_ACTIONS.has(action) && !isPaying(request))
    throw new BrowserError("BROWSER_INPUT_INVALID", action);
  if (action === "press" && !KEY_PATTERN.test(String(request.key)))
    throw new BrowserError("BROWSER_INPUT_INVALID", "key");
  if (request.session !== undefined && !SESSION_PATTERN.test(String(request.session)))
    throw new BrowserError("BROWSER_INPUT_INVALID", "session");
  if (
    request.own !== undefined &&
    (request.own !== true || TABLESS_ACTIONS.has(action) || request.session === undefined)
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "own");
  if (
    request.secret !== undefined &&
    (request.secret !== true ||
      !request.own ||
      action !== "open" ||
      !request.url.startsWith("https:"))
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "secret");
  if (
    request.hrefs !== undefined &&
    (!request.own ||
      action !== "read" ||
      !Array.isArray(request.hrefs) ||
      !request.hrefs.every(isShown))
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "hrefs");
  if (
    request.mayUse !== undefined &&
    !(
      Array.isArray(request.mayUse) &&
      request.mayUse.every((site) => HOST_PATTERN.test(String(site)))
    )
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "mayUse");
  if (action === "tabs" && !SESSION_PATTERN.test(String(request.task)))
    throw new BrowserError("BROWSER_INPUT_INVALID", "task");
  for (const name of ["run", "follows"])
    if (request[name] !== undefined && !isRunId(request[name]))
      throw new BrowserError("BROWSER_INPUT_INVALID", name);
  if (
    action === "sign_out" &&
    !(typeof request.host === "string" && HOST_PATTERN.test(request.host)) &&
    !(request.host === undefined && request.everything === true)
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "host");
  for (const name of ["keepMs", "refusalKeepMs"])
    if (request[name] !== undefined && (!Number.isSafeInteger(request[name]) || request[name] < 1))
      throw new BrowserError("BROWSER_INPUT_INVALID", name);
  if (
    request.offset !== undefined &&
    action !== "download" &&
    action !== "upload" &&
    (action !== "read" || !Number.isSafeInteger(request.offset) || request.offset < 0)
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "offset");
  if (request.linkOnly !== undefined && (action !== "click" || request.linkOnly !== true))
    throw new BrowserError("BROWSER_INPUT_INVALID", "linkOnly");
  if (
    request.stepImageQuality !== undefined &&
    (!Number.isSafeInteger(request.stepImageQuality) ||
      request.stepImageQuality < 1 ||
      request.stepImageQuality > 100 ||
      action === "vault_check" ||
      action === "vault_fill")
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "stepImageQuality");
  if (action === "vault_check" || action === "vault_fill") validateVaultRequest(request);
  return request;
}

function validateVaultRequest(request) {
  const fields = request.fields;
  if (!fields || typeof fields !== "object" || Array.isArray(fields))
    throw new BrowserError("BROWSER_INPUT_INVALID", "fields");
  const names = Object.keys(fields);
  if (names.length === 0 || names.some((name) => !VAULT_FIELDS.includes(name)))
    throw new BrowserError("BROWSER_INPUT_INVALID", "fields");
  for (const name of names) {
    const match = REF_PATTERN.exec(String(fields[name]));
    if (!match || match[1]) throw new BrowserError("VAULT_FIELD_NOT_ALLOWED", name);
  }
  if (new Set(names.map((name) => fields[name])).size !== names.length)
    throw new BrowserError("BROWSER_INPUT_INVALID", "fields");
  if (request.action === "vault_check") return;
  const values = request.values;
  if (!values || typeof values !== "object" || Array.isArray(values))
    throw new BrowserError("BROWSER_INPUT_INVALID", "values");
  const valueNames = Object.keys(values);
  if (
    valueNames.length !== names.length ||
    valueNames.some(
      (name) =>
        !names.includes(name) ||
        typeof values[name] !== "string" ||
        values[name].length === 0 ||
        values[name].length > VAULT_VALUE_LIMIT,
    )
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "values");
  if (typeof request.origin !== "string" || typeof request.pageVersion !== "string")
    throw new BrowserError("BROWSER_INPUT_INVALID", "expected");
  if (request.submit !== undefined && typeof request.submit !== "boolean")
    throw new BrowserError("BROWSER_INPUT_INVALID", "submit");
}

function secretVariants(value) {
  const variants = new Set([
    value,
    encodeURIComponent(value),
    Buffer.from(value, "utf8").toString("base64"),
    Buffer.from(value, "utf8").toString("base64url"),
    Buffer.from(value, "utf8").toString("hex"),
    JSON.stringify(value).slice(1, -1),
  ]);
  return [...variants].filter((variant) => variant.length > 0).sort((a, b) => b.length - a.length);
}

function wholeIn(value, [low, high]) {
  return Number.isSafeInteger(value) && value >= low && value <= high;
}

export function validateLiveRequest(live) {
  if (!live || typeof live !== "object" || Array.isArray(live))
    throw new BrowserError("BROWSER_INPUT_INVALID", "live");
  if (live.session !== undefined && !SESSION_PATTERN.test(String(live.session)))
    throw new BrowserError("BROWSER_INPUT_INVALID", "session");
  validateLiveFrame(live);
  if (live.open !== undefined) {
    validateRequest({ ...live.open, action: "open", session: live.session });
    if (live.open.run === undefined) throw new BrowserError("BROWSER_INPUT_INVALID", "run");
  }
  if (!wholeIn(live.controlLimitMs, LIVE_CONTROL_RANGE_MS))
    throw new BrowserError("BROWSER_INPUT_INVALID", "controlLimitMs");
  if (
    !Number.isSafeInteger(live.controlWarnMs) ||
    live.controlWarnMs < 0 ||
    live.controlWarnMs >= live.controlLimitMs
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "controlWarnMs");
  if (live.maxFileBytes !== undefined && !wholeIn(live.maxFileBytes, [1, Number.MAX_SAFE_INTEGER]))
    throw new BrowserError("BROWSER_INPUT_INVALID", "maxFileBytes");
  return live;
}

function validateLiveFrame(frame) {
  if (!wholeIn(frame.maxWidth, LIVE_SIZE_RANGE))
    throw new BrowserError("BROWSER_INPUT_INVALID", "maxWidth");
  if (!wholeIn(frame.maxHeight, LIVE_SIZE_RANGE))
    throw new BrowserError("BROWSER_INPUT_INVALID", "maxHeight");
  if (!wholeIn(frame.quality, [1, 100])) throw new BrowserError("BROWSER_INPUT_INVALID", "quality");
}

function share(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function shift(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= -10 && value <= 10;
}

export function validateLiveInput(message) {
  if (!message || typeof message !== "object" || Array.isArray(message))
    throw new BrowserError("BROWSER_INPUT_INVALID", "message");
  switch (message.type) {
    case "ack":
    case "again":
      return message;
    case "control":
      if (message.mode !== "takeover" && message.mode !== "view")
        throw new BrowserError("BROWSER_INPUT_INVALID", "mode");
      if (
        message.spot !== undefined &&
        (message.mode !== "takeover" || !REF_PATTERN.test(String(message.spot)))
      )
        throw new BrowserError("BROWSER_INPUT_INVALID", "spot");
      if (message.asks !== undefined && message.asks !== true)
        throw new BrowserError("BROWSER_INPUT_INVALID", "asks");
      return message;
    case "answer":
      if (!LIVE_ASK_PATTERN.test(String(message.id)))
        throw new BrowserError("BROWSER_INPUT_INVALID", "id");
      if (
        message.value !== null &&
        (typeof message.value !== "string" || message.value.length > LIVE_ANSWER_LIMIT)
      )
        throw new BrowserError("BROWSER_INPUT_INVALID", "value");
      return message;
    case "file":
      if (!LIVE_ASK_PATTERN.test(String(message.id)))
        throw new BrowserError("BROWSER_INPUT_INVALID", "id");
      if (!wholeIn(message.file, [0, LIVE_FILES_LIMIT - 1]))
        throw new BrowserError("BROWSER_INPUT_INVALID", "file");
      if (!isFileName(message.name)) throw new BrowserError("BROWSER_INPUT_INVALID", "name");
      if (!wholeIn(message.offset, [0, Number.MAX_SAFE_INTEGER]))
        throw new BrowserError("BROWSER_INPUT_INVALID", "offset");
      if (typeof message.data !== "string") throw new BrowserError("BROWSER_INPUT_INVALID", "data");
      return message;
    case "frame":
      validateLiveFrame(message);
      return message;
    case "shape":
      if (!isShape(message.screen)) throw new BrowserError("BROWSER_INPUT_INVALID", "screen");
      if (typeof message.desk !== "boolean")
        throw new BrowserError("BROWSER_INPUT_INVALID", "desk");
      return message;
    case "tap":
      if (!share(message.x) || !share(message.y))
        throw new BrowserError("BROWSER_INPUT_INVALID", "point");
      return message;
    case "press":
      if (!LIVE_PRESS_PHASES.has(message.phase))
        throw new BrowserError("BROWSER_INPUT_INVALID", "phase");
      if (!share(message.x) || !share(message.y))
        throw new BrowserError("BROWSER_INPUT_INVALID", "point");
      return message;
    case "scroll":
      if (!share(message.x) || !share(message.y) || !shift(message.dx) || !shift(message.dy))
        throw new BrowserError("BROWSER_INPUT_INVALID", "scroll");
      return message;
    case "text":
      if (
        typeof message.text !== "string" ||
        message.text.length === 0 ||
        message.text.length > LIVE_TEXT_LIMIT
      )
        throw new BrowserError("BROWSER_INPUT_INVALID", "text");
      return message;
    case "key":
      if (!LIVE_KEYS.has(message.key)) throw new BrowserError("BROWSER_INPUT_INVALID", "key");
      return message;
    default:
      throw new BrowserError("BROWSER_INPUT_INVALID", "type");
  }
}

export function linkSecrets(link) {
  const url = new URL(link);
  return [
    link,
    url.href,
    ...[...url.searchParams.values()].filter((value) => value.length >= SECRET_ANSWER_CHARACTERS),
    ...url.pathname.split("/").filter((part) => SECRET_PART.test(part)),
    ...(url.hash.length > SECRET_ANSWER_CHARACTERS ? [url.hash.slice(1)] : []),
  ];
}

export function maskSecrets(text, values) {
  let masked = text;
  for (const value of values)
    for (const variant of secretVariants(value)) masked = masked.split(variant).join(HIDDEN_MARK);
  return masked;
}

function mayUse({ mayUse: sites }, host, site) {
  return (
    !sites || sites.some((allowed) => underDomain(host, allowed) || underDomain(site, allowed))
  );
}

async function launchBrowser(directory, place, screen = DESKTOP) {
  const { env, args } = launchAt(place);
  for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie"])
    await rm(path.join(directory, name), { force: true });
  for (const folder of [DOWNLOADS_FOLDER, UPLOADS_FOLDER])
    await rm(path.join(directory, folder), { recursive: true, force: true });
  await keepChromiumOutOfTheWay(directory);
  const executablePath = process.env["HIMAWARI_BROWSER_EXECUTABLE"] || undefined;
  const agents = await agentsOf(executablePath ?? chromium.executablePath());
  const wayOut = await openWayOut();
  try {
    const context = await chromium.launchPersistentContext(directory, {
      headless: true,
      acceptDownloads: true,
      downloadsPath: path.join(directory, DOWNLOADS_FOLDER),
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      ...(executablePath ? { executablePath } : {}),
      chromiumSandbox: process.env["HIMAWARI_BROWSER_CHROMIUM_SANDBOX"] === "1",
      proxy: { server: wayOut.server },
      ...Shapes.options(screen, agents),
      env,
      ignoreDefaultArgs: ["--disable-dev-shm-usage"],
      args: ["--proxy-bypass-list=<-loopback>", ...args, ...trustedSpkiArgs()],
    });
    context.once("close", () => void wayOut.close());
    return {
      context,
      leadTo: wayOut.leadTo,
      oneLine: wayOut.oneLine,
      shapes: new Shapes(context, screen, agents),
    };
  } catch (error) {
    await wayOut.close();
    throw error;
  }
}

async function clearSite(context, host) {
  const cookies = await timed("sign_out.cookies", () => context.cookies());
  const site = cookies
    .filter((cookie) => cookieApplies(cookie, host))
    .map(cookieDomain)
    .reduce((shortest, domain) => (domain.length < shortest.length ? domain : shortest), host);
  const clearing = cookies.filter((cookie) => underDomain(cookieDomain(cookie), site));
  await timed("sign_out.clear_cookies", async () => {
    for (const cookie of clearing)
      await context.clearCookies({ name: cookie.name, domain: cookie.domain, path: cookie.path });
  });
  const origins = new Set([host, site, ...clearing.map(cookieDomain)]);
  const page = context.pages()[0] ?? (await context.newPage());
  const cdp = await timed("sign_out.cdp_session", () => context.newCDPSession(page));
  try {
    for (const origin of origins)
      for (const scheme of ["https", "http"])
        await timed(`sign_out.clear_data.${scheme}`, () =>
          cdp.send("Storage.clearDataForOrigin", {
            origin: `${scheme}://${origin}`,
            storageTypes: SITE_STORAGE_TYPES,
          }),
        );
  } finally {
    await cdp.detach().catch(() => undefined);
  }
  return (other) => other === host || underDomain(other, site);
}

const TRUSTED_SPKI = /^[A-Za-z0-9+/]{43}=$/u;

function trustedSpkiArgs() {
  const spki = process.env["HIMAWARI_BROWSER_TRUSTED_SPKI"] ?? "";
  return TRUSTED_SPKI.test(spki) ? [`--ignore-certificate-errors-spki-list=${spki}`] : [];
}

class BrowserSession {
  #home;
  #name;
  #task;
  #uploadsFolder;
  #signIns;
  #context = null;
  #entering = false;
  #lastUrl = null;
  #reopened = false;
  #awaitsApproval = false;
  #shapes = null;
  #screen = DESKTOP;
  #navigations = null;
  #loading = null;
  #oneSend = null;
  #unfinished = null;
  #stillLoading = null;
  #popUps = null;
  #downloads = null;
  #uploads = null;
  #current = null;
  #seen = { url: "", title: "" };
  #wholeText = "";
  #page = null;
  #blocked = new Set();
  #deniedNavigation = null;
  #controller = null;
  #controlStartedAt = 0;
  #controlledMs = 0;
  #visit = null;
  #signInsNoted = Promise.resolve();
  #cameBackAt = 0;
  #released = [];
  #busy = Promise.resolve();
  #touching = Promise.resolve();
  #ownerCame = null;
  #watchers = new Set();
  #running = false;
  #interrupted = [];
  #lastOpen = null;
  #spared = null;
  #reopening = Promise.resolve();
  #keepsSecrets;
  #secrets = new Set();
  #sight = new Sight({
    eventsOf: ownSessionOf,
    currentPage: () => this.openPage(),
    driver: () => (this.#controller ? "owner" : this.#running ? "himawari" : null),
    shape: () => (this.#page && this.#shapes?.of(this.#page).mobile ? "phone" : "desk"),
    changed: (state, before) => {
      trace("state", {
        phase: state.phase,
        before,
        ms: state.ms,
        attempt: state.attempt,
        loadingMs: state.loading?.ms,
      });
      for (const watcher of this.#watchers) watcher.tell(state);
    },
    drawable: () => {
      for (const watcher of this.#watchers) watcher.showKept();
    },
  });

  get sight() {
    return this.#sight;
  }

  report() {
    return {
      ...this.#sight.report(),
      onPhone: [...this.#watchers].some((watcher) => watcher.showing),
    };
  }

  #deny(request) {
    let host;
    try {
      host = new URL(request.url()).host;
    } catch {
      return;
    }
    this.#blocked.add(host);
    const frame = request.frame();
    if (request.isNavigationRequest() && frame.parentFrame() === null)
      this.#deniedNavigation = host;
  }

  #throwIfDenied() {
    const host = this.#deniedNavigation;
    if (host !== null) throw new BrowserError("BROWSER_SITE_NOT_ALLOWED", host);
  }

  constructor({ home, name, task = name, uploadsFolder, signIns = null, keepsSecrets = false }) {
    this.#home = home;
    this.#name = name;
    this.#task = task;
    this.#uploadsFolder = uploadsFolder;
    this.#signIns = signIns;
    this.#keepsSecrets = keepsSecrets;
  }

  async ensure(proxy, { place: { screen, ...wherever } = {}, action }) {
    if (screen && (action === "open" || !this.#context)) this.#screen = screen;
    const place = wherever.locale ? wherever : undefined;
    this.#entering = true;
    const tabs = await this.#home
      .enter(
        this.#context,
        proxy,
        { place, action, screen: this.#screen },
        {
          inUse: () => this.inUse(),
          lost: (gone, byItself) => {
            if (gone === this.#context) this.#lost(byItself);
          },
        },
      )
      .finally(() => {
        this.#entering = false;
      });
    if (tabs === this.#context) return;
    this.#context = tabs;
    this.#shapes = this.#home.shapes;
    tabs.on("requestfailed", (failed) => {
      const failure = failed.failure()?.errorText ?? "";
      if (BLOCKED_ERRORS.some((code) => failure.includes(code))) this.#deny(failed);
    });
    tabs.on("response", (response) => {
      if (response.headers()[EGRESS_DENIED_HEADER]) this.#deny(response.request());
    });
    this.#navigations = new Navigations(tabs);
    this.#loading = new Loading(tabs, () => this.#navigations.look());
    this.#popUps = new PopUps(tabs, () => this.#controller);
    this.#downloads = new Downloads(path.join(this.#home.directory, DOWNLOADS_FOLDER), () =>
      this.#navigations.look(),
    );
    this.#uploads = new Uploads(this.#uploadsFolder);
    tabs.on("page", (page) => {
      this.#navigations.follow(page);
      this.#loading.follow(page);
      this.#downloads.follow(page);
      this.#sight.follow(page);
      page.once("crash", () => {
        if (page === this.#page) this.#crashed();
      });
      void this.#shapes.followOpener(page).catch(() => undefined);
      this.#page = page;
      page.on("framenavigated", (frame) => {
        if (this.#controller === null || frame !== page.mainFrame()) return;
        this.#visit?.arrived(webHost(page));
        void this.keep().catch(() => undefined);
      });
      for (const watcher of this.#watchers) watcher.follow(page);
    });
    await this.#newPage();
  }

  async #newPage() {
    this.#lastUrl = await this.#home.lastPage(this.#name);
    const page = await this.#context.newPage();
    this.#page = page;
    await this.#shapes.wear(page, this.#screen);
  }

  #leave() {
    this.#context = null;
    this.#page = null;
    this.#reopened = false;
  }

  #lost(byItself) {
    this.#leave();
    if (!byItself || this.#entering) return;
    trace("browser.lost");
    this.#sight.stopped();
    this.#comeBack();
  }

  #crashed() {
    trace("page.lost");
    const tabs = this.#context;
    this.#leave();
    void tabs?.close();
    this.#sight.stopped();
    this.#comeBack();
  }

  #comeBack() {
    if (!this.watched() || Date.now() - this.#cameBackAt < COME_BACK_AGAIN_MS) return;
    this.#cameBackAt = Date.now();
    void this.#busy.then(() => this.openAgain());
  }

  inUse() {
    return this.#running || this.#controller !== null || this.watched();
  }

  awaitsOwner() {
    return this.#awaitsApproval || this.#sight.asking;
  }

  async settle() {
    if (this.#controller !== null) this.giveBack(this.#controller);
    await this.#signInsNoted;
  }

  async close() {
    for (const watcher of [...this.#watchers]) watcher.end("browser_closed");
    await this.#signInsNoted;
    const tabs = this.#context;
    this.#leave();
    this.#secrets.clear();
    await tabs?.close();
  }

  show(request, proxy) {
    const page = this.openPage();
    if (page && this.#addressOf(page) === request.url) return;
    this.#lastOpen = { request, proxy };
    if (!this.openAgain()) return;
    this.#reopening = this.#reopening.then(() => {
      this.#reopened = this.openPage() !== null;
    });
  }

  async #returnToLast(request) {
    if (!this.openPage()) await this.#newPage();
    const last = this.#lastUrl;
    this.#lastUrl = null;
    if (last === null || request.action === "open") return;
    this.#reopened = true;
    this.#current = request;
    const page = this.page();
    await this.#navigate(page, request, (timeout) =>
      page.goto(last, { waitUntil: "domcontentloaded", timeout }),
    );
  }

  #sawAgain(request) {
    const { action } = request;
    if (action === "open" || action === "back" || (action === "read" && !request.describe))
      this.#reopened = false;
    else if (this.#reopened && action !== "screenshot" && !request.payment)
      throw new BrowserError("BROWSER_PAGE_REOPENED", hostOf(this.page().url()));
  }

  async keep() {
    const page = this.openPage();
    if (!page) return;
    await this.#home.remember(
      { name: this.#name, task: this.#task, url: this.#addressOf(page) },
      page,
    );
  }

  async reshape(screen, desk) {
    const page = this.page();
    if (!(await this.#shapes.wear(page, desk ? deskFor(screen) : screen))) return false;
    this.#sight.look();
    await this.#loadAgain(page);
    return true;
  }

  #loadAgain(page) {
    const options = { waitUntil: "commit" };
    const loading = this.#navigations.cameFromSentForm(page)
      ? page.goto(page.url(), options)
      : page.reload(options);
    return loading.catch(() => undefined);
  }

  async stepBack(page, cdp) {
    const { currentIndex, entries } = await cdp.send("Page.getNavigationHistory");
    const before = entries[currentIndex - 1];
    if (!before || before.url === "about:blank") return;
    void page.goBack({ waitUntil: "commit" }).catch(() => undefined);
  }

  screenOf(page) {
    const { width, height } = this.shapeOf(page);
    const shown = Math.min(width, this.#screen.width);
    return { width: shown, height: (height * shown) / width };
  }

  touches(page) {
    return this.#shapes ? touched(this.#shapes.of(page)) : false;
  }

  sharp(page, cdp, wanted) {
    return this.#shapes.sharp(page, cdp, wanted);
  }

  finger(page) {
    return this.#shapes.finger(page);
  }

  redraw(page, cdp) {
    return this.#shapes.redraw(page, cdp);
  }

  shapeOf(page) {
    return this.#shapes?.of(page) ?? DESKTOP;
  }

  async unlessLeaving(work, limitMs) {
    const navigations = this.#navigations;
    const main = this.page().mainFrame();
    let done = false;
    const finished = work.finally(() => {
      done = true;
      navigations.look();
    });
    const leaving = navigations
      .until(() => done || navigations.of(main).length > 0, limitMs)
      .then(() => (done ? finished : null));
    return Promise.race([finished, leaving]);
  }

  watched() {
    return this.#watchers.size > 0;
  }

  watch(watcher) {
    const page = this.openPage();
    if (!page && this.#sight.report().phase === "idle") throw new BrowserError("BROWSER_NO_PAGE");
    this.#watchers.add(watcher);
    return page;
  }

  unwatch(watcher) {
    this.#watchers.delete(watcher);
    this.giveBack(watcher);
  }

  async takeOver(watcher) {
    const previous = this.#controller;
    if (previous === null) {
      this.#controlStartedAt = Date.now();
      this.#visit = this.#home.context ? new OwnerVisit(this.#home.context) : null;
      this.#visit?.arrived(webHost(this.openPage()));
    }
    this.#controller = watcher;
    this.#sight.look();
    if (previous !== null && previous !== watcher) previous.yieldControl("taken_elsewhere");
    await this.#stopForOwner();
    if (!watcher.answers) await this.#popUps?.leave("answered Cancel because the user took over");
  }

  async #stopForOwner() {
    const come = this.#ownerCame;
    if (come && !UNBROKEN_ACTIONS.has(come.action)) {
      await Promise.race([
        this.#busy,
        this.#sight.until(() => this.#sight.picture, come.timeoutMs),
      ]);
      await this.#touching;
      come.stop();
    }
    await this.#busy;
  }

  get popUp() {
    return this.#popUps?.open ?? null;
  }

  get ownerDrives() {
    return this.#controller !== null;
  }

  async answerPopUp(asked, value) {
    if (value !== null) asked.typed = value;
    await this.#popUps?.answer(value !== null, asked);
  }

  takeOwnerFile(part) {
    return this.#uploads.take(part);
  }

  async giveOwnerFiles(chooser, ids, timeout) {
    const page = chooser.page();
    await chooser.setFiles(
      ids.map((id) => this.#uploads.pathFor(id, page)),
      { timeout },
    );
  }

  async dropOwnerFiles(ids) {
    for (const id of ids) await this.#uploads?.drop(id);
  }

  async spotBox(ref) {
    const page = this.#page;
    if (!page || page.isClosed()) return null;
    const target = this.#frameOf(page, ref).locator(`[${REF_ATTRIBUTE}="${ref}"]`);
    const found = await within(target.count(), LIVE_SPOT_TIMEOUT_MS, null);
    if (found === null) return null;
    if (found !== 1) throw new BrowserError("BROWSER_REF_UNKNOWN", ref);
    await target.scrollIntoViewIfNeeded({ timeout: LIVE_SPOT_TIMEOUT_MS }).catch(() => undefined);
    await target
      .evaluate(outFromUnder, undefined, { timeout: LIVE_SPOT_TIMEOUT_MS })
      .catch(() => undefined);
    const box = await target.boundingBox({ timeout: LIVE_SPOT_TIMEOUT_MS }).catch(() => null);
    const seen = page.evaluate(seenPart).catch(() => null);
    const view = await within(seen, LIVE_SPOT_TIMEOUT_MS, null);
    return box && view ? { box, view } : null;
  }

  async focusState() {
    const page = this.#page;
    if (!page || page.isClosed()) return null;
    return page.evaluate(LIVE_FOCUS_SCRIPT).catch(() => null);
  }

  giveBack(watcher) {
    if (this.#controller === null || this.#controller !== watcher) return;
    this.#controlledMs += Date.now() - this.#controlStartedAt;
    this.#controller = null;
    this.#sight.askOwner(false);
    void this.#popUps?.forHimawari();
    this.#noteSignIns();
    void this.keep().catch(() => undefined);
    const released = this.#released;
    this.#released = [];
    for (const resolve of released) resolve();
  }

  ownerTouched() {
    this.#visit?.touched(webHost(this.openPage()));
  }

  ownerTyped() {
    const page = this.openPage();
    if (page) this.#visit?.typed(webHost(page), page);
  }

  #noteSignIns() {
    const visit = this.#visit;
    this.#visit = null;
    if (!visit || !this.#signIns) return;
    this.#signInsNoted = visit
      .signedIn()
      .then((hosts) => this.#signIns.remember(hosts))
      .catch(() => undefined);
  }

  interrupt() {
    if (!this.#running) return;
    this.#sight.opened();
    const waiting = this.#interrupted;
    this.#interrupted = [];
    for (const resolve of waiting) resolve();
    const page = this.#page;
    if (page && !page.isClosed())
      void page.close({ runBeforeUnload: false }).catch(() => undefined);
  }

  async #handBack(request) {
    if (this.#controller !== null) {
      this.#sight.holdHimawari(true);
      let timer;
      await Promise.race([
        new Promise((resolve) => this.#released.push(resolve)),
        new Promise((resolve) => this.#interrupted.push(resolve)),
        new Promise((resolve) => {
          timer = setTimeout(resolve, request.timeoutMs);
        }),
      ]);
      clearTimeout(timer);
      this.#sight.holdHimawari(false);
    }
    const inControl = this.#controller !== null;
    const running = inControl ? Date.now() - this.#controlStartedAt : 0;
    const operatedSeconds = Math.round((this.#controlledMs + running) / 1000);
    if (inControl) return { ok: true, inControl, operatedSeconds };
    this.#sight.askOwner(false);
    this.#controlledMs = 0;
    const page = this.#page && !this.#page.isClosed() ? this.#page : null;
    return {
      ok: true,
      inControl,
      operatedSeconds,
      ...(page ? await this.#standing(page, request) : {}),
    };
  }

  openPage() {
    try {
      return this.page();
    } catch {
      return null;
    }
  }

  page() {
    let page = this.#page;
    if (!page || page.isClosed()) {
      const open = this.#context?.pages().filter((candidate) => !candidate.isClosed()) ?? [];
      page = open[open.length - 1] ?? null;
      this.#page = page;
    }
    if (!page) throw new BrowserError("BROWSER_NO_PAGE");
    return page;
  }

  async run(request, proxy) {
    await this.#reopening;
    this.#running = true;
    this.#sight.look();
    try {
      return await this.#dispatch(request, proxy);
    } catch (error) {
      if (this.#secrets.size === 0) throw error;
      if (!(error instanceof BrowserError))
        throw new BrowserError("BROWSER_FAILED", this.#hide(firstLine(error)));
      if (typeof error.detail === "string") error.detail = this.#hide(error.detail);
      throw error;
    } finally {
      this.#running = false;
      this.#interrupted = [];
      this.#sight.look();
    }
  }

  #hide(text) {
    return this.#secrets.size === 0 ? text : maskSecrets(text, this.#secrets);
  }

  withoutSecret(url) {
    return this.#hide(url) === url ? url : `${new URL(url).origin}/`;
  }

  #addressOf(page) {
    return this.withoutSecret(page.url());
  }

  #keepSecret(values) {
    if (this.#keepsSecrets) for (const value of values) this.#secrets.add(value);
  }

  async #showsSecret(page, request) {
    for (const frame of page.frames()) {
      const { filled, text } = await within(
        frame.evaluate(hiddenOnPage, HIDDEN_ATTRIBUTE).catch(() => ({ filled: false, text: "" })),
        request.actionTimeoutMs,
        { filled: true, text: "" },
      );
      if (filled || this.#hide(text) !== text) return true;
    }
    return false;
  }

  openAgain() {
    if (this.#controller !== null) return this.#reload();
    if (this.#running || !this.#lastOpen) return false;
    const { request, proxy } = this.#lastOpen;
    this.#running = true;
    this.#reopening = this.#run(request, proxy)
      .catch(() => undefined)
      .then(() => {
        this.#running = false;
        this.#interrupted = [];
        this.#sight.look();
      });
    this.#busy = this.#reopening;
    return true;
  }

  #reload() {
    const page = this.openPage();
    if (!page) return false;
    void this.#loadAgain(page);
    return true;
  }

  #dispatch(request, proxy) {
    if (request.action === "hand_back") return this.#handBack(validateRequest(request));
    if (request.action === "ask_owner") {
      validateRequest(request);
      if (request.approval) this.#awaitsApproval = request.waiting;
      else this.#sight.askOwner(request.waiting);
      return Promise.resolve({ ok: true });
    }
    if (request.action === "download") return this.#handOverFile(validateRequest(request));
    if (request.action === "upload") return this.#takeFile(validateRequest(request));
    if (this.#controller !== null) throw new BrowserError("BROWSER_USER_IN_CONTROL");
    if (request.action !== "status") {
      this.#sight.askOwner(false);
      this.#awaitsApproval = false;
    }
    this.#controlledMs = 0;
    const acting = this.#run(request, proxy);
    this.#busy = acting.catch(() => undefined);
    return acting;
  }

  #handOverFile(request) {
    if (!this.#downloads)
      return Promise.reject(new BrowserError("BROWSER_DOWNLOAD_UNKNOWN", request.id));
    return this.#downloads.read(request.id, request.offset, request.length);
  }

  #takeFile(request) {
    if (!this.#uploads || !this.openPage())
      return Promise.reject(new BrowserError("BROWSER_NO_PAGE"));
    return this.#uploads.take(request);
  }

  async #run(request, proxy) {
    const result = await this.#act(request, proxy);
    if (request.stepImageQuality === undefined || result.withheld) return result;
    const page = this.#page;
    if (!page || page.isClosed() || this.#popUps.open || didNotOpen(page)) return result;
    const data = await this.#shapes
      .picture(page, {
        format: "jpeg",
        quality: request.stepImageQuality,
        timeout: request.actionTimeoutMs,
      })
      .catch(() => null);
    return data ? { ...result, stepImage: { mimeType: "image/jpeg", data } } : result;
  }

  async #closedPage() {
    const url = await this.#home.lastPage(this.#name);
    return { ok: true, ...(url === null ? {} : { page: { url, title: "" } }) };
  }

  async #act(request, proxy) {
    validateRequest(request);
    if (request.action === "status" && !this.openPage()) return this.#closedPage();
    if (request.action === "open") {
      if (request.secret) this.#keepSecret(linkSecrets(request.url));
      this.#lastOpen = { request, proxy };
      this.#sight.open(request);
      await this.#spareIfRefusedLately(request);
    }
    try {
      await this.ensure(proxy, request);
    } catch (error) {
      if (request.action === "open") this.#sight.giveUp("failed", failureReason(error));
      throw error;
    }
    this.#blocked = new Set();
    this.#deniedNavigation = null;
    this.#unfinished = null;
    this.#stillLoading = null;
    await this.#signInsNoted;
    if (request.action === "status") return this.#result(request, false);
    await this.#returnToLast(request);
    await this.#checkMayUse(request);
    this.#sawAgain(request);
    await this.#downloads.forgetTold();
    const popUps = this.#popUps;
    const leaving = LEAVING_ACTIONS.has(request.action);
    if (leaving || PAY_ACTIONS.has(request.action)) await this.#sendAsUsual();
    if (leaving) await this.#leavePopUps(request);
    else if (popUps.open && request.action === "read") return this.#result(request, true);
    this.#current = request;
    const asked = popUps.open;
    const work = asked ? this.#answer(request, asked) : this.#perform(request);
    if (asked && popUps.open === asked) return work;
    const opened = popUps.opened();
    let stop;
    const taken = new Promise((resolve) => {
      stop = () => resolve("taken");
    });
    this.#ownerCame = { action: request.action, timeoutMs: request.timeoutMs, stop };
    const interrupted = await Promise.race([
      work.then(
        () => false,
        () => false,
      ),
      opened.met,
      taken,
    ]);
    opened.stop();
    this.#ownerCame = null;
    if (!interrupted) return work;
    this.#current = null;
    this.#sight.opened();
    if (interrupted === "taken") throw new BrowserError("BROWSER_USER_IN_CONTROL");
    return this.#result(request, true);
  }

  async #spareIfRefusedLately({ url, refusalKeepMs }) {
    const site = siteName(url);
    const warned = this.#spared === site;
    this.#spared = null;
    if (warned || !refusalKeepMs) return;
    if (!(await this.#home.refusedSince(site, Date.now() - refusalKeepMs))) return;
    this.#spared = site;
    this.#sight.giveUp("refused", REFUSED_LATELY);
    throw new BrowserError("BROWSER_SITE_REFUSED_LATELY", site);
  }

  async #noteAnswer({ refusalKeepMs }) {
    if (!refusalKeepMs) return;
    const { phase, site, status } = this.#sight.report();
    const refused = phase === "refused" && LASTING_REFUSALS.has(status);
    if (refused || phase === "shown") await this.#home.noteAnswer(site, refused, refusalKeepMs);
  }

  #signedInSites() {
    const { context } = this.#home;
    return context && this.#signIns ? this.#signIns.sites(context) : () => null;
  }

  async #checkMayUse(request) {
    if (!request.mayUse || request.action === "back") return;
    const host = request.action === "open" ? hostOf(request.url) : webHost(this.openPage());
    const site = host === null ? null : (await this.#signedInSites())(host);
    if (site === null || mayUse(request, host, site)) return;
    if (request.action === "open") this.#sight.opened();
    throw new BrowserError("BROWSER_SIGNED_IN_SITE", site);
  }

  async #standing(page, request, sites = null) {
    const host = webHost(page);
    const signedInSite = host === null ? null : (sites ?? (await this.#signedInSites()))(host);
    if (signedInSite === null) return { page: await this.#facts(page, request) };
    if (mayUse(request, host, signedInSite))
      return { page: await this.#facts(page, request), signedInSite };
    return {
      page: { url: `${new URL(page.url()).origin}/`, title: "" },
      signedInSite,
      withheld: true,
    };
  }

  async #leavePopUps(request) {
    const popUps = this.#popUps;
    const asked = popUps.open;
    if (!asked) return;
    await popUps.leave("answered Cancel to leave the page");
    const opened = popUps.opened();
    const again = await within(opened.met, request.settleMs, false);
    opened.stop();
    if (again) await asked.page?.close({ runBeforeUnload: false }).catch(() => undefined);
  }

  #answer(request, asked) {
    const { yes, no, words } = POP_UP_REFS;
    const { action, ref } = request;
    const typing = action === "type" && ref === words && asked.dialog.type() === "prompt";
    const agreeing = action === "click" && ref === yes;
    if (!typing && !agreeing && !(action === "click" && ref === no))
      return Promise.reject(new BrowserError("BROWSER_POP_UP_OPEN", asked.dialog.message()));
    if (agreeing && request.linkOnly)
      return Promise.reject(new BrowserError("BROWSER_CLICK_NEEDS_APPROVAL", ref));
    if (typing) {
      asked.typed = request.text;
      if (!request.submit) return this.#result(request, true);
    }
    const page = asked.page ?? this.page();
    return this.#acting(page, request, () => this.#popUps.answer(typing || agreeing)).then(() =>
      this.#result(request, true),
    );
  }

  #hold(request) {
    if (this.#current !== request) throw new BrowserError("BROWSER_STEP_LEFT");
  }

  async #open(request) {
    const tries = [request.reopenAfterMs, request.giveUpAfterMs - request.reopenAfterMs];
    let step = request;
    let page = this.#page && !this.#page.isClosed() ? this.#page : await this.#context.newPage();
    for (const [index, showWithinMs] of tries.entries()) {
      this.#page = page;
      await within(this.#sight.listens(page), request.settleMs);
      await this.#shapes.wear(page, this.#screen);
      try {
        const go = (timeout) => page.goto(step.url, { waitUntil: "commit", timeout });
        await this.#navigate(page, step, go, showWithinMs);
        this.#sight.opened();
        await this.#noteAnswer(request).catch(() => undefined);
        return await this.#result(step, true);
      } catch (error) {
        this.#hold(step);
        if (!(error instanceof NothingShown)) {
          const why = failureReason(error);
          this.#sight.giveUp(...(why === "silent" ? ["unanswered"] : ["failed", why]));
          await this.#noteAnswer(request).catch(() => undefined);
          throw error;
        }
        if (index === tries.length - 1) {
          this.#sight.giveUp("unanswered");
          throw error;
        }
      }
      step = { ...request };
      this.#current = step;
      const stuck = page;
      this.#sight.openAgain();
      page = await this.#context.newPage();
      void stuck.close({ runBeforeUnload: false }).catch(() => undefined);
    }
  }

  async #perform(request) {
    if (request.action === "open") return this.#open(request);
    if (request.action !== "back") await this.#settle(this.page(), request);
    if (request.action === "vault_check") {
      const checked = await this.#vaultCheck(request);
      return { ...(await this.#result(request, false)), ...checked };
    }
    if (request.action === "vault_fill") return this.#vaultFill(request);
    if (PAY_ACTIONS.has(request.action)) return this.#pay(request);
    if (request.action === "read") {
      await this.#ready(request, Date.now());
      const result = await this.#result(request, true);
      const more = {};
      if (request.hrefs) {
        more.hrefs = {};
        for (const ref of request.hrefs)
          more.hrefs[ref] = await (await this.#locate(this.page(), ref, request)).evaluate(hrefOf);
      }
      if (request.quotes) {
        const words = wordsOnPage(this.#wholeText);
        more.quoted = request.quotes.map((quote) => timesQuoted(words, quote));
      }
      return { ...result, ...more };
    }

    if (request.action === "screenshot") {
      const page = this.page();
      if (didNotOpen(page))
        throw new BrowserError(
          "BROWSER_NAVIGATION_FAILED",
          "there is no picture: this page did not open",
        );
      if (await this.#showsSecret(page, request))
        return { ...(await this.#result(request, false)), secretOnPage: true };
      const data = await this.#shapes.picture(page, {
        format: "png",
        timeout: request.navigationTimeoutMs,
      });
      const result = await this.#result(request, false);
      return result.withheld ? result : { ...result, screenshot: { mimeType: "image/png", data } };
    }
    if (request.action === "back") {
      const page = this.page();
      await this.#navigate(page, request, (timeout) =>
        page.goBack({ waitUntil: "commit", timeout }),
      );
      return this.#result(request, true);
    }
    if (request.action === "press") {
      const page = this.page();
      await this.#acting(page, request, () => page.keyboard.press(request.key));
      return this.#result(request, true);
    }
    if (request.action === "fill") {
      const unfilled = await this.#fill(this.page(), request);
      return {
        ...(await this.#result(request, true)),
        ...(unfilled.length > 0 ? { unfilled } : {}),
      };
    }
    const page = this.page();
    const target = await this.#locate(page, request.ref, request);
    if (request.linkOnly && !(await target.evaluate(isPlainLink)))
      throw new BrowserError("BROWSER_CLICK_NEEDS_APPROVAL", request.ref);
    const ask = this.#asker(page, request, request);
    if (request.action === "click") {
      await this.#click(page, request, target, ask);
      return this.#result(request, true);
    }
    await this.#acting(page, request, async () => {
      await this.#write(target, request, request, ask);
      if (!request.submit) return;
      const { focused } = await ask("enter");
      if (focused) await page.keyboard.press("Enter");
      else await target.press("Enter", { timeout: request.actionTimeoutMs, noWaitAfter: true });
    });
    return this.#result(request, true);
  }

  #asker(page, request, { ref, text, checked }) {
    const frame = this.#frameOf(page, ref);
    return async (step, more = {}) => {
      const answer = await within(
        frame.evaluate(onElement, {
          attribute: REF_ATTRIBUTE,
          ref,
          text,
          checked,
          step,
          ...more,
        }),
        request.actionTimeoutMs,
        { problem: "the page is not responding" },
      );
      if (answer.missing) throw new BrowserError("BROWSER_REF_UNKNOWN", ref);
      if (answer.problem) throw new BrowserError("BROWSER_ACTION_FAILED", answer.problem);
      return answer;
    };
  }

  async #write(target, request, { text }, ask) {
    const timeout = request.actionTimeoutMs;
    const field = await ask("field");
    if (field.chooses) throw new BrowserError("BROWSER_FILE_WANTED");
    if (field.option !== undefined) {
      await target.selectOption({ index: field.option }, { timeout, noWaitAfter: true });
      return;
    }
    await target.fill(text, { timeout });
    let kept = await ask("kept", field);
    if (kept.lost && !kept.covered) {
      await target.press("ControlOrMeta+a", { timeout });
      await target.pressSequentially(text, { timeout });
      kept = await ask("kept", field);
    }
    if (kept.lost) throw new BrowserError("BROWSER_ACTION_FAILED", kept.lost);
  }

  async #fill(page, request) {
    const put = async (entry) => {
      const target = await this.#locate(page, entry.ref, request);
      const ask = this.#asker(page, request, entry);
      if (entry.checked === undefined) return this.#write(target, request, entry, ask);
      if ((await ask("tick")).done) return;
      await this.#press(target, request, ask);
    };
    const holds = async (entry) => {
      const { lost } = await this.#asker(page, request, entry)("holds");
      if (lost) throw new BrowserError("BROWSER_ACTION_FAILED", lost);
    };
    const problems = async (entries, work) => {
      const found = [];
      for (const entry of entries) {
        this.#hold(request);
        await work(entry).catch((error) => {
          found.push({
            entry,
            problem:
              error instanceof BrowserError ? (error.detail ?? error.code) : firstLine(error),
          });
        });
      }
      return found;
    };
    await this.#acting(page, request, () => problems(request.entries, put));
    const missed = (await problems(request.entries, holds)).map(({ entry }) => entry);
    if (missed.length === 0) return [];
    let refused = [];
    await this.#acting(page, request, async () => {
      refused = await problems(missed, put);
    });
    const lost = await problems(missed, holds);
    return lost.map(({ entry, problem }) => ({
      ref: entry.ref,
      problem: refused.find((one) => one.entry === entry)?.problem ?? problem,
    }));
  }

  async #press(target, request, ask, how) {
    const timeout = request.actionTimeoutMs;
    const { chooses, pressed, behind } = how ?? (await ask("press"));
    if (chooses) throw new BrowserError("BROWSER_FILE_WANTED");
    if (pressed) return;
    const press = () => target.click({ timeout, noWaitAfter: true, force: Boolean(behind) });
    const pressing = behind
      ? this.#betweenPictures(target.page(), timeout, press)
      : this.#eachTryBetweenPictures(target.page(), press);
    await pressing.catch(async (error) => {
      await within(ask("inTheWay"), timeout);
      throw error;
    });
  }

  async #betweenPictures(page, timeout, press) {
    const { ready, release } = this.finger(page);
    try {
      await within(ready, timeout);
      await press();
    } finally {
      release();
    }
  }

  async #eachTryBetweenPictures(page, press) {
    let release = () => undefined;
    const ready = () => {
      release();
      const turn = this.finger(page);
      release = turn.release;
      return turn.ready;
    };
    try {
      await beforeEachTry(page, ready, press);
    } finally {
      release();
    }
  }

  async #click(page, request, target, ask) {
    const timeout = request.actionTimeoutMs;
    const file = request.upload ? this.#uploads.pathFor(request.upload, page) : null;
    let choice = null;
    const heard = (chooser) => {
      choice = chooser;
      this.#navigations.look();
    };
    page.on("filechooser", heard);
    try {
      await this.#acting(page, request, async () => {
        const how = await ask("press");
        if (file && how.chooses) return target.setInputFiles(file, { timeout });
        await this.#press(target, request, ask, how);
        if (!file) return;
        if (!(await this.#navigations.until(() => choice !== null, timeout)))
          throw new BrowserError(
            "BROWSER_ACTION_FAILED",
            "it was pressed, but it did not ask for a file",
          );
        await choice.setFiles(file, { timeout });
      });
      if (choice && !file) throw new BrowserError("BROWSER_FILE_WANTED");
    } finally {
      page.off("filechooser", heard);
    }
  }

  async #vaultCheck(request) {
    const page = this.page();
    let origin;
    try {
      const url = new URL(page.url());
      if (url.protocol !== "https:") throw new Error("scheme");
      origin = url.origin;
    } catch {
      throw new BrowserError("VAULT_PAGE_NOT_HTTPS");
    }
    const described = [];
    let maximumLength = null;
    for (const name of VAULT_FIELDS) {
      const ref = request.fields[name];
      if (ref === undefined) continue;
      const target = await this.#locate(page, ref, request);
      const facts = await target.evaluate(describeVaultTarget);
      const textual =
        facts.tag === "TEXTAREA" || (facts.tag === "INPUT" && TEXT_INPUT_TYPES.has(facts.type));
      const fits = PASSWORD_FIELDS.has(name)
        ? facts.tag === "INPUT" && facts.type === "password"
        : name === "username"
          ? textual && facts.tag === "INPUT"
          : textual || (facts.tag === "INPUT" && facts.type === "password");
      if (!fits) throw new BrowserError("VAULT_FIELD_NOT_ALLOWED", name);
      if (!facts.inDocument || !facts.visible || facts.disabled)
        throw new BrowserError("VAULT_FIELD_NOT_ALLOWED", name);
      if (facts.formOrigin !== origin) throw new BrowserError("VAULT_FORM_ELSEWHERE", name);
      described.push([name, ref, facts.tag, facts.type, facts.formOrigin, facts.formIndex]);
      if (PASSWORD_FIELDS.has(name) && facts.maximumLength !== null)
        maximumLength = Math.min(maximumLength ?? facts.maximumLength, facts.maximumLength);
    }
    const pageVersion = createHash("sha256")
      .update(JSON.stringify([page.url(), described]))
      .digest("hex");
    return { origin, pageVersion, maximumLength };
  }

  async #vaultFill(request) {
    const checked = await this.#vaultCheck(request);
    if (checked.origin !== request.origin || checked.pageVersion !== request.pageVersion)
      throw new BrowserError("VAULT_PAGE_CHANGED");
    const page = this.page();
    const before = page.url();
    const values = Object.values(request.values);
    const filled = [];
    const ordered = VAULT_FIELDS.filter((name) => request.fields[name] !== undefined);
    const secret = ordered.filter((name) => name !== "username");
    this.#keepSecret(secret.map((name) => request.values[name]));
    try {
      await this.#acting(page, request, async () => {
        for (const name of ordered) {
          const target = await this.#locate(page, request.fields[name], request);
          if (secret.includes(name)) await target.evaluate(hideValue, HIDDEN_ATTRIBUTE);
          const oneByOne = name === "code" && (await target.evaluate(takesOneCharacter));
          if (oneByOne) {
            await target.focus({ timeout: request.actionTimeoutMs });
            await page.keyboard.type(request.values[name]);
          } else await target.fill(request.values[name], { timeout: request.actionTimeoutMs });
          filled.push(target);
        }
        if (request.submit)
          await filled
            .at(-1)
            .press("Enter", { timeout: request.actionTimeoutMs, noWaitAfter: true });
      });
    } catch (error) {
      if (!page.isClosed() && page.url() === before)
        for (const target of filled) await target.fill("").catch(() => undefined);
      throw new BrowserError(
        error instanceof BrowserError ? error.code : "BROWSER_ACTION_FAILED",
        error instanceof BrowserError ? error.detail : firstLine(error),
      );
    }
    await this.#signIns
      ?.remember([new URL(request.origin).hostname.toLowerCase()])
      .catch(() => undefined);
    const result = await this.#result(request, true);
    return {
      ...result,
      page: {
        url: maskSecrets(result.page.url, values),
        title: maskSecrets(result.page.title, values),
      },
      text: maskSecrets(result.text, values),
      filled: ordered,
    };
  }

  async #pay(request) {
    const { action, payment: agreed, quotes } = request;
    if (action === "pay_check") await this.#ready(request, Date.now());
    const page = this.page();
    const result = await this.#result(request, true);
    const text = this.#wholeText;
    const ref = agreed ? refsOfButton(text, agreed.button)[0] : request.ref;
    const found = ref ? await this.#paymentAt(page, text, ref, quotes) : null;
    if (action === "pay_check") {
      if (!found && !agreed) throw new BrowserError("BROWSER_REF_UNKNOWN", ref);
      const fresh = agreed ? await this.#openedAfresh(request) : null;
      return { ...result, payment: found, pageVersion: versionOf(text), ...(fresh ?? {}) };
    }
    if (!found || !samePayment(found, agreed)) return { ...result, pressed: false };
    const pressing = { ...request, ref };
    this.#current = pressing;
    const ask = this.#asker(page, pressing, pressing);
    const { problem } = await ask("inTheWay").catch((error) => ({ problem: error.detail }));
    if (problem) return { ...result, pressed: false, problem };
    await this.#sendOnce(page);
    await this.#click(page, pressing, await this.#locate(page, ref, request), ask);
    return { ...(await this.#result(pressing, true)), pressed: true };
  }

  async #sendOnce(page) {
    await this.#sendAsUsual();
    this.#oneSend = new OneSend(page, (host) => this.#home.oneLine(host));
    await this.#oneSend.start();
  }

  async #sendAsUsual() {
    const last = this.#oneSend;
    this.#oneSend = null;
    await last?.stop();
  }

  async #paymentAt(page, text, ref, quotes) {
    const frame = this.#frameOf(page, ref);
    const target = frame.locator(`[${REF_ATTRIBUTE}="${ref}"]`);
    if ((await target.count()) !== 1) return null;
    return paymentOn({
      url: page.url(),
      text,
      button: describedIn(text, ref),
      target: await target.evaluate(paymentTarget),
      quotes,
    });
  }

  async #openedAfresh(request) {
    const { payment: agreed, quotes, actionTimeoutMs, navigationTimeoutMs, settleMs } = request;
    const page = await this.#home.context.newPage();
    try {
      await page.goto(agreed.url, { waitUntil: "domcontentloaded", timeout: navigationTimeoutMs });
      const until = Date.now() + actionTimeoutMs;
      let seen = null;
      for (;;) {
        const text = (
          await Promise.all(
            page
              .frames()
              .map(async (frame, index) =>
                partOf(frame, index, await this.#snapshot(frame, index, request)),
              ),
          )
        )
          .filter(Boolean)
          .join("\n");
        const [ref] = refsOfButton(text, agreed.button);
        const payment = ref ? await this.#paymentAt(page, text, ref, quotes) : null;
        if (payment) seen = { payment, text, pageVersion: versionOf(text) };
        if ((payment && samePayment(payment, agreed)) || Date.now() >= until)
          return seen ? { fresh: seen } : null;
        await new Promise((resolve) => setTimeout(resolve, settleMs));
      }
    } catch {
      return null;
    } finally {
      await page.close({ runBeforeUnload: false }).catch(() => undefined);
    }
  }

  #frameOf(page, ref) {
    const match = REF_PATTERN.exec(ref);
    const frameIndex = match?.[1] ? Number(match[1]) : 0;
    const frame = frameIndex === 0 ? page.mainFrame() : page.frames()[frameIndex];
    if (!frame) throw new BrowserError("BROWSER_REF_UNKNOWN", ref);
    return frame;
  }

  async #locate(page, ref, request) {
    const frame = this.#frameOf(page, ref);
    const locator = frame.locator(`[${REF_ATTRIBUTE}="${ref}"]`);
    if ((await within(locator.count(), request.actionTimeoutMs, 0)) !== 1)
      throw new BrowserError("BROWSER_REF_UNKNOWN", ref);
    return locator;
  }

  async #settle(page, request, since = Date.now()) {
    const navigations = this.#navigations;
    const main = page.mainFrame();
    const waiting = () =>
      page.isClosed() ? [] : [...navigations.of(main), ...navigations.newTabsSince(since)];
    const done = await navigations.until(() => waiting().length === 0, request.navigationTimeoutMs);
    this.#hold(request);
    if (done) return;
    this.#unfinished = navigations.describe(waiting());
    if (navigations.of(main).length > 0) await this.#stopLoading(page);
  }

  async #ready(request, since) {
    const navigations = this.#navigations;
    const giveUpAt = Date.now() + request.navigationTimeoutMs;
    for (;;) {
      const page = this.openPage();
      if (!page) return;
      const main = page.mainFrame();
      const moved = () =>
        page.isClosed() || this.openPage() !== page || navigations.of(main).length > 0;
      await this.#calm(page, request, since, moved);
      this.#hold(request);
      if (!moved()) return;
      const latest = this.openPage();
      if (latest) await this.#settle(latest, request, since);
      if (this.#unfinished || Date.now() >= giveUpAt) return;
    }
  }

  async #calm(page, request, since, moved) {
    const navigations = this.#navigations;
    const showBy = Date.now() + request.actionTimeoutMs;
    for (;;) {
      if (await navigations.until(moved, request.settleMs)) return;
      const asked = this.#loading.since(page, since);
      const quietAt = Date.now();
      const left = showBy - quietAt;
      if (left <= 0) return;
      if (asked.length > 0)
        await navigations.until(() => moved() || !this.#loading.anyOf(asked), left);
      else if (moved()) return;
      else if (
        (await this.#shows(page, request, left)) &&
        this.#loading.askedNothingSince(page, quietAt)
      )
        return;
    }
  }

  #shows(page, request, ms) {
    return within(
      page.evaluate(shownOnceIdle(request.settleMs)).catch(() => true),
      ms,
      true,
    );
  }

  async #stopLoading(page) {
    if (page.isClosed()) return;
    const channel = await this.#context.newCDPSession(page).catch(() => null);
    await channel?.send("Page.stopLoading").catch(() => undefined);
    await channel?.detach().catch(() => undefined);
  }

  async #afterwards(page, request, since) {
    const navigations = this.#navigations;
    const main = page.mainFrame();
    const moving = () => page.isClosed() || navigations.of(main).length > 0;
    const tabbing = () =>
      page.isClosed() ||
      navigations.newTabsSince(since).length > 0 ||
      navigations.arrivedSince(since);
    await Promise.race([
      page
        .evaluate(() => new Promise((resolve) => setTimeout(resolve)))
        .then(() => page.evaluate(() => null))
        .catch(() => undefined),
      navigations.until(moving, request.actionTimeoutMs),
    ]);
    this.#hold(request);
    if (navigations.tabAskedSince(page, since))
      await navigations.until(tabbing, request.actionTimeoutMs);
    await this.#settle(page, request, since);
    const latest = this.openPage();
    if (latest && latest !== page) await this.#settle(latest, request, since);
  }

  async #acting(page, request, act) {
    const before = page.url();
    const since = Date.now();
    try {
      const touching = act();
      this.#touching = touching.catch(() => undefined);
      await touching;
      await this.#afterwards(page, request, since);
    } catch (error) {
      if (error instanceof BrowserError) throw error;
      throw new BrowserError("BROWSER_ACTION_FAILED", firstLine(error));
    }
    const settle = request.actionTimeoutMs;
    await page.waitForLoadState("domcontentloaded", { timeout: settle }).catch(() => undefined);
    const latest = this.page();
    if (latest !== page || latest.url() !== before)
      await latest.waitForLoadState("domcontentloaded", { timeout: settle }).catch(() => undefined);
    await this.#ready(request, since);
    this.#throwIfDenied();
  }

  async #navigate(page, request, go, showWithinMs = null) {
    const watch = watchRequests(this.#context);
    const since = Date.now();
    const arrive = async () => {
      await this.#goPast(page, request, go);
      await this.#parsed(page, request, since);
      await this.#ready(request, since);
    };
    try {
      const arriving = arrive();
      if (showWithinMs !== null) await this.#shownWithin(page, arriving, showWithinMs);
      await arriving;
    } catch (error) {
      const summary = watch.summary();
      this.#hold(request);
      await this.#stopLoading(page);
      this.#throwIfDenied();
      if (error instanceof NothingShown) throw new NothingShown(`${error.detail}${summary}`);
      throw new BrowserError("BROWSER_NAVIGATION_FAILED", `${firstLine(error)}${summary}`);
    } finally {
      watch.stop();
    }
    this.#throwIfDenied();
  }

  async #shownWithin(page, arriving, ms) {
    const over = arriving.then(
      () => true,
      () => true,
    );
    const shown = this.#sight.until(() => this.#sight.shows(page), ms);
    if (!(await Promise.race([over, shown])))
      throw new NothingShown(`nothing to see after ${Math.round(ms / 1000)} s`);
  }

  async #parsed(page, request, since) {
    const navigations = this.#navigations;
    const loading = this.#loading;
    const giveUpAt = since + request.navigationTimeoutMs;
    let parsed = false;
    void page.waitForLoadState("domcontentloaded", { timeout: request.navigationTimeoutMs }).then(
      () => {
        parsed = true;
        navigations.look();
      },
      () => undefined,
    );
    const over = () => parsed || page.isClosed();
    for (;;) {
      const now = Date.now();
      const pending = loading.pendingOf(page);
      const arriving = pending.some(
        (asked) => asked.isNavigationRequest() && frameOf(asked) === page.mainFrame(),
      );
      const lookAgainAt = arriving
        ? giveUpAt
        : Math.min(giveUpAt, loading.movedAt(page) + request.actionTimeoutMs);
      if (over()) return;
      if (now >= lookAgainAt) {
        this.#stillLoading = pending;
        return;
      }
      await navigations.until(over, Math.min(lookAgainAt - now, request.settleMs));
      this.#hold(request);
    }
  }

  async #goPast(page, request, go) {
    const navigations = this.#navigations;
    const main = page.mainFrame();
    const giveUpAt = Date.now() + request.navigationTimeoutMs;
    const left = () => Math.max(1, giveUpAt - Date.now());
    const asked = () => navigations.begun(main)[0];
    const onItsWay = () => navigations.of(main).some(([other]) => other === asked()?.request);
    const overtaken = () => navigations.begun(main).length > 1;
    for (;;) {
      navigations.startOver();
      const since = Date.now();
      const brought = () => this.#downloads.since(since);
      try {
        await go(left());
        return;
      } catch (error) {
        this.#hold(request);
        if (DOWNLOAD_ERRORS.some((words) => error?.message?.includes(words)))
          if (await navigations.until(brought, request.actionTimeoutMs)) return;
        if (!INTERRUPTED_ERRORS.some((words) => error?.message?.includes(words))) throw error;
        await navigations.until(() => !onItsWay(), left());
        if (Number.isInteger(asked()?.status)) return;
        if (!(await navigations.until(overtaken, request.settleMs))) throw error;
        if (Date.now() >= giveUpAt) throw error;
      }
    }
  }

  async #facts(page, request) {
    const url = this.#addressOf(page);
    if (this.#popUps.open?.page === page)
      return { url, title: this.#seen.url === url ? this.#seen.title : "" };
    this.#seen = { url, title: this.#hide(await titleOf(page, request)) };
    return this.#seen;
  }

  async #result(request, withText) {
    const page = this.page();
    const popUps = this.#popUps;
    const asking = popUps.open !== null;
    const sites = await this.#signedInSites();
    if ((await this.#standing(page, request, sites)).withheld)
      return { ok: true, ...(await this.#standing(page, request, sites)), blockedHosts: [] };
    let text = "";
    let downloads = [];
    if (withText) {
      const limitBytes = request.maxDownloadBytes ?? 0;
      if (!asking) await this.#downloads.settle(limitBytes, request.navigationTimeoutMs);
      downloads = await this.#downloads.tell(limitBytes);
      const parts = popUps.takeNotices();
      if (this.#stillLoading) parts.push(describeStillLoading(this.#stillLoading));
      if (asking) parts.push(popUps.describe());
      else
        for (const [index, frame] of page.frames().entries()) {
          this.#hold(request);
          const host = index === 0 ? "" : hostOf(frame.url());
          const site = index === 0 ? null : sites(host);
          if (site !== null && !mayUse(request, host, site)) {
            parts.push(`[frame f${index} signed in to ${site}, not shown]`);
            continue;
          }
          const content = await this.#snapshot(frame, index, request);
          if (content) parts.push(partOf(frame, index, content));
        }
      text = this.#hide(parts.join("\n"));
      this.#wholeText = text;
    }
    const offset = request.around
      ? offsetAround(text, request.around, request.maxTextChars)
      : (request.offset ?? 0);
    const focused = withText && !asking ? await this.#focused(page, request) : null;
    return {
      ok: true,
      ...(await this.#standing(page, request, sites)),
      ...(withText ? textWindow(text, offset, request.maxTextChars) : {}),
      ...(focused ? { focused } : {}),
      ...(request.describe
        ? {
            described: Object.fromEntries(
              request.describe.map((ref) => [ref, describedIn(text, ref)]),
            ),
          }
        : {}),
      ...(asking ? { popUp: true } : {}),
      ...(downloads.length > 0 ? { downloads } : {}),
      ...(this.#unfinished ? { unfinished: this.#unfinished } : {}),
      blockedHosts: [...this.#blocked].sort(),
    };
  }

  async #focused(page, request) {
    for (const frame of page.frames()) {
      const { ref, inFrame } = await within(
        frame.evaluate(focusedRef, { attribute: REF_ATTRIBUTE }).catch(() => ({ ref: null })),
        request.settleMs,
        { ref: null },
      );
      if (ref || (frame === page.mainFrame() && !inFrame)) return ref;
    }
    return null;
  }

  async #snapshot(frame, index, request) {
    const navigations = this.#navigations;
    const taken = frame
      .evaluate(snapshotScript, {
        attribute: REF_ATTRIBUTE,
        hidden: HIDDEN_ATTRIBUTE,
        prefix: index === 0 ? "" : `f${index}`,
      })
      .catch(() => "");
    if (index === 0) {
      const content = await within(taken, request.navigationTimeoutMs, null);
      if (content === null) this.#unfinished ??= `${hostOf(frame.url())} page not responding`;
      return content ?? "";
    }
    const stuck = navigations
      .until(() => navigations.of(frame).length > 0, request.actionTimeoutMs)
      .then(() => "");
    return Promise.race([taken, stuck]);
  }
}

function firstLine(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0].slice(0, 300);
}

function failure(error) {
  if (error instanceof BrowserError)
    return {
      ok: false,
      error: { code: error.code, ...(error.detail ? { detail: error.detail } : {}) },
    };
  return { ok: false, error: { code: "BROWSER_FAILED", detail: firstLine(error) } };
}

async function daemonAlive(pid) {
  const command = await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "");
  const parts = command.split("\0");
  return parts.includes(fileURLToPath(import.meta.url)) && parts.includes("serve");
}

async function claimDaemon(files) {
  let lost = false;
  const lock = path.join(files.root, "daemon.pid");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await writeFile(lock, String(process.pid), { flag: "wx", mode: 0o600 });
      return { lost };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const owner = Number(await readFile(lock, "utf8").catch(() => ""));
      if (
        Number.isSafeInteger(owner) &&
        owner > 0 &&
        owner !== process.pid &&
        (await daemonAlive(owner))
      )
        return null;
      trace("daemon.lost");
      lost = true;
      await rm(lock, { force: true });
    }
  }
  return null;
}

export class LiveView {
  #session;
  #socket;
  #frame;
  #cdp = null;
  #page = null;
  #picture = null;
  #flight = new Flight();
  #zoom = 1;
  #mode = "view";
  #lookingFor = null;
  #pressed = null;
  #focusAsked = 0;
  #pointed = null;
  #ended = false;
  #buffer = "";
  #inbox = new Inbox({
    run: (item, turn) => this.#take(item, turn),
    answers: () => this.#pageAnswers(),
  });
  #finger = 0;
  #touchedAt = null;
  #lastHand = null;
  #edge = new EdgeSwipe();
  #control;
  #controlTimers = [];
  #answers = false;
  #picking = null;
  #asked = null;
  #popUpsSeen = 0;
  #maxFileBytes;
  #choosing = null;
  #kept = null;
  #showing = false;

  constructor(session, socket, frame) {
    this.#session = session;
    this.#socket = socket;
    this.#frame = { maxWidth: frame.maxWidth, maxHeight: frame.maxHeight, quality: frame.quality };
    this.#control = { limitMs: frame.controlLimitMs, warnMs: frame.controlWarnMs };
    this.#maxFileBytes = frame.maxFileBytes ?? 0;
    socket.on("data", (chunk) => this.feed(chunk));
    socket.on("close", () => this.end("closed"));
  }

  async start() {
    const page = this.#session.watch(this);
    if (page) await this.#attachOnceActive(page);
    this.#send({ type: "ready", mode: this.#mode, page: { url: page?.url() ?? "" } });
    this.tell(this.#session.sight.report());
  }

  get showing() {
    return this.#showing;
  }

  tell(state) {
    const { address } = this.#session.sight;
    this.#send({
      type: "state",
      state: { ...state, ...(address ? { url: this.#session.withoutSecret(address) } : {}) },
    });
    if (!this.#session.sight.picture) this.#showing = false;
    else this.showKept();
  }

  showKept() {
    if (!this.#kept) return;
    const { document, message, drawing } = this.#kept;
    const { sight } = this.#session;
    if (document === sight.document && !sight.drew(drawing)) {
      this.#picture?.again();
      return;
    }
    this.#kept = null;
    if (document !== sight.document) return;
    this.#send(message);
    this.#flight.sent(message.data.length);
  }

  #offer(page, picture, drawing) {
    const { sight } = this.#session;
    const { document } = sight;
    const message = { type: "frame", mimeType: "image/jpeg", ...picture, url: page.url() };
    const { picture: shown } = sight;
    const sure = shown && sight.drew(drawing);
    this.#kept = sure ? null : { document, message, drawing };
    if (sure) this.#send(message);
    else if (shown) this.#picture?.again();
    return sure;
  }

  feed(chunk) {
    this.#buffer += chunk;
    if (this.#buffer.length > LIVE_MESSAGE_LIMIT && !this.#buffer.includes("\n")) {
      this.end("message_too_large");
      return;
    }
    for (;;) {
      const end = this.#buffer.indexOf("\n");
      if (end < 0) return;
      const line = this.#buffer.slice(0, end);
      this.#buffer = this.#buffer.slice(end + 1);
      if (line.trim()) this.#receive(line);
    }
  }

  #receive(line) {
    let message;
    try {
      message = validateLiveInput(JSON.parse(line));
    } catch (error) {
      const code = error.code ?? "BROWSER_INPUT_INVALID";
      trace("live.refused", { code });
      this.#send({ type: "refused", reason: code });
      return;
    }
    const seen = this.#popUpsSeen;
    const blocked = this.#session.popUp !== null;
    if (blocked && (message.type === "answer" || message.type === "control")) {
      void this.#handle(message).catch(() => undefined);
      return;
    }
    if (message.type === "ack") {
      this.#landed();
      return;
    }
    this.#inbox.put({ message, seen, blocked, at: Date.now(), ...this.#fingerOf(message) });
  }

  #landed() {
    this.#showing = this.#session.sight.picture;
    if (this.#picture) this.#picture.landed();
    else this.#flight.landed();
  }

  #fingerOf({ type, phase, x, y }) {
    if (type !== "press" && type !== "tap") return {};
    if (phase === "down" || type === "tap") {
      this.#finger += 1;
      this.#touchedAt = { x, y, far: false };
    }
    const from = this.#touchedAt;
    if (!from) return {};
    const { width, height } = this.#size;
    const away = Math.hypot(((x ?? from.x) - from.x) * width, ((y ?? from.y) - from.y) * height);
    from.far ||= away * this.#zoom >= FINGER_DRAGS_AFTER;
    return { finger: this.#finger, far: from.far };
  }

  async #take({ message, seen, blocked, at }, turn) {
    const pointsAt = message.type === "tap" || message.phase === "down";
    const covered = blocked || seen !== this.#popUpsSeen;
    if (pointsAt && covered) {
      trace("live.refused", { code: "BROWSER_POP_UP" });
      return;
    }
    await traceTouch(message, () => this.#handle(message, turn, at), {
      stuckAfterMs: LIVE_STUCK_MS,
    });
  }

  async #pageAnswers() {
    const cdp = this.#cdp;
    if (!cdp) return true;
    return answeredWithin(cdp.send("Runtime.evaluate", { expression: "0" }), PAGE_SILENT_MS);
  }

  get answers() {
    return this.#answers;
  }

  askPopUp() {
    const popUp = this.#session.popUp;
    if (!popUp || this.#asked?.popUp === popUp) return;
    this.#popUpsSeen += 1;
    const { dialog } = popUp;
    this.#ask(
      {
        kind: dialog.type(),
        host: hostOf(popUp.page?.url() ?? ""),
        message: dialog.message(),
        value: popUp.typed,
      },
      {
        popUp,
        page: popUp.page,
        answer: (value) => this.#session.answerPopUp(popUp, value),
      },
    );
  }

  #ask(question, asked) {
    this.#stopAsking();
    const id = randomUUID();
    this.#asked = { id, ...asked };
    this.#send({ type: "ask", id, ...question });
  }

  #stopAsking() {
    const asked = this.#asked;
    if (!asked) return;
    this.#asked = null;
    this.#send({ type: "asked", id: asked.id });
    void asked.leave?.();
  }

  async #answer({ id, value }) {
    const asked = this.#asked;
    if (!asked || asked.id !== id) return;
    this.#asked = null;
    let failed = false;
    try {
      await asked.answer(value);
    } catch {
      failed = true;
      void asked.leave?.();
    }
    this.#send({ type: "asked", id, ...(failed ? { failed } : {}) });
    if (this.#answers) this.askPopUp();
  }

  #askPicker(element, { kind, box, options, value, min, max }, offset) {
    const around = { ...box, x: box.x + offset.x, y: box.y + offset.y };
    this.#send({ type: "focus", editable: false });
    this.#ask(
      {
        kind,
        box: this.#share(around, this.#size),
        ...(kind === "choose" ? { options } : { value, min, max }),
      },
      {
        page: this.#page,
        answer: async (chosen) => {
          if (chosen === null) return;
          const timeout = LIVE_ANSWER_TIMEOUT_MS;
          if (kind !== "choose") await element.fill(chosen, { timeout });
          else if (options.some((option) => option.selected && option.value === chosen)) return;
          else await element.selectOption({ index: Number(chosen) }, { timeout });
        },
      },
    );
  }

  #askFiles = (chooser) => {
    void this.#askForFiles(chooser).catch(() => undefined);
  };

  async #askForFiles(chooser) {
    const { x, y } = this.#pointed ?? { x: 0, y: 0 };
    const accept = (await chooser.element().getAttribute("accept")) ?? "";
    if (!this.#answers) return;
    const ids = [];
    this.#ask(
      {
        kind: "file",
        box: this.#share({ x, y, width: 1, height: 1 }, this.#size),
        accept,
        multiple: chooser.isMultiple(),
        maxBytes: this.#maxFileBytes,
      },
      {
        page: chooser.page(),
        take: async ({ file, name, offset, data }) => {
          ids[file] ??= randomUUID().replaceAll("-", "");
          const { bytes } = await this.#session.takeOwnerFile({
            id: ids[file],
            name,
            offset,
            data,
          });
          if (bytes > this.#maxFileBytes) throw new BrowserError("BROWSER_INPUT_INVALID", "data");
        },
        answer: async (value) => {
          if (value === null) return this.#session.dropOwnerFiles(ids.filter(Boolean));
          await this.#session.giveOwnerFiles(chooser, ids, LIVE_ANSWER_TIMEOUT_MS);
        },
        leave: () => this.#session.dropOwnerFiles(ids.filter(Boolean)),
      },
    );
  }

  async #takeFile(message) {
    const asked = this.#asked;
    if (!asked?.take || asked.id !== message.id) return;
    try {
      await asked.take(message);
    } catch {
      if (this.#asked !== asked) return;
      this.#asked = null;
      void asked.leave();
      this.#send({ type: "asked", id: asked.id, failed: true });
    }
  }

  #listen(page) {
    const choosing = this.#answers && this.#maxFileBytes > 0 ? page : null;
    if (choosing === this.#choosing) return;
    this.#choosing?.off("filechooser", this.#askFiles);
    choosing?.on("filechooser", this.#askFiles);
    this.#choosing = choosing;
  }

  #setAnswers(answers) {
    this.#answers = answers;
    if (!answers) this.#stopAsking();
    if (this.#page) this.#listen(this.#page);
  }

  follow(page) {
    if (this.#ended || page === this.#page) return;
    void this.#attachOnceActive(page);
  }

  async #attachOnceActive(page) {
    const until = Date.now() + ATTACH_WITHIN_MS;
    do {
      const failed = await this.#attach(page).then(
        () => null,
        (error) => error,
      );
      if (!failed || this.#ended || page !== this.#page) return;
      if (page.isClosed()) {
        const next = this.#session.openPage();
        if (next && next !== page) this.follow(next);
        return;
      }
      if (Date.now() > until) {
        trace("live.lost", { why: firstLine(failed) });
        this.end("page_lost");
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, ATTACH_AGAIN_MS));
    } while (!this.#ended && page === this.#page);
  }

  yieldControl(reason) {
    this.#clearControlTimers();
    this.#setAnswers(false);
    this.#letGo();
    if (this.#mode === "view") return;
    this.#mode = "view";
    this.#send({ type: "control", mode: "view", reason });
  }

  #clearControlTimers() {
    for (const timer of this.#controlTimers) clearTimeout(timer);
    this.#controlTimers = [];
  }

  #startControlTimers() {
    this.#clearControlTimers();
    const { limitMs, warnMs } = this.#control;
    if (warnMs > 0)
      this.#controlTimers.push(
        setTimeout(
          () =>
            this.#send({
              type: "notice",
              reason: "control_ending",
              secondsLeft: Math.round(warnMs / 1000),
            }),
          limitMs - warnMs,
        ),
      );
    this.#controlTimers.push(
      setTimeout(() => {
        this.#session.giveBack(this);
        this.yieldControl("time_limit");
      }, limitMs),
    );
  }

  end(reason) {
    if (this.#ended) return;
    this.#clearControlTimers();
    this.#letGo();
    this.#setAnswers(false);
    this.#ended = true;
    this.#session.unwatch(this);
    this.#cdp = null;
    this.#picture?.stop();
    this.#picture = null;
    trace("live.line", this.#flight.told());
    if (!this.#socket.destroyed) this.#socket.end(`${JSON.stringify({ type: "end", reason })}\n`);
  }

  #send(message) {
    if (!this.#ended && !this.#socket.destroyed) this.#socket.write(`${JSON.stringify(message)}\n`);
  }

  async #attach(page) {
    this.#picture?.stop();
    this.#picture = null;
    this.#cdp = null;
    if (page !== this.#page) this.#leftPage();
    this.#page = page;
    this.#listen(page);
    const cdp = await page.context().newCDPSession(page);
    if (this.#ended) {
      await cdp.detach().catch(() => undefined);
      return;
    }
    this.#cdp = cdp;
    const picture = new Picture(cdp, {
      size: this.#frame,
      shape: () => this.#session.shapeOf(page),
      flight: this.#flight,
      document: () => this.#session.sight.document,
      offer: (taken, drawing) => this.#offer(page, taken, drawing),
      sharp: (wanted) => this.#session.sharp(page, cdp, { format: "jpeg", ...wanted }),
      finger: () => this.#session.finger(page),
    });
    this.#picture = picture;
    try {
      await picture.start();
    } catch (error) {
      await cdp.detach().catch(() => undefined);
      throw error;
    }
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame() && cdp === this.#cdp) this.#leftPage();
    });
    page.once("close", () => {
      if (page !== this.#page) return;
      this.#stopAsking();
      const next = this.#session.openPage();
      if (next) this.follow(next);
    });
  }

  #leftPage() {
    if (this.#asked && !this.#asked.popUp) this.#stopAsking();
  }

  async #handle(message, turn = new Turn(), at = Date.now()) {
    const cdp = this.#cdp;
    if (message.type === "again") {
      if (!this.#session.openAgain()) this.#send({ type: "refused", reason: "BROWSER_BUSY" });
      return;
    }
    if (message.type === "frame") {
      this.#frame = {
        maxWidth: message.maxWidth,
        maxHeight: message.maxHeight,
        quality: message.quality,
      };
      void this.#picture?.resize(this.#frame).catch(() => undefined);
      return;
    }
    if (message.type === "control") {
      this.#lookingFor = null;
      if (message.mode === "takeover") {
        this.#setAnswers(message.asks === true);
        await this.#session.takeOver(this);
        this.#startControlTimers();
      } else {
        this.#clearControlTimers();
        this.#letGo();
        this.#setAnswers(false);
        this.#session.giveBack(this);
      }
      this.#mode = message.mode;
      this.#send({
        type: "control",
        mode: this.#mode,
        ...(message.mode === "takeover"
          ? { secondsLeft: Math.round(this.#control.limitMs / 1000) }
          : {}),
      });
      if (message.mode === "takeover") {
        if (this.#answers) this.askPopUp();
        if (message.spot) void this.#reportSpot(message.spot);
        this.#reportFocus(cdp);
      }
      return;
    }
    if (this.#mode !== "takeover") {
      trace("live.refused", { action: message.type, code: "BROWSER_NOT_IN_CONTROL" });
      this.#send({ type: "refused", reason: "BROWSER_NOT_IN_CONTROL" });
      return;
    }
    if (message.type === "answer") return this.#answer(message);
    if (message.type === "file") return this.#takeFile(message);
    if (message.type === "shape") {
      if (await this.#session.reshape(message.screen, message.desk))
        await this.#attachOnceActive(this.#page);
      return;
    }
    if (!cdp || !this.#picture) return;
    const goesOn = message.type === "press" && message.phase !== "down";
    if (!goesOn && this.#session.sight.showsAnotherPage) {
      trace("live.refused", { action: message.type, code: "BROWSER_PAGE_LEFT" });
      return;
    }
    this.#picture?.touched();
    this.#session.ownerTouched();
    this.#lookingFor = null;
    if (message.type === "tap") {
      await this.#pressDown(cdp, message, turn, at);
      await this.#pressUp(cdp, message, turn, at);
      return;
    }
    if (message.type === "press") {
      const { holds, goesBack, first } = this.#fromTheEdge(message);
      if (goesBack) {
        trace("live.back");
        await this.#session.stepBack(this.#page, cdp);
      }
      if (holds) return;
      if (first) await this.#pressDown(cdp, first, turn, at);
      if (message.phase === "down") await this.#pressDown(cdp, message, turn, at);
      else if (message.phase === "move") await this.#pressMove(cdp, message, turn, at);
      else await this.#pressUp(cdp, message, turn, at);
      return;
    }
    if (message.type === "scroll") {
      if (!this.#pressed) await turn.until(this.#measureZoom(cdp));
      const { x, y } = this.#onPage(message);
      const { width, height } = this.#session.shapeOf(this.#page);
      const scrolling = cdp.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x,
        y,
        deltaX: message.dx * width,
        deltaY: message.dy * height,
      });
      await turn.until(scrolling);
      return;
    }
    if (message.type === "text") {
      this.#session.ownerTyped();
      await turn.until(cdp.send("Input.insertText", { text: message.text }));
      return;
    }
    await turn.until(this.#page.keyboard.press(message.key));
    this.#reportFocus(cdp);
  }

  #fromTheEdge(message) {
    const page = this.#page;
    if (!this.#session.touches(page)) return {};
    return this.#edge.take(message, this.#session.screenOf(page));
  }

  #onPage({ x = 0, y = 0 }) {
    const { width, height } = this.#size;
    return { x: x * width, y: y * height };
  }

  get #size() {
    const { width, height } = this.#session.shapeOf(this.#page);
    return { x: 0, y: 0, width: width / this.#zoom, height: height / this.#zoom };
  }

  async #measureZoom(cdp) {
    const measuring = cdp.send("Page.getLayoutMetrics").catch(() => null);
    const metrics = await this.#session.unlessLeaving(measuring, this.#control.limitMs);
    if (metrics) this.#zoom = metrics.cssVisualViewport.scale || 1;
  }

  async #pressDown(cdp, message, turn, at) {
    if (this.#pressed) await this.#pressUp(cdp, this.#pressed.message, turn, at);
    const page = this.#page;
    const aiming = this.#aim(cdp, message);
    const { outcome, value: held = null } = await turn.until(aiming);
    const slidesAtOnce = outcome === "hurried" && this.#session.touches(page);
    if (outcome !== "done" && !slidesAtOnce)
      void aiming.then((late) => late?.hold.evaluate(releasePickers)).catch(() => undefined);
    if (outcome === "overtaken" || page !== this.#page || cdp !== this.#cdp) {
      trace("live.overtaken", { why: "waiting_to_press" });
      this.#picture?.fingerUp();
      return;
    }
    const { x, y } = this.#onPage(message);
    this.#lastHand?.leave();
    const hand = this.#session.touches(page) ? this.#newFinger(page) : mouseOn(cdp);
    this.#lastHand = hand;
    this.#pointed = { x, y };
    const pressed = {
      hand,
      x,
      y,
      held,
      from: { x, y },
      message,
      scrolls: false,
      scrolledAt: this.#picture?.scrolled,
      settling: null,
      switching: Promise.resolve(),
    };
    void held?.byMouse.then((only) => {
      held.onlyMouse = only;
    });
    this.#pressed = pressed;
    if (slidesAtOnce) {
      this.#glide(pressed, x, y, at);
      void aiming.then((late) => this.#foundLate(cdp, pressed, late)).catch(() => undefined);
      return;
    }
    const pressing = hand
      .hover(x, y)
      .then(() => hand.down(x, y))
      .then(() => this.#pressUntilFelt(pressed, x, y));
    const { outcome: felt } = await turn.until(pressing, { hurries: false });
    if (felt === "overtaken") this.#dropPress(pressed);
  }

  #newFinger(page) {
    return fingerOn(() => page.context().newCDPSession(page));
  }

  #glide(pressed, x, y, at) {
    trace("live.glide", { from: pressed.moved ? "moving" : "start" });
    pressed.hand.glide(x, y, at);
  }

  async #foundLate(cdp, pressed, held) {
    if (!held) return;
    const byMouse = await this.#session.unlessLeaving(held.byMouse, this.#control.limitMs);
    held.onlyMouse = byMouse === true;
    if (this.#pressed === pressed) {
      pressed.held = held;
      this.#handToMouse(cdp, pressed);
      return;
    }
    await pressed.lifting;
    const lifted = this.#pressed === null && this.#lastHand === pressed.hand;
    if (lifted && cdp === this.#cdp) this.#handToMouse(cdp, { ...pressed, held, lifted });
    await held.hold.evaluate(releasePickers);
  }

  #handToMouse(cdp, pressed) {
    const { hand: finger, held, from, x, y, lifted } = pressed;
    if (!finger.gliding || !held?.onlyMouse || !this.#isFar(pressed, x, y)) return;
    if (this.#movesThePage(pressed, x, y)) return;
    const mouse = mouseOn(cdp);
    this.#lastHand = mouse;
    const wanted = () =>
      lifted ? this.#pressed === null && this.#lastHand === mouse : this.#pressed === pressed;
    const switching = finger
      .letGo()
      .then(() => (lifted && wanted() ? this.#picture?.fingerDown() : undefined))
      .then(() => this.#mouseDown(mouse, held, from, wanted))
      .then(() => mouse.move(x, y))
      .then(() => (lifted ? mouse.up(x, y) : undefined))
      .finally(() => {
        if (lifted && wanted()) this.#picture?.fingerUp();
      });
    Object.assign(pressed, { hand: mouse, switching, settling: switching });
    switching.catch(() => undefined);
  }

  async #mouseDown(mouse, { hold, aimed }, { x, y }, wanted) {
    const page = this.#page;
    const { limitMs } = this.#control;
    const lookWhere = () =>
      hold
        .evaluate(watchPointer)
        .then(() => mouse.hover(x, y))
        .then(() => hold.evaluate(pointedWithin, FELT_WITHIN_MS))
        .catch(() => undefined);
    const lands = await onceItLands({
      where: async () => (aimed ? this.#session.unlessLeaving(lookWhere(), limitMs) : undefined),
      aside: (pointed) => pointed === null || this.#feltAside(pointed, { aimed }),
      setRight: async (pointed) => {
        trace("live.mouse_aside", { pointed, aimed });
        this.#picture?.fingerUp();
        const redrawing = this.#session.redraw(page, this.#cdp).catch(() => undefined);
        await this.#session.unlessLeaving(redrawing, limitMs);
        if (wanted() && page === this.#page) await this.#picture?.fingerDown();
      },
    });
    if (lands && wanted() && page === this.#page) await mouse.down(x, y);
  }

  #isFar({ from }, x, y) {
    return Math.hypot(x - from.x, y - from.y) * this.#zoom >= MOUSE_TAKES_OVER_AFTER;
  }

  #dropPress(pressed) {
    if (this.#pressed !== pressed) return;
    trace("live.overtaken", { why: "pressing" });
    this.#pressed = null;
    this.#picture?.fingerUp();
    pressed.held?.hold.evaluate(releasePickers).catch(() => undefined);
  }

  async #aim(cdp, message) {
    await this.#picture?.fingerDown();
    await this.#measureZoom(cdp);
    await this.#picking;
    const { x, y } = this.#onPage(message);
    return this.#answers ? this.#held(x, y) : null;
  }

  async #pressMove(cdp, message, turn, at) {
    const pressed = this.#pressed;
    if (!pressed) return;
    const { x, y } = this.#onPage(message);
    if (!pressed.hand.gliding) {
      const { outcome } = await turn.until(this.#settleHand(cdp, pressed, x, y));
      if (outcome === "overtaken") return this.#dropPress(pressed);
      if (this.#pressed !== pressed) return;
    }
    const moving = pressed.switching.then(() => pressed.hand.move(x, y, at));
    const { outcome } = await turn.until(moving);
    if (this.#pressed !== pressed) return;
    if (outcome === "hurried" && this.#movesThePage(pressed, x, y)) {
      this.#glide(pressed, pressed.x, pressed.y, Date.now());
      await pressed.hand.move(x, y, at);
    } else if (outcome === "hurried") {
      const { outcome: later } = await turn.until(moving, { hurries: false });
      if (later === "overtaken") return this.#dropPress(pressed);
    } else if (outcome === "overtaken") return this.#dropPress(pressed);
    Object.assign(pressed, { x, y, moved: true, message });
    this.#handToMouse(cdp, pressed);
    this.#seeIfItScrolls(pressed);
  }

  #movesThePage({ hand, held, from, scrolls, scrolledAt }, x, y) {
    if (!hand.glide) return false;
    if (this.#picture !== null && this.#picture.scrolled !== scrolledAt) return true;
    if (!held?.onlyMouse) return scrolls;
    return Math.abs(x - from.x) > Math.abs(y - from.y) ? held.along.x : held.along.y;
  }

  #seeIfItScrolls(pressed) {
    if (pressed.scrolls || pressed.looking || pressed.hand.gliding || !pressed.held) return;
    pressed.looking = true;
    pressed.held.hold
      .evaluate(scrollsThePage)
      .then((scrolls) => Object.assign(pressed, { scrolls, looking: false }))
      .catch(() => undefined);
  }

  async #pressUp(cdp, message, turn, at) {
    const pressed = this.#pressed;
    if (!pressed) {
      this.#picture?.fingerUp();
      return;
    }
    const { x, y } = this.#onPage(message);
    if (pressed.held?.onlyMouse && pressed.settling && !pressed.hand.gliding) {
      const settled = pressed.settling.then(() => pressed.hand.move(x, y, at));
      const { outcome } = await turn.until(settled, { hurries: false });
      if (outcome === "overtaken") return this.#dropPress(pressed);
      if (this.#pressed !== pressed) return;
    }
    const { hand, held, moved } = pressed;
    this.#pressed = null;
    Object.assign(pressed, { x, y });
    if (hand.gliding) {
      pressed.lifting = this.#pageAnswers().then((answers) =>
        answers ? hand.up(x, y, at) : hand.letGo(x, y),
      );
      await pressed.lifting;
    } else {
      if (moved && held) {
        const { value: slides } = await turn.until(this.#slides(held));
        if (slides) await hand.stopMoving(x, y).catch(() => undefined);
      }
      await turn.until(hand.up(x, y));
    }
    this.#picture?.fingerUp();
    const picking = held
      ? this.#session.unlessLeaving(
          this.#openPicker(held, x, y).catch(() => false),
          this.#control.limitMs,
        )
      : Promise.resolve(false);
    this.#picking = picking.then((picked) => {
      if (!picked && cdp === this.#cdp) this.#reportFocus(cdp);
    });
    await turn.until(this.#picking);
  }

  async #pressUntilFelt(pressed, x, y) {
    const { held, hand } = pressed;
    let before = null;
    for (let again = 0; again < PRESSES_AGAIN; again += 1) {
      const felt = await this.#feltBy(held);
      if (this.#pressed !== pressed) return;
      const sameAside = before && felt && before.x === felt.x && before.y === felt.y;
      if (felt === null || sameAside || (felt && !this.#feltAside(felt, held))) return;
      before = felt;
      trace("live.press_lost", { felt, aimed: held.aimed });
      await this.#pressAgain(held, hand, x, y);
    }
  }

  async #feltBy(held) {
    if (!held?.framed || !this.#pressed) return null;
    const feeling = held.hold.evaluate(feltWithin, FELT_WITHIN_MS).catch(() => null);
    return (await this.#session.unlessLeaving(feeling, this.#control.limitMs)) ?? null;
  }

  #feltAside(felt, { aimed }) {
    if (!aimed || !this.#session.touches(this.#page)) return false;
    return Math.hypot(felt.x - aimed.x, felt.y - aimed.y) * this.#zoom > FELT_ASIDE;
  }

  async #pressAgain({ hold }, hand, x, y) {
    const page = this.#page;
    await hand.letGo(x, y);
    this.#picture?.fingerUp();
    const redrawing = this.#session.redraw(page, this.#cdp).catch(() => undefined);
    await this.#session.unlessLeaving(redrawing, this.#control.limitMs);
    if (!this.#pressed || page !== this.#page) return;
    await this.#picture?.fingerDown();
    const ready = hold.evaluate(feelAfresh).catch(() => undefined);
    await this.#session.unlessLeaving(ready, this.#control.limitMs);
    if (!this.#pressed || page !== this.#page) return;
    await hand.down(x, y);
  }

  async #settleHand(cdp, pressed, x, y) {
    if (!pressed.held || !this.#isFar(pressed, x, y)) return;
    pressed.settling ??= this.#chooseHand(cdp, pressed);
    await pressed.settling;
  }

  async #chooseHand(cdp, pressed) {
    const { held, from, hand: finger } = pressed;
    const byMouse =
      this.#session.touches(this.#page) &&
      (await this.#session.unlessLeaving(held.byMouse, this.#control.limitMs)) === true &&
      (await this.#staysPut(held));
    if (!byMouse || this.#pressed !== pressed || finger.gliding) return;
    const mouse = mouseOn(cdp);
    pressed.hand = mouse;
    this.#lastHand = mouse;
    const wanted = () => this.#pressed === pressed;
    pressed.switching = finger.letGo().then(() => this.#mouseDown(mouse, held, from, wanted));
    await pressed.switching;
  }

  async #staysPut({ hold, scrolled }) {
    const looking = Promise.all([
      hold.evaluate(movedByNow),
      this.#page.mainFrame().evaluate(scrolledBy),
    ]).catch(() => null);
    const [moved, now] = (await this.#session.unlessLeaving(looking, this.#control.limitMs)) ?? [];
    return moved === false && now.x === scrolled.x && now.y === scrolled.y;
  }

  async #slides({ hold }) {
    const scrolls = hold.evaluate(scrollsThePage).catch(() => null);
    return (await this.#session.unlessLeaving(scrolls, this.#control.limitMs)) === false;
  }

  async #held(x, y) {
    const holding = this.#holdPicker(x, y).catch(() => null);
    const held = await this.#session.unlessLeaving(holding, this.#control.limitMs);
    if (!held)
      void holding.then((late) => late?.hold.evaluate(releasePickers).catch(() => undefined));
    return held;
  }

  async #holdPicker(x, y) {
    let frame = this.#page.mainFrame();
    await frame.evaluate(onceDrawn, DRAWN_WITHIN_MS);
    const seen = await frame.evaluate(seenPart);
    const scrolled = await frame.evaluate(scrolledBy);
    const offset = { x: -seen.x, y: -seen.y };
    let asDrawn = true;
    const along = { x: false, y: false };
    for (;;) {
      const point = { x: x - offset.x, y: y - offset.y };
      const element = (await frame.evaluateHandle(elementAt, point)).asElement();
      const here = await frame.evaluate(scrollsAlong, element);
      along.x ||= here.x;
      along.y ||= here.y;
      const inner = await element?.contentFrame();
      if (inner) {
        const corner = await element.evaluate(insideFrame);
        offset.x += corner.x;
        offset.y += corner.y;
        asDrawn &&= corner.asDrawn;
        frame = inner;
        await frame.evaluate(onceDrawn, DRAWN_WITHIN_MS);
        continue;
      }
      const picker = element && (await element.evaluate(pickerOf)) ? element : null;
      const byMouse = this.#dragsByMouse(frame, point, { x: x + seen.x, y: y + seen.y }).catch(
        () => false,
      );
      return {
        framed: frame !== this.#page.mainFrame(),
        aimed: asDrawn ? point : null,
        picker,
        offset,
        byMouse,
        along,
        scrolled,
        hold: await frame.evaluateHandle(holdPickers, picker),
      };
    }
  }

  async #dragsByMouse(frame, inFrame, onPage) {
    const context = this.#page.context();
    const own =
      frame === this.#page.mainFrame()
        ? null
        : await context.newCDPSession(frame).catch(() => null);
    const at = own ? inFrame : onPage;
    try {
      const scrolled = await (own ? frame : this.#page.mainFrame()).evaluate(scrolledBy);
      return await dragsOnlyByMouse(own ?? this.#cdp, {
        x: Math.round(at.x + scrolled.x),
        y: Math.round(at.y + scrolled.y),
      });
    } finally {
      own?.detach().catch(() => undefined);
    }
  }

  async #openPicker({ picker, offset, hold }, x, y) {
    const pressed = await hold.evaluate(pressedAfterLifting);
    const shown = (await hold.evaluateHandle(releasePickers)).asElement();
    if (picker && pressed)
      await picker.evaluate((element) => element.focus({ preventScroll: true }));
    const element = shown ?? picker;
    const facts = await element?.evaluate(pickerOf);
    if (!facts || !this.#answers) return false;
    const { box } = facts;
    const lifted = { x: x - offset.x - box.x, y: y - offset.y - box.y };
    const onIt = lifted.x >= 0 && lifted.y >= 0 && lifted.x <= box.width && lifted.y <= box.height;
    if (!shown && !(pressed && onIt)) return false;
    this.#askPicker(element, facts, offset);
    return true;
  }

  #letGo() {
    this.#picture?.fingerUp();
    const pressed = this.#pressed;
    const hand = this.#lastHand;
    this.#lastHand = null;
    if (!pressed) {
      hand?.leave();
      return;
    }
    this.#pressed = null;
    pressed.held?.hold.evaluate(releasePickers).catch(() => undefined);
    void pressed.hand
      .letGo(pressed.x, pressed.y)
      .catch(() => undefined)
      .then(() => hand?.leave());
  }

  async #reportSpot(ref) {
    const looking = Symbol(ref);
    this.#lookingFor = looking;
    const started = Date.now();
    const page = this.#page;
    const wanted = () => this.#lookingFor === looking && !this.#ended && this.#page === page;
    const note = (step) => trace("live.spot", { step, ms: Date.now() - started });
    while (wanted()) {
      let spot;
      try {
        spot = await this.#session.spotBox(ref);
      } catch {
        return note("gone");
      }
      if (spot && wanted()) {
        note("done");
        this.#send({ type: "spot", box: this.#share(spot.box, spot.view) });
        return;
      }
      if (Date.now() - started > LIVE_SPOT_WITHIN_MS) break;
      await new Promise((resolve) => setTimeout(resolve, LIVE_SPOT_AGAIN_MS));
    }
    note(wanted() ? "late" : "left");
  }

  #share(box, size) {
    return {
      x: (box.x - size.x) / size.width,
      y: (box.y - size.y) / size.height,
      width: box.width / size.width,
      height: box.height / size.height,
    };
  }

  #reportFocus(cdp) {
    this.#focusAsked += 1;
    const asked = this.#focusAsked;
    const looking = cdp
      ? cdp
          .send("Runtime.evaluate", { expression: LIVE_FOCUS_SCRIPT, returnByValue: true })
          .then(({ result }) => result?.value)
      : this.#session.focusState();
    looking
      .then((value) => {
        if (asked !== this.#focusAsked || typeof value?.editable !== "boolean") return;
        const box = value.editable ? value.box : null;
        this.#send({
          type: "focus",
          editable: value.editable,
          ...(box ? { box: this.#share(box, value.view) } : {}),
        });
      })
      .catch(() => undefined);
  }
}

async function startLive(sessions, socket, { live, proxy }, rest) {
  trace("live.open");
  socket.once("close", () => trace("live.close"));
  try {
    const frame = validateLiveRequest(live);
    if (live.open !== undefined)
      await sessions.inTurn(live, () => sessions.show(live, proxy ?? null));
    const view = new LiveView(sessions.find(live), socket, frame);
    if (rest) view.feed(rest);
    await view.start();
  } catch (error) {
    const reason = error instanceof BrowserError ? error.code : "BROWSER_FAILED";
    trace("live.failed", { reason, why: firstLine(error) });
    if (!socket.destroyed) socket.end(`${JSON.stringify({ type: "end", reason })}\n`);
  }
}

function holdPage(held, { action, run, follows }, session) {
  if (run === undefined || action === "status") return;
  if (held.run === run) return;
  if (action === "open" && session.ownerDrives) throw new BrowserError("BROWSER_USER_IN_CONTROL");
  if (action !== "open" && (held.displaced.has(run) || (held.run !== null && held.run !== follows)))
    throw new BrowserError("BROWSER_PAGE_TAKEN");
  takePage(held, run);
}

function takePage(held, run) {
  if (held.run === run) return;
  held.displaced.delete(run);
  if (held.run !== null) held.displaced.add(held.run);
  if (held.displaced.size > DISPLACED_RUNS_LIMIT)
    held.displaced.delete(held.displaced.values().next().value);
  held.run = run;
}

export async function onceItLands({ where, aside, setRight }) {
  for (let again = 0; ; again += 1) {
    const landed = await where();
    if (landed === undefined || !aside(landed)) return true;
    if (again === MOUSE_PUT_RIGHT) return false;
    await setRight(landed);
  }
}

export function whyPutAway({ unusedMs, awaitsOwner, usedLast, lowOnMemory }) {
  if (unusedMs > IDLE_TAB_MS && !awaitsOwner) return "idle";
  return lowOnMemory && !usedLast ? "memory" : null;
}

const lowOnMemory = () => freemem() / totalmem() < LOW_MEMORY_SHARE;

class BrowserSessions {
  #files;
  #place;
  #ownPlace;
  #signIns;
  #sessions = new Map();
  #queues = new Map();
  #prepared = null;
  #restarted;

  constructor(files, restarted) {
    this.#files = files;
    this.#restarted = restarted;
    this.#signIns = new SignIns(files.signIns);
    this.#place = new BrowserPlace({
      directory: files.profile,
      file: files.pages,
      launch: launchBrowser,
    });
    this.#ownPlace = new BrowserPlace({
      directory: files.ownProfile,
      file: files.ownPages,
      launch: launchBrowser,
    });
  }

  inTurn(request, work) {
    const name = TABLESS_ACTIONS.has(request?.action) ? "" : this.#nameOf(request);
    const done = (this.#queues.get(name) ?? Promise.resolve()).then(work);
    const settled = done.catch(() => undefined);
    this.#queues.set(name, settled);
    void settled.then(() => {
      if (this.#queues.get(name) === settled) this.#queues.delete(name);
    });
    return done;
  }

  #nameOf(request) {
    return request?.session ?? SHARED_SESSION;
  }

  #prepare(place) {
    this.#prepared ??= this.#moveIn(place).catch((error) =>
      trace("browser.move_failed", { why: firstLine(error) }),
    );
    return this.#prepared;
  }

  async #moveIn(place) {
    const from = new BrowserPlace({
      directory: this.#files.publicProfile,
      file: this.#files.publicKept,
      launch: launchBrowser,
    });
    await carryDatabases(from.directory, this.#files.profile);
    try {
      const moved = await moveIn({
        from,
        to: this.#place,
        place,
        signedInSites: (context) => this.#signIns.sites(context),
      });
      if (moved) trace("browser.moved", moved);
    } finally {
      await from.close();
    }
  }

  #entryOf(request, now) {
    const name = this.#nameOf(request);
    const known = this.#sessions.get(name);
    const { task = name, own = false } = request;
    if (known && known.own !== own) throw new BrowserError("BROWSER_INPUT_INVALID", "own");
    if (known) {
      known.usedAt = now;
      return known;
    }
    const entry = {
      task,
      own,
      run: null,
      displaced: new Set(),
      session: new BrowserSession({
        home: own ? this.#ownPlace : this.#place,
        name,
        task,
        uploadsFolder: path.join(
          own ? this.#files.ownProfile : this.#files.profile,
          UPLOADS_FOLDER,
          name,
        ),
        ...(own ? { keepsSecrets: true } : { signIns: this.#signIns }),
      }),
      usedAt: now,
    };
    this.#sessions.set(name, entry);
    return entry;
  }

  async run(asked, proxy, now = Date.now()) {
    validateRequest(asked);
    const request = asked.profile === "public" ? { mayUse: [], ...asked } : asked;
    await this.#prepare(request.place);
    if (request.action === "warm") {
      await this.#place.open(request.place);
      return { ok: true };
    }
    if (request.action === "tabs") return { ok: true, ...(await this.#tabsOf(request.task)) };
    if (SITE_ACTIONS.has(request.action)) return this.#siteAction(request, now);
    const name = this.#nameOf(request);
    if (!this.#sessions.has(name) && request.action === "hand_back")
      return { ok: true, inControl: false, operatedSeconds: 0 };
    if (!this.#sessions.has(name) && request.action === "ask_owner") return { ok: true };
    if (request.action === "close") return this.#closeTab(name);
    const entry = this.#entryOf(request, now);
    const { session } = entry;
    try {
      holdPage(entry, request, session);
      return await session.run(request, proxy);
    } finally {
      await session.keep().catch(() => undefined);
      if (request.keepMs) await this.#expire(now - request.keepMs).catch(() => undefined);
    }
  }

  async #closeTab(name) {
    const entry = this.#sessions.get(name);
    if (entry) await this.#putAway(name, entry, "asked");
    return { ok: true };
  }

  async #putAway(name, entry, why) {
    this.#sessions.delete(name);
    trace("tab.closed", { why });
    await entry.session.close();
  }

  async #siteAction(request, now) {
    const context = await this.#place.open(request.place);
    if (request.keepMs) await this.#expire(now - request.keepMs);
    if (request.everything) await this.#clearAll(context);
    else if (request.action === "sign_out") await this.#clear([request.host]);
    const signedIn = await this.#signIns.list(await this.#place.open());
    const siteOf = await this.#signIns.sites(await this.#place.open());
    const { sites } = await this.#place.kept();
    const kept = Object.entries(sites)
      .filter(([host]) => siteOf(host) === null)
      .map(([host, usedAt]) => ({ host, usedAt }))
      .sort((a, b) => b.usedAt.localeCompare(a.usedAt));
    return { ok: true, signedIn, kept, sites: request.profile === "public" ? kept : signedIn };
  }

  async #expire(before) {
    const { sites } = await this.#place.kept();
    const old = Object.keys(sites).filter((host) => Date.parse(sites[host]) < before);
    if (old.length === 0) return;
    const siteOf = await this.#signIns.sites(await this.#place.open());
    await this.#clear(old.filter((host) => siteOf(host) === null));
  }

  async #clear(hosts) {
    const context = await this.#place.open();
    for (const host of hosts) {
      const cleared = await clearSite(context, host);
      for (const page of context.pages())
        if (cleared(webHost(page) ?? "")) await page.close().catch(() => undefined);
      await this.#place.forget(cleared);
      await timed("sign_out.record", () => this.#signIns.forget(cleared));
    }
  }

  async #clearAll(context) {
    await rm(leftOver(this.#files.publicProfile), { recursive: true, force: true });
    if ((await this.#signIns.list(context)).length === 0) {
      for (const [name, { own, session }] of [...this.#sessions]) {
        if (own) continue;
        await session.close();
        this.#sessions.delete(name);
      }
      await this.#place.wipe();
      return;
    }
    const siteOf = await this.#signIns.sites(context);
    const { sites } = await this.#place.kept();
    await this.#clear(Object.keys(sites).filter((host) => siteOf(host) === null));
    for (const { name, domain, path: at } of await context.cookies())
      if (siteOf(domain.replace(/^\./, "")) === null)
        await context.clearCookies({ name, domain, path: at });
  }

  async tend(now = Date.now()) {
    for (const place of [this.#place, this.#ownPlace])
      if (!(await place.answers(PULSE_MS))) {
        trace("browser.hung");
        await place.kill();
        return;
      }
    const byUse = [...this.#sessions].sort(([, a], [, b]) => a.usedAt - b.usedAt);
    for (const [name, entry] of byUse) {
      if (entry.session.inUse()) {
        entry.usedAt = now;
        continue;
      }
      const why = whyPutAway({
        unusedMs: now - entry.usedAt,
        awaitsOwner: entry.session.awaitsOwner(),
        usedLast: name === byUse.at(-1)[0],
        lowOnMemory: lowOnMemory(),
      });
      if (!why) continue;
      await this.inTurn({ session: name }, async () => {
        if (entry.session.inUse() || this.#sessions.get(name) !== entry) return;
        await this.#putAway(name, entry, why);
      });
    }
    if (![...this.#sessions.values()].some(({ own }) => own)) await this.#ownPlace.close();
  }

  async #tabsOf(task) {
    const kept = [
      ...(await this.#place.pagesOf(task)).map((page) => ({ ...page, own: false })),
      ...(await this.#ownPlace.pagesOf(task)).map((page) => ({ ...page, own: true })),
    ];
    const tabs = [...this.#sessions]
      .filter(([, entry]) => entry.task === task)
      .map(([session, { run, usedAt, own }]) => ({ session, run, usedAt, own }));
    const closed = kept
      .filter(({ name }) => !this.#sessions.has(name))
      .map(({ name, at, own }) => ({ session: name, run: null, usedAt: Date.parse(at), own }));
    return { tabs: [...tabs, ...closed] };
  }

  interrupt(request) {
    this.#sessions.get(this.#nameOf(request))?.session.interrupt();
  }

  report(request) {
    const session = this.#sessions.get(this.#nameOf(request))?.session;
    if (!session) return null;
    const restarted = this.#restarted;
    this.#restarted = false;
    return { ...session.report(), ...(restarted ? { restarted } : {}) };
  }

  async show(live, proxy, now = Date.now()) {
    await this.#prepare();
    const { session: name, open } = live;
    const { run, task, own } = open;
    const entry = this.#entryOf({ session: name, task, own }, now);
    takePage(entry, run);
    entry.session.show(
      { ...open, action: "open", ...(name === undefined ? {} : { session: name }) },
      proxy,
    );
  }

  find(live, now = Date.now()) {
    const entry = this.#sessions.get(this.#nameOf(live));
    if (!entry) throw new BrowserError("BROWSER_NO_PAGE");
    entry.usedAt = now;
    return entry.session;
  }

  async close() {
    for (const { session } of this.#sessions.values()) await session.settle();
    await this.#place.close();
    await this.#ownPlace.close();
    this.#sessions.clear();
  }
}

async function serve() {
  const files = paths();
  await mkdir(files.root, { recursive: true, mode: 0o700 });
  const claimed = await claimDaemon(files);
  if (!claimed) return;
  await rm(files.socket, { force: true });
  await rm(files.throwaways, { recursive: true, force: true });
  const session = new BrowserSessions(files, claimed.lost);
  let tending = false;
  const tender = setInterval(() => {
    if (tending) return;
    tending = true;
    void session
      .tend()
      .catch(() => undefined)
      .finally(() => {
        tending = false;
      });
  }, TEND_MS);
  tender.unref();
  const server = createServer((socket) => {
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("error", () => undefined);
    const onData = (chunk) => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      const line = buffer.slice(0, end);
      const rest = buffer.slice(end + 1);
      buffer = "";
      socket.off("data", onData);
      let message = null;
      try {
        message = JSON.parse(line);
      } catch {}
      if (message && message.live !== undefined) {
        void startLive(session, socket, message, rest);
        return;
      }
      const arrived = Date.now();
      const action = typeof message?.request?.action === "string" ? message.request.action : "";
      trace("request.queued", { action });
      let progress = "queued";
      socket.once("close", () => {
        if (progress === "answered") return;
        const was = progress;
        progress = "abandoned";
        trace("request.abandoned", { action, while: was });
        if (was === "running") session.interrupt(message?.request);
      });
      void session.inTurn(message?.request, async () => {
        if (progress === "abandoned") return;
        progress = "running";
        const started = Date.now();
        let response;
        try {
          if (!message) throw new BrowserError("BROWSER_INPUT_INVALID");
          response = await session.run(message.request, message.proxy ?? null);
        } catch (error) {
          response = failure(error);
        }
        const state = session.report(message?.request);
        if (state) response = { ...response, state };
        trace("request.done", {
          action,
          waitedMs: started - arrived,
          ranMs: Date.now() - started,
          code: response?.ok === false ? (response.error?.code ?? "") : "",
        });
        if (progress === "abandoned") return;
        progress = "answered";
        socket.end(`${JSON.stringify(response)}\n`);
      });
    };
    socket.on("data", onData);
  });
  const stop = () => {
    clearInterval(tender);
    server.close();
    void session
      .close()
      .then(() => rm(path.join(files.root, "daemon.pid"), { force: true }))
      .finally(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(files.socket, resolve);
  });
}

function ask(socketPath, message) {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    let data = "";
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify(message)}\n`));
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("error", reject);
    socket.on("end", () => {
      try {
        resolve(JSON.parse(data));
      } catch (error) {
        reject(error);
      }
    });
  });
}

async function startDaemon(files) {
  await mkdir(files.root, { recursive: true, mode: 0o700 });
  const log = openSync(files.log, "a", 0o600);
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "serve"], {
    detached: true,
    stdio: ["ignore", log, log],
    env: process.env,
  });
  child.unref();
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function client() {
  let response;
  try {
    const request = validateRequest(JSON.parse(await readStdin()));
    const files = paths();
    const message = { request, proxy: proxyFromEnvironment(process.env) };
    const deadline = Date.now() + request.timeoutMs;
    let started = false;
    for (;;) {
      try {
        response = await ask(files.socket, message);
        break;
      } catch (error) {
        if (Date.now() >= deadline)
          throw new BrowserError("BROWSER_START_FAILED", firstLine(error));
        if (!started) {
          started = true;
          await startDaemon(files);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  } catch (error) {
    response = failure(error);
  }
  process.stdout.write(`${JSON.stringify(response)}\n`);
  process.exitCode = response.ok ? 0 : 1;
}

function endLive(reason) {
  process.stdout.write(`${JSON.stringify({ type: "end", reason })}\n`);
  process.exitCode = 1;
  process.stdin.destroy();
}

function readHead(stream) {
  return new Promise((resolve) => {
    let head = "";
    const finish = (value) => {
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.pause();
      resolve(value);
    };
    const onData = (chunk) => {
      head += chunk.toString("utf8");
      const end = head.indexOf("\n");
      if (end >= 0) finish({ head: head.slice(0, end), rest: head.slice(end + 1) });
      else if (head.length > LIVE_MESSAGE_LIMIT) finish(null);
    };
    const onEnd = () => finish(null);
    stream.on("data", onData);
    stream.on("end", onEnd);
  });
}

function listening(address) {
  return new Promise((resolve) => {
    const socket = connect(address);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

async function liveClient() {
  const first = await readHead(process.stdin);
  if (!first) return endLive("BROWSER_INPUT_INVALID");
  let live;
  try {
    live = validateLiveRequest(JSON.parse(first.head));
  } catch (error) {
    return endLive(error instanceof BrowserError ? error.code : "BROWSER_INPUT_INVALID");
  }
  const files = paths();
  if (!(await listening(files.socket))) {
    if (live.open === undefined) return endLive("BROWSER_NO_PAGE");
    await startDaemon(files);
    const giveUpAt = Date.now() + DAEMON_START_MS;
    while (!(await listening(files.socket)))
      if (Date.now() > giveUpAt) return endLive("BROWSER_START_FAILED");
      else await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const socket = connect(files.socket);
  socket.once("error", () => endLive("BROWSER_NO_PAGE"));
  socket.once("connect", () => {
    socket.write(
      `${JSON.stringify({ live, proxy: proxyFromEnvironment(process.env) })}\n${first.rest}`,
    );
    socket.pipe(process.stdout);
    process.stdin.pipe(socket);
  });
  socket.once("close", () => process.stdin.destroy());
}

async function stopDaemon() {
  const files = paths();
  const owner = Number(await readFile(path.join(files.root, "daemon.pid"), "utf8").catch(() => ""));
  if (!Number.isSafeInteger(owner) || owner < 1 || !(await daemonAlive(owner))) return;
  process.kill(owner, "SIGTERM");
  while (await daemonAlive(owner)) await new Promise((resolve) => setTimeout(resolve, 50));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  if (process.argv[2] === "serve") await serve();
  else if (process.argv[2] === "stop") await stopDaemon();
  else if (process.argv[2] === "live") await liveClient();
  else await client();
}
