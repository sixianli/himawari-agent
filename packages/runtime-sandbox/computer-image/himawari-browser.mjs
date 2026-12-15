import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { openSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const ACTIONS = new Set([
  "open",
  "read",
  "click",
  "type",
  "press",
  "back",
  "screenshot",
  "status",
  "hand_back",
  "vault_check",
  "vault_fill",
  "sites",
  "sign_out",
]);
const SITE_ACTIONS = new Set(["sites", "sign_out"]);
const HOST_PATTERN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const VAULT_FIELDS = ["username", "password", "code"];
const VAULT_VALUE_LIMIT = 4096;
const TEXT_INPUT_TYPES = new Set(["", "text", "email", "tel", "number", "search", "url"]);
const HIDDEN_MARK = "[hidden]";
const REF_ATTRIBUTE = "data-himawari-ref";
const REF_PATTERN = /^(?:f([1-9][0-9]{0,2}))?e([1-9][0-9]{0,5})$/;
const EGRESS_DENIED_HEADER = "x-himawari-egress-error";
const KEY_PATTERN = /^[A-Za-z0-9+]{1,40}$/;
const PROFILES = new Set(["owner", "public"]);
const PUBLIC_SESSION_PATTERN = /^[0-9a-f]{16,64}$/;
const PUBLIC_IDLE_MS = 15 * 60 * 1000;
const LIVE_SIZE_RANGE = [64, 4096];
const LIVE_TEXT_LIMIT = 4096;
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
    publicRoot: path.join(root, "public"),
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

const CLOSED_PROXY = { server: "http://127.0.0.1:9" };

export function validateRequest(request) {
  if (!request || typeof request !== "object" || Array.isArray(request))
    throw new BrowserError("BROWSER_INPUT_INVALID");
  const { action } = request;
  if (!ACTIONS.has(action)) throw new BrowserError("BROWSER_INPUT_INVALID", "action");
  if (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1)
    throw new BrowserError("BROWSER_INPUT_INVALID", "timeoutMs");
  if (!Number.isSafeInteger(request.maxTextChars) || request.maxTextChars < 1)
    throw new BrowserError("BROWSER_INPUT_INVALID", "maxTextChars");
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
  if ((action === "click" || action === "type") && !REF_PATTERN.test(String(request.ref)))
    throw new BrowserError("BROWSER_INPUT_INVALID", "ref");
  if (action === "type" && typeof request.text !== "string")
    throw new BrowserError("BROWSER_INPUT_INVALID", "text");
  if (action === "type" && request.submit !== undefined && typeof request.submit !== "boolean")
    throw new BrowserError("BROWSER_INPUT_INVALID", "submit");
  if (action === "press" && !KEY_PATTERN.test(String(request.key)))
    throw new BrowserError("BROWSER_INPUT_INVALID", "key");
  const profile = request.profile ?? "owner";
  if (!PROFILES.has(profile)) throw new BrowserError("BROWSER_INPUT_INVALID", "profile");
  if (profile === "public" && !PUBLIC_SESSION_PATTERN.test(String(request.session)))
    throw new BrowserError("BROWSER_INPUT_INVALID", "session");
  if (
    profile === "public" &&
    (action === "vault_check" || action === "vault_fill" || SITE_ACTIONS.has(action))
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "profile");
  if (action === "sign_out" && !HOST_PATTERN.test(String(request.host)))
    throw new BrowserError("BROWSER_INPUT_INVALID", "host");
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
  const profile = live.profile ?? "owner";
  if (!PROFILES.has(profile)) throw new BrowserError("BROWSER_INPUT_INVALID", "profile");
  if (profile === "public" && !PUBLIC_SESSION_PATTERN.test(String(live.session)))
    throw new BrowserError("BROWSER_INPUT_INVALID", "session");
  validateLiveFrame(live);
  if (!wholeIn(live.controlLimitMs, LIVE_CONTROL_RANGE_MS))
    throw new BrowserError("BROWSER_INPUT_INVALID", "controlLimitMs");
  if (
    !Number.isSafeInteger(live.controlWarnMs) ||
    live.controlWarnMs < 0 ||
    live.controlWarnMs >= live.controlLimitMs
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "controlWarnMs");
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
      return message;
    case "control":
      if (message.mode !== "takeover" && message.mode !== "view")
        throw new BrowserError("BROWSER_INPUT_INVALID", "mode");
      return message;
    case "frame":
      validateLiveFrame(message);
      return message;
    case "tap":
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

export function maskSecrets(text, values) {
  let masked = text;
  for (const value of values)
    for (const variant of secretVariants(value)) masked = masked.split(variant).join(HIDDEN_MARK);
  return masked;
}

function describeVaultTarget(element) {
  const style = getComputedStyle(element);
  const box = element.getBoundingClientRect();
  const visible =
    style.display !== "none" &&
    style.visibility !== "hidden" &&
    Number(style.opacity) > 0 &&
    box.width > 0 &&
    box.height > 0;
  const form = element.form ?? null;
  let formOrigin = location.origin;
  if (form) {
    try {
      formOrigin = new URL(form.action, location.href).origin;
    } catch {
      formOrigin = "";
    }
  }
  return {
    tag: element.tagName,
    type: (element.getAttribute("type") || "").toLowerCase(),
    inDocument: element.getRootNode() === document,
    visible,
    disabled: Boolean(element.disabled || element.readOnly),
    formOrigin,
    formIndex: form ? [...document.forms].indexOf(form) : -1,
  };
}

function snapshotScript({ attribute, prefix }) {
  const INTERACTIVE_ROLES = new Set([
    "button",
    "link",
    "checkbox",
    "radio",
    "tab",
    "menuitem",
    "option",
    "switch",
    "textbox",
    "combobox",
    "searchbox",
  ]);
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "HEAD"]);
  for (const old of document.querySelectorAll(`[${attribute}]`)) old.removeAttribute(attribute);
  const lines = [];
  let current = "";
  let counter = 0;
  const flush = () => {
    const text = current.replace(/\s+/g, " ").trim();
    if (text) lines.push(text);
    current = "";
  };
  const hidden = (element) => {
    if (element.getAttribute("aria-hidden") === "true" || element.hidden) return true;
    const style = getComputedStyle(element);
    return style.display === "none" || style.visibility === "hidden";
  };
  const roleOf = (element) => {
    const explicit = element.getAttribute("role");
    if (explicit && INTERACTIVE_ROLES.has(explicit)) return explicit;
    const tag = element.tagName;
    if (tag === "A" && element.hasAttribute("href")) return "link";
    if (tag === "BUTTON" || tag === "SUMMARY") return "button";
    if (tag === "SELECT") return "combobox";
    if (tag === "TEXTAREA") return "textbox";
    if (tag === "INPUT") {
      const type = (element.getAttribute("type") || "text").toLowerCase();
      if (type === "hidden") return null;
      if (["button", "submit", "reset", "image"].includes(type)) return "button";
      if (type === "checkbox" || type === "radio") return type;
      if (type === "search") return "searchbox";
      return "textbox";
    }
    if (element.isContentEditable && element.getAttribute("contenteditable") !== null)
      return "textbox";
    return null;
  };
  const nameOf = (element) => {
    const label =
      element.getAttribute("aria-label") ||
      element.labels?.[0]?.innerText ||
      (element.tagName === "INPUT" ? "" : element.innerText) ||
      element.getAttribute("placeholder") ||
      element.getAttribute("title") ||
      element.getAttribute("alt") ||
      (element.tagName === "INPUT" &&
      ["button", "submit", "reset"].includes((element.getAttribute("type") || "").toLowerCase())
        ? element.value
        : "") ||
      "";
    const text = label.replace(/\s+/g, " ").trim();
    return text.length > 100 ? `${text.slice(0, 100)}…` : text;
  };
  const stateOf = (element, role) => {
    const parts = [];
    if (role === "textbox" || role === "searchbox" || role === "combobox") {
      const type = (element.getAttribute("type") || "").toLowerCase();
      const value =
        element.tagName === "SELECT"
          ? element.options[element.selectedIndex]?.text || ""
          : element.isContentEditable
            ? element.innerText
            : element.value || "";
      if (type === "password") parts.push(value ? "value hidden" : "empty");
      else parts.push(value ? `value "${value.replace(/\s+/g, " ").slice(0, 100)}"` : "empty");
    }
    if (role === "checkbox" || role === "radio" || role === "switch")
      parts.push(
        element.checked || element.getAttribute("aria-checked") === "true"
          ? "checked"
          : "unchecked",
      );
    if (element.disabled || element.getAttribute("aria-disabled") === "true")
      parts.push("disabled");
    return parts.length ? ` (${parts.join(", ")})` : "";
  };
  const BLOCK = /^(block|flex|grid|list-item|table|table-row|table-caption)$/;
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      current += ` ${node.textContent}`;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node;
    if (SKIP.has(element.tagName.toUpperCase()) || hidden(element)) return;
    const role = roleOf(element);
    if (role) {
      counter += 1;
      const ref = `${prefix}e${counter}`;
      element.setAttribute(attribute, ref);
      current += ` [${ref} ${role} "${nameOf(element)}"${stateOf(element, role)}]`;
      if (element.tagName !== "SELECT") return;
      return;
    }
    if (element.tagName === "IFRAME") {
      current += " [frame]";
      return;
    }
    const block = BLOCK.test(getComputedStyle(element).display) || element.tagName === "BR";
    if (block) flush();
    for (const child of element.childNodes) walk(child);
    if (block) flush();
  };
  if (document.body) walk(document.body);
  flush();
  return lines.join("\n");
}

function isPlainLink(element) {
  const anchor = element.closest("a[href]");
  if (!anchor || anchor.hasAttribute("download")) return false;
  if (element.closest("button, input, select, textarea, [role=button]")) return false;
  let url;
  try {
    url = new URL(anchor.href, document.baseURI);
  } catch {
    return false;
  }
  return url.protocol === "https:" || url.protocol === "http:";
}

function cookieDomain(cookie) {
  return cookie.domain.replace(/^\./, "").toLowerCase();
}

function underDomain(host, domain) {
  return host === domain || host.endsWith(`.${domain}`);
}

function cookieApplies(cookie, host) {
  return underDomain(host, cookieDomain(cookie));
}

function hostOfPage(page) {
  if (!page || page.isClosed()) return null;
  try {
    const host = new URL(page.url()).hostname.toLowerCase();
    return HOST_PATTERN.test(host) ? host : null;
  } catch {
    return null;
  }
}

class SignInRecord {
  #file;

  constructor(file) {
    this.#file = file;
  }

  async read() {
    let parsed;
    try {
      parsed = JSON.parse(await readFile(this.#file, "utf8"));
    } catch {
      return {};
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([host, at]) =>
          HOST_PATTERN.test(host) && typeof at === "string" && !Number.isNaN(Date.parse(at)),
      ),
    );
  }

  async write(record) {
    await writeFile(this.#file, JSON.stringify(record), { mode: 0o600 });
  }

  async remember(host) {
    if (!host) return;
    const record = await this.read();
    record[host] = new Date().toISOString();
    await this.write(record);
  }
}

class BrowserSession {
  #directory;
  #ephemeral;
  #signIns;
  #context = null;
  #proxyKey = null;
  #page = null;
  #blocked = new Set();
  #deniedNavigation = null;
  #controller = null;
  #controlStartedAt = 0;
  #controlledMs = 0;
  #released = [];
  #busy = Promise.resolve();
  #watchers = new Set();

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

  constructor(directory, ephemeral, signIns = null) {
    this.#directory = directory;
    this.#ephemeral = ephemeral;
    this.#signIns = signIns;
  }

  async ensure(proxy) {
    const effective = proxy ?? CLOSED_PROXY;
    const key = JSON.stringify(effective);
    if (this.#context && this.#proxyKey === key) return;
    await this.close();
    await mkdir(this.#directory, { recursive: true, mode: 0o700 });
    for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie"])
      await rm(path.join(this.#directory, name), { force: true });
    const executablePath = process.env["HIMAWARI_BROWSER_EXECUTABLE"] || undefined;
    this.#context = await chromium.launchPersistentContext(this.#directory, {
      headless: true,
      ...(this.#ephemeral ? { acceptDownloads: false } : {}),
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      ...(executablePath ? { executablePath } : {}),
      chromiumSandbox: process.env["HIMAWARI_BROWSER_CHROMIUM_SANDBOX"] === "1",
      proxy: effective,
      args: ["--proxy-bypass-list=<-loopback>", "--disable-dev-shm-usage"],
    });
    this.#proxyKey = key;
    this.#context.on("requestfailed", (request) => {
      const failure = request.failure()?.errorText ?? "";
      if (BLOCKED_ERRORS.some((code) => failure.includes(code))) this.#deny(request);
    });
    this.#context.on("response", (response) => {
      if (response.headers()[EGRESS_DENIED_HEADER]) this.#deny(response.request());
    });
    this.#context.on("page", (page) => {
      this.#page = page;
      for (const watcher of this.#watchers) watcher.follow(page);
    });
    const pages = this.#context.pages();
    this.#page = pages[pages.length - 1] ?? (await this.#context.newPage());
  }

  async close() {
    const context = this.#context;
    this.#context = null;
    this.#page = null;
    this.#proxyKey = null;
    for (const watcher of [...this.#watchers]) watcher.end("browser_closed");
    if (context) await context.close().catch(() => undefined);
  }

  watched() {
    return this.#watchers.size > 0;
  }

  watch(watcher) {
    const page = this.page();
    this.#watchers.add(watcher);
    return page;
  }

  unwatch(watcher) {
    this.#watchers.delete(watcher);
    this.giveBack(watcher);
  }

  async takeOver(watcher) {
    const previous = this.#controller;
    if (previous === null) this.#controlStartedAt = Date.now();
    this.#controller = watcher;
    if (previous !== null && previous !== watcher) previous.yieldControl("taken_elsewhere");
    await this.#busy;
  }

  giveBack(watcher) {
    if (this.#controller === null || this.#controller !== watcher) return;
    this.#controlledMs += Date.now() - this.#controlStartedAt;
    this.#controller = null;
    void this.#signIns?.remember(hostOfPage(this.#page)).catch(() => undefined);
    const released = this.#released;
    this.#released = [];
    for (const resolve of released) resolve();
  }

  async #handBack(request) {
    if (this.#controller !== null) {
      let timer;
      await Promise.race([
        new Promise((resolve) => this.#released.push(resolve)),
        new Promise((resolve) => {
          timer = setTimeout(resolve, request.timeoutMs);
        }),
      ]);
      clearTimeout(timer);
    }
    const inControl = this.#controller !== null;
    const running = inControl ? Date.now() - this.#controlStartedAt : 0;
    const operatedSeconds = Math.round((this.#controlledMs + running) / 1000);
    if (inControl) return { ok: true, inControl, operatedSeconds };
    this.#controlledMs = 0;
    const page = this.#page && !this.#page.isClosed() ? this.#page : null;
    return {
      ok: true,
      inControl,
      operatedSeconds,
      ...(page ? { page: { url: page.url(), title: await page.title().catch(() => "") } } : {}),
    };
  }

  async discard() {
    await this.close();
    if (this.#ephemeral) await rm(this.#directory, { recursive: true, force: true });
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
    if (request.action === "hand_back") return this.#handBack(validateRequest(request));
    if (SITE_ACTIONS.has(request.action)) return this.#siteAction(validateRequest(request), proxy);
    if (this.#controller !== null) throw new BrowserError("BROWSER_USER_IN_CONTROL");
    this.#controlledMs = 0;
    const acting = this.#run(request, proxy);
    this.#busy = acting.catch(() => undefined);
    return acting;
  }

  async #siteAction(request, proxy) {
    if (!this.#signIns) throw new BrowserError("BROWSER_INPUT_INVALID", "profile");
    if (!this.#context) await this.ensure(proxy);
    const context = this.#context;
    if (request.action === "sign_out") await this.#signOut(context, request.host);
    return { ok: true, sites: await this.#sites(context) };
  }

  async #sites(context) {
    const record = await this.#signIns.read();
    const now = Date.now() / 1000;
    const alive = (await context.cookies()).filter(
      (cookie) => cookie.expires === -1 || cookie.expires > now,
    );
    const kept = Object.fromEntries(
      Object.entries(record).filter(([host]) =>
        alive.some((cookie) => cookieApplies(cookie, host)),
      ),
    );
    if (Object.keys(kept).length !== Object.keys(record).length) await this.#signIns.write(kept);
    return Object.entries(kept)
      .map(([host, signedInAt]) => ({ host, signedInAt }))
      .sort((a, b) => b.signedInAt.localeCompare(a.signedInAt));
  }

  async #signOut(context, host) {
    const cookies = await context.cookies();
    const site = cookies
      .filter((cookie) => cookieApplies(cookie, host))
      .map(cookieDomain)
      .reduce((shortest, domain) => (domain.length < shortest.length ? domain : shortest), host);
    const clearing = cookies.filter((cookie) => underDomain(cookieDomain(cookie), site));
    for (const cookie of clearing)
      await context.clearCookies({ name: cookie.name, domain: cookie.domain, path: cookie.path });
    const origins = new Set([host, site, ...clearing.map(cookieDomain)]);
    const page =
      this.#page && !this.#page.isClosed()
        ? this.#page
        : (context.pages()[0] ?? (await context.newPage()));
    const cdp = await context.newCDPSession(page);
    try {
      for (const origin of origins)
        for (const scheme of ["https", "http"])
          await cdp.send("Storage.clearDataForOrigin", {
            origin: `${scheme}://${origin}`,
            storageTypes: "all",
          });
    } finally {
      await cdp.detach().catch(() => undefined);
    }
    const record = await this.#signIns.read();
    for (const recorded of Object.keys(record))
      if (recorded === host || underDomain(recorded, site)) delete record[recorded];
    await this.#signIns.write(record);
  }

  async #run(request, proxy) {
    const result = await this.#act(request, proxy);
    if (request.stepImageQuality === undefined) return result;
    const page = this.#page;
    if (!page || page.isClosed()) return result;
    const image = await page
      .screenshot({ type: "jpeg", quality: request.stepImageQuality, timeout: request.timeoutMs })
      .catch(() => null);
    if (!image) return result;
    return { ...result, stepImage: { mimeType: "image/jpeg", data: image.toString("base64") } };
  }

  async #act(request, proxy) {
    validateRequest(request);
    await this.ensure(proxy);
    this.#blocked = new Set();
    this.#deniedNavigation = null;
    if (request.action === "open") {
      const page =
        this.#page && !this.#page.isClosed() ? this.#page : await this.#context.newPage();
      this.#page = page;
      await this.#navigate(() =>
        page.goto(request.url, { waitUntil: "domcontentloaded", timeout: request.timeoutMs }),
      );
      return this.#result(request, true);
    }
    if (request.action === "vault_check") {
      const checked = await this.#vaultCheck(request);
      return { ...(await this.#result(request, false)), ...checked };
    }
    if (request.action === "vault_fill") return this.#vaultFill(request);
    if (request.action === "read") return this.#result(request, true);
    if (request.action === "status") return this.#result(request, false);
    if (request.action === "screenshot") {
      const page = this.page();
      const image = await page.screenshot({ type: "png", timeout: request.timeoutMs });
      return {
        ...(await this.#result(request, false)),
        screenshot: { mimeType: "image/png", data: image.toString("base64") },
      };
    }
    if (request.action === "back") {
      const page = this.page();
      await this.#navigate(() =>
        page.goBack({ waitUntil: "domcontentloaded", timeout: request.timeoutMs }),
      );
      return this.#result(request, true);
    }
    if (request.action === "press") {
      const page = this.page();
      await this.#acting(page, request, () => page.keyboard.press(request.key));
      return this.#result(request, true);
    }
    const page = this.page();
    const target = await this.#locate(page, request.ref);
    if (request.linkOnly && !(await target.evaluate(isPlainLink)))
      throw new BrowserError("BROWSER_CLICK_NEEDS_APPROVAL", request.ref);
    if (request.action === "click") {
      await this.#acting(page, request, () => target.click({ timeout: request.timeoutMs }));
      return this.#result(request, true);
    }
    const tag = await target.evaluate((element) => element.tagName);
    await this.#acting(page, request, async () => {
      if (tag === "SELECT")
        await target.selectOption({ label: request.text }, { timeout: request.timeoutMs });
      else await target.fill(request.text, { timeout: request.timeoutMs });
      if (request.submit) await target.press("Enter", { timeout: request.timeoutMs });
    });
    return this.#result(request, true);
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
    for (const name of VAULT_FIELDS) {
      const ref = request.fields[name];
      if (ref === undefined) continue;
      const target = await this.#locate(page, ref);
      const facts = await target.evaluate(describeVaultTarget);
      const textual =
        facts.tag === "TEXTAREA" || (facts.tag === "INPUT" && TEXT_INPUT_TYPES.has(facts.type));
      const fits =
        name === "password"
          ? facts.tag === "INPUT" && facts.type === "password"
          : name === "username"
            ? textual && facts.tag === "INPUT"
            : textual || (facts.tag === "INPUT" && facts.type === "password");
      if (!fits) throw new BrowserError("VAULT_FIELD_NOT_ALLOWED", name);
      if (!facts.inDocument || !facts.visible || facts.disabled)
        throw new BrowserError("VAULT_FIELD_NOT_ALLOWED", name);
      if (facts.formOrigin !== origin) throw new BrowserError("VAULT_FORM_ELSEWHERE", name);
      described.push([name, ref, facts.tag, facts.type, facts.formOrigin, facts.formIndex]);
    }
    const pageVersion = createHash("sha256")
      .update(JSON.stringify([page.url(), described]))
      .digest("hex");
    return { origin, pageVersion };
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
    try {
      await this.#acting(page, request, async () => {
        for (const name of ordered) {
          const target = await this.#locate(page, request.fields[name]);
          await target.fill(request.values[name], { timeout: request.timeoutMs });
          filled.push(target);
        }
        if (request.submit) await filled.at(-1).press("Enter", { timeout: request.timeoutMs });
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
      ?.remember(new URL(request.origin).hostname.toLowerCase())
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

  async #locate(page, ref) {
    const match = REF_PATTERN.exec(ref);
    const frameIndex = match?.[1] ? Number(match[1]) : 0;
    const frame = frameIndex === 0 ? page.mainFrame() : page.frames()[frameIndex];
    if (!frame) throw new BrowserError("BROWSER_REF_UNKNOWN", ref);
    const locator = frame.locator(`[${REF_ATTRIBUTE}="${ref}"]`);
    if ((await locator.count()) !== 1) throw new BrowserError("BROWSER_REF_UNKNOWN", ref);
    return locator;
  }

  async #acting(page, request, act) {
    const before = page.url();
    try {
      await act();
    } catch (error) {
      if (error instanceof BrowserError) throw error;
      throw new BrowserError("BROWSER_ACTION_FAILED", firstLine(error));
    }
    const settle = Math.min(request.timeoutMs, 5000);
    await page.waitForLoadState("domcontentloaded", { timeout: settle }).catch(() => undefined);
    const latest = this.page();
    if (latest !== page || latest.url() !== before)
      await latest.waitForLoadState("domcontentloaded", { timeout: settle }).catch(() => undefined);
    this.#throwIfDenied();
  }

  async #navigate(go) {
    try {
      await go();
    } catch (error) {
      this.#throwIfDenied();
      throw new BrowserError("BROWSER_NAVIGATION_FAILED", firstLine(error));
    }
    this.#throwIfDenied();
  }

  async #result(request, withText) {
    const page = this.page();
    const frames = page.frames();
    let text = "";
    if (withText) {
      const parts = [];
      for (const [index, frame] of frames.entries()) {
        const content = await frame
          .evaluate(snapshotScript, {
            attribute: REF_ATTRIBUTE,
            prefix: index === 0 ? "" : `f${index}`,
          })
          .catch(() => "");
        if (content)
          parts.push(index === 0 ? content : `[frame f${index} ${frame.url()}]\n${content}`);
      }
      text = parts.join("\n");
    }
    const truncated = text.length > request.maxTextChars;
    return {
      ok: true,
      page: { url: page.url(), title: await page.title().catch(() => "") },
      ...(withText
        ? { text: truncated ? text.slice(0, request.maxTextChars) : text, truncated }
        : {}),
      blockedHosts: [...this.#blocked].sort(),
    };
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
  const lock = path.join(files.root, "daemon.pid");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await writeFile(lock, String(process.pid), { flag: "wx", mode: 0o600 });
      return true;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const owner = Number(await readFile(lock, "utf8").catch(() => ""));
      if (
        Number.isSafeInteger(owner) &&
        owner > 0 &&
        owner !== process.pid &&
        (await daemonAlive(owner))
      )
        return false;
      await rm(lock, { force: true });
    }
  }
  return false;
}

class LiveView {
  #session;
  #socket;
  #frame;
  #cdp = null;
  #page = null;
  #unacked = null;
  #size = null;
  #mode = "view";
  #ended = false;
  #buffer = "";
  #inbox = Promise.resolve();
  #control;
  #controlTimers = [];

  constructor(session, socket, frame) {
    this.#session = session;
    this.#socket = socket;
    this.#frame = { maxWidth: frame.maxWidth, maxHeight: frame.maxHeight, quality: frame.quality };
    this.#control = { limitMs: frame.controlLimitMs, warnMs: frame.controlWarnMs };
    socket.on("data", (chunk) => this.feed(chunk));
    socket.on("close", () => this.end("closed"));
  }

  async start() {
    const page = this.#session.watch(this);
    await this.#attach(page);
    this.#send({ type: "ready", mode: this.#mode, page: { url: page.url() } });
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
      if (!line.trim()) continue;
      this.#inbox = this.#inbox.then(() => this.#handle(line)).catch(() => undefined);
    }
  }

  follow(page) {
    if (this.#ended || page === this.#page) return;
    this.#attach(page).catch(() => this.end("page_lost"));
  }

  yieldControl(reason) {
    this.#clearControlTimers();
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
    this.#ended = true;
    this.#clearControlTimers();
    this.#session.unwatch(this);
    const cdp = this.#cdp;
    this.#cdp = null;
    if (cdp) cdp.detach().catch(() => undefined);
    if (!this.#socket.destroyed) this.#socket.end(`${JSON.stringify({ type: "end", reason })}\n`);
  }

  #send(message) {
    if (!this.#ended && !this.#socket.destroyed) this.#socket.write(`${JSON.stringify(message)}\n`);
  }

  async #attach(page) {
    const previous = this.#cdp;
    this.#cdp = null;
    this.#unacked = null;
    if (previous) await previous.detach().catch(() => undefined);
    this.#page = page;
    const cdp = await page.context().newCDPSession(page);
    if (this.#ended) {
      await cdp.detach().catch(() => undefined);
      return;
    }
    this.#cdp = cdp;
    cdp.on("Page.screencastFrame", (event) => {
      if (cdp !== this.#cdp) return;
      this.#unacked = event.sessionId;
      this.#size = { width: event.metadata.deviceWidth, height: event.metadata.deviceHeight };
      this.#send({
        type: "frame",
        mimeType: "image/jpeg",
        data: event.data,
        width: event.metadata.deviceWidth,
        height: event.metadata.deviceHeight,
        url: page.url(),
      });
    });
    page.once("close", () => {
      if (page !== this.#page) return;
      try {
        this.follow(this.#session.page());
      } catch {
        this.end("page_closed");
      }
    });
    await cdp.send("Page.startScreencast", { format: "jpeg", ...this.#frame });
  }

  async #handle(line) {
    let message;
    try {
      message = validateLiveInput(JSON.parse(line));
    } catch (error) {
      this.#send({ type: "refused", reason: error.code ?? "BROWSER_INPUT_INVALID" });
      return;
    }
    const cdp = this.#cdp;
    if (message.type === "ack") {
      const sessionId = this.#unacked;
      this.#unacked = null;
      if (cdp && sessionId !== null)
        await cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
      return;
    }
    if (message.type === "frame") {
      this.#frame = {
        maxWidth: message.maxWidth,
        maxHeight: message.maxHeight,
        quality: message.quality,
      };
      if (cdp) {
        await cdp.send("Page.stopScreencast").catch(() => undefined);
        this.#unacked = null;
        await cdp.send("Page.startScreencast", { format: "jpeg", ...this.#frame });
      }
      return;
    }
    if (message.type === "control") {
      if (message.mode === "takeover") {
        await this.#session.takeOver(this);
        this.#startControlTimers();
      } else {
        this.#clearControlTimers();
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
      return;
    }
    if (this.#mode !== "takeover") {
      this.#send({ type: "refused", reason: "BROWSER_NOT_IN_CONTROL" });
      return;
    }
    if (!cdp || !this.#size) return;
    const x = (message.x ?? 0) * this.#size.width;
    const y = (message.y ?? 0) * this.#size.height;
    if (message.type === "tap") {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      for (const type of ["mousePressed", "mouseReleased"])
        await cdp.send("Input.dispatchMouseEvent", {
          type,
          x,
          y,
          button: "left",
          clickCount: 1,
        });
      return;
    }
    if (message.type === "scroll") {
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x,
        y,
        deltaX: message.dx * this.#size.width,
        deltaY: message.dy * this.#size.height,
      });
      return;
    }
    if (message.type === "text") {
      await cdp.send("Input.insertText", { text: message.text });
      return;
    }
    await this.#page.keyboard.press(message.key);
  }
}

async function startLive(sessions, socket, live, rest) {
  try {
    const view = new LiveView(sessions.find(live), socket, validateLiveRequest(live));
    if (rest) view.feed(rest);
    await view.start();
  } catch (error) {
    const reason = error instanceof BrowserError ? error.code : "BROWSER_FAILED";
    if (!socket.destroyed) socket.end(`${JSON.stringify({ type: "end", reason })}\n`);
  }
}

class BrowserSessions {
  #files;
  #owner;
  #public = new Map();

  constructor(files) {
    this.#files = files;
    this.#owner = new BrowserSession(files.profile, false, new SignInRecord(files.signIns));
  }

  async sweep(now = Date.now(), keep = null) {
    for (const [key, entry] of this.#public)
      if (key !== keep && !entry.session.watched() && now - entry.usedAt > PUBLIC_IDLE_MS) {
        this.#public.delete(key);
        await entry.session.discard();
      }
  }

  async run(request, proxy, now = Date.now()) {
    validateRequest(request);
    await this.sweep(now, request.session ?? null);
    if ((request.profile ?? "owner") === "owner") return this.#owner.run(request, proxy);
    let entry = this.#public.get(request.session);
    if (!entry && request.action === "status") return { ok: true };
    if (!entry && request.action === "hand_back")
      return { ok: true, inControl: false, operatedSeconds: 0 };
    if (!entry) {
      entry = {
        session: new BrowserSession(path.join(this.#files.publicRoot, request.session), true),
        usedAt: now,
      };
      this.#public.set(request.session, entry);
    }
    entry.usedAt = now;
    return entry.session.run(request, proxy);
  }

  find(live, now = Date.now()) {
    validateLiveRequest(live);
    if ((live.profile ?? "owner") === "owner") return this.#owner;
    const entry = this.#public.get(live.session);
    if (!entry) throw new BrowserError("BROWSER_NO_PAGE");
    entry.usedAt = now;
    return entry.session;
  }

  async close() {
    await this.#owner.close();
    for (const entry of this.#public.values()) await entry.session.discard();
    this.#public.clear();
    await rm(this.#files.publicRoot, { recursive: true, force: true });
  }
}

async function serve() {
  const files = paths();
  await mkdir(files.root, { recursive: true, mode: 0o700 });
  if (!(await claimDaemon(files))) return;
  await rm(files.socket, { force: true });
  await rm(files.publicRoot, { recursive: true, force: true });
  const session = new BrowserSessions(files);
  let queue = Promise.resolve();
  const sweeper = setInterval(() => {
    queue = queue.then(() => session.sweep()).catch(() => undefined);
  }, PUBLIC_IDLE_MS / 3);
  sweeper.unref();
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
        void startLive(session, socket, message.live, rest);
        return;
      }
      queue = queue.then(async () => {
        let response;
        try {
          if (!message) throw new BrowserError("BROWSER_INPUT_INVALID");
          response = await session.run(message.request, message.proxy ?? null);
        } catch (error) {
          response = failure(error);
        }
        socket.end(`${JSON.stringify(response)}\n`);
      });
    };
    socket.on("data", onData);
  });
  const stop = () => {
    clearInterval(sweeper);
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

async function liveClient() {
  const first = await readHead(process.stdin);
  if (!first) return endLive("BROWSER_INPUT_INVALID");
  let live;
  try {
    live = validateLiveRequest(JSON.parse(first.head));
  } catch (error) {
    return endLive(error instanceof BrowserError ? error.code : "BROWSER_INPUT_INVALID");
  }
  const socket = connect(paths().socket);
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
