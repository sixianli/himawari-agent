import {
  describedIn,
  focusedRef,
  offsetAround,
  onElement,
  snapshotScript,
  textWindow,
} from "./browser-page-scripts.mjs";

const HOST = "win.siyi.himawari.chrome";
const PROTOCOL = "himawari.chrome.v1";
const SOCKET_PATH = "/api/device/v1/browser/chrome/socket";
const REF_ATTRIBUTE = "data-himawari-ref";
const REF_PATTERN = /^(?:f([1-9][0-9]{0,2}))?e([1-9][0-9]{0,5})$/;
const KEEPALIVE_MS = 20_000;
const QUICK_RETRY_MS = [1_000, 5_000, 15_000];
const RECONNECT_ALARM = "himawari-reconnect";
const SETTLE_MS = 5_000;
const PARSE_MS = 15_000;
const ACTING_TAIL_MS = 300;
const STILL_LOADING =
  "[this page has not finished loading; below is what it shows so far, read it again for more]";
const DEBUGGER_VERSION = "1.3";
const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
const NAMED_KEYS = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 },
  PageDown: { code: "PageDown", keyCode: 34 },
  Space: { code: "Space", keyCode: 32, key: " ", text: " " },
};

class BrowserError extends Error {
  constructor(code, detail) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

let socket = null;
let connecting = null;
let quickRetry = 0;
let keepalive = null;

const session = {
  run: null,
  tabId: null,
  groupId: null,
  stopped: false,
  mainFrameId: null,
  frames: new Map(),
  allowed: new Set(),
  blocked: new Set(),
  denied: null,
  loading: false,
  heading: null,
  unfinished: null,
  waiters: new Set(),
};

function send(message) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function askHost() {
  return new Promise((resolve) => {
    let answered = false;
    let port;
    try {
      port = chrome.runtime.connectNative(HOST);
    } catch {
      resolve(null);
      return;
    }
    port.onMessage.addListener((message) => {
      answered = true;
      resolve(message);
      port.disconnect();
    });
    port.onDisconnect.addListener(() => {
      if (!answered) resolve(null);
    });
    port.postMessage({ type: "token" });
  });
}

function retryLater() {
  const wait = QUICK_RETRY_MS[quickRetry];
  if (wait === undefined) return;
  quickRetry += 1;
  setTimeout(connect, wait);
}

async function connect() {
  if (socket || connecting) return;
  connecting = (async () => {
    const answer = await askHost();
    if (!answer || typeof answer.origin !== "string" || typeof answer.token !== "string") {
      retryLater();
      return;
    }
    let url;
    try {
      url = new URL(SOCKET_PATH, answer.origin);
    } catch {
      retryLater();
      return;
    }
    url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
    const ws = new WebSocket(url.href, [PROTOCOL, `token.${answer.token}`]);
    await new Promise((resolve) => {
      ws.onopen = () => {
        socket = ws;
        quickRetry = 0;
        send({
          type: "hello",
          extension: chrome.runtime.getManifest().version,
          chrome: /Chrome\/([0-9.]+)/.exec(navigator.userAgent)?.[1] ?? "",
        });
        keepalive = setInterval(() => send({ type: "ping" }), KEEPALIVE_MS);
        resolve();
      };
      ws.onmessage = (event) => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        void handle(message);
      };
      ws.onclose = () => {
        if (socket === ws) socket = null;
        clearInterval(keepalive);
        keepalive = null;
        resolve();
        retryLater();
      };
    });
  })().finally(() => {
    connecting = null;
  });
}

async function handle(message) {
  if (!message || typeof message !== "object") return;
  if (message.type === "request" && typeof message.id === "string") {
    let response;
    try {
      response = await act(message.request ?? {});
    } catch (error) {
      response = {
        ok: false,
        error: {
          code: session.stopped
            ? "BROWSER_OWNER_STOPPED"
            : error instanceof BrowserError
              ? error.code
              : "BROWSER_ACTION_FAILED",
          ...(error instanceof BrowserError
            ? error.detail === undefined
              ? {}
              : { detail: String(error.detail).slice(0, 1500) }
            : {
                detail: String(error?.message ?? error)
                  .split("\n")[0]
                  .slice(0, 300),
              }),
        },
      };
    }
    send({ type: "response", id: message.id, response });
    return;
  }
  if (message.type === "release" && typeof message.run === "string")
    await release(message.run, message.close === true);
}

function target() {
  return { tabId: session.tabId };
}

function command(method, params = {}) {
  return chrome.debugger.sendCommand(target(), method, params);
}

function withTimeout(promise, ms, code) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new BrowserError(code)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function look() {
  for (const waiter of session.waiters) waiter();
}

function settled() {
  session.loading = false;
  session.heading = null;
  look();
}

function until(done, ms) {
  if (done()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (value) => {
      clearTimeout(timer);
      session.waiters.delete(waiter);
      resolve(value);
    };
    const waiter = () => {
      if (done()) finish(true);
    };
    const timer = setTimeout(() => finish(done()), Math.max(0, ms));
    session.waiters.add(waiter);
  });
}

const loaded = () => !session.loading;
const arrived = () => session.heading === null;

async function stopLoading() {
  await command("Page.stopLoading").catch(() => undefined);
  settled();
}

async function arrive(giveUpAt) {
  if (await until(arrived, giveUpAt - Date.now())) return null;
  const silent = `${session.heading} no response`;
  await stopLoading();
  return silent;
}

async function navigate(request, giveUpAt) {
  session.loading = true;
  session.heading = hostOf(request.url);
  let navigated;
  try {
    navigated = await withTimeout(
      command("Page.navigate", { url: request.url }),
      giveUpAt - Date.now(),
      "BROWSER_NAVIGATION_TIMEOUT",
    );
  } catch (error) {
    if (error?.code !== "BROWSER_NAVIGATION_TIMEOUT") throw error;
    const silent = `${session.heading ?? hostOf(request.url)} no response`;
    await stopLoading();
    throwIfDenied();
    throw new BrowserError("BROWSER_NAVIGATION_FAILED", silent);
  }
  if (navigated.errorText) {
    settled();
    throwIfDenied();
    throw new BrowserError("BROWSER_NAVIGATION_FAILED", navigated.errorText);
  }
  session.heading = null;
  if (!navigated.loaderId) settled();
  await until(loaded, Math.min(PARSE_MS, giveUpAt - Date.now()));
  throwIfDenied();
}

function throwIfDenied() {
  if (session.denied) {
    const host = session.denied;
    session.denied = null;
    throw new BrowserError("BROWSER_SITE_NOT_ALLOWED", host);
  }
}

function hostOf(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.hostname.toLowerCase()
      : null;
  } catch {
    return null;
  }
}

async function tabAlive() {
  if (session.tabId === null) return null;
  try {
    const tab = await chrome.tabs.get(session.tabId);
    return tab.groupId === session.groupId ? tab : null;
  } catch {
    return null;
  }
}

async function ensureTab() {
  const alive = await tabAlive();
  if (alive) return alive;
  const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
  const focused = windows.find((window) => window.focused) ?? windows[0];
  const windowId =
    focused?.id ?? (await chrome.windows.create({ url: "about:blank", focused: true })).id;
  const tab = await chrome.tabs.create({ windowId, url: "about:blank", active: true });
  const groupId = await chrome.tabs.group({ tabIds: [tab.id], createProperties: { windowId } });
  await chrome.tabGroups.update(groupId, {
    title: chrome.i18n.getMessage("groupTitle"),
    color: "yellow",
  });
  session.tabId = tab.id;
  session.groupId = groupId;
  session.mainFrameId = null;
  session.frames = new Map();
  await chrome.debugger.attach(target(), DEBUGGER_VERSION);
  await command("Page.enable");
  const tree = await command("Page.getFrameTree");
  session.mainFrameId = tree.frameTree.frame.id;
  await command("Fetch.enable", {
    patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }],
  });
  await chrome.storage.session.set({ himawari: { tabId: tab.id, groupId, run: session.run } });
  return chrome.tabs.get(tab.id);
}

async function guard(message) {
  if (session.tabId === null) return;
  await chrome.scripting
    .executeScript({
      target: { tabId: session.tabId, allFrames: true },
      files: ["page-guard.js"],
      injectImmediately: true,
    })
    .catch(() => undefined);
  if (message)
    await chrome.tabs.sendMessage(session.tabId, { type: message }).catch(() => undefined);
}

async function acting(work) {
  await chrome.tabs
    .sendMessage(session.tabId, { type: "himawari-acting", on: true })
    .catch(() => undefined);
  try {
    return await work();
  } finally {
    setTimeout(() => {
      if (session.tabId !== null)
        chrome.tabs
          .sendMessage(session.tabId, { type: "himawari-acting", on: false })
          .catch(() => undefined);
    }, ACTING_TAIL_MS);
  }
}

async function afterAction(giveUpAt) {
  await new Promise((resolve) => setTimeout(resolve, ACTING_TAIL_MS));
  session.unfinished = await arrive(giveUpAt);
  await until(loaded, Math.min(SETTLE_MS, giveUpAt - Date.now()));
  throwIfDenied();
}

async function frameList() {
  const frames = (await chrome.webNavigation.getAllFrames({ tabId: session.tabId })) ?? [];
  const main = frames.find((frame) => frame.frameId === 0);
  const others = frames.filter((frame) => frame.frameId !== 0);
  return [...(main ? [main] : []), ...others];
}

async function inFrame(frameId, func, args) {
  const [answer] = await chrome.scripting.executeScript({
    target: { tabId: session.tabId, frameIds: [frameId] },
    func,
    args,
    injectImmediately: true,
  });
  return answer?.result;
}

async function focusedIn(frames) {
  for (const [prefix, frameId] of frames) {
    const { ref, inFrame: deeper } = (await inFrame(frameId, focusedRef, [
      { attribute: REF_ATTRIBUTE },
    ]).catch(() => null)) ?? {
      ref: null,
    };
    if (ref || (prefix === "" && !deeper)) return ref;
  }
  return null;
}

async function result(request, withText) {
  const tab = await chrome.tabs.get(session.tabId);
  let text = "";
  let focused = null;
  if (withText) {
    const parts = session.loading ? [STILL_LOADING] : [];
    const frames = new Map();
    for (const [index, frame] of (await frameList()).entries()) {
      const prefix = index === 0 ? "" : `f${index}`;
      frames.set(prefix, frame.frameId);
      const content = await inFrame(frame.frameId, snapshotScript, [
        { attribute: REF_ATTRIBUTE, prefix },
      ]).catch(() => "");
      if (content) parts.push(index === 0 ? content : `[frame ${prefix} ${frame.url}]\n${content}`);
    }
    session.frames = frames;
    text = parts.join("\n");
    focused = await focusedIn(frames);
  }
  const offset = request.around
    ? offsetAround(text, request.around, request.maxTextChars)
    : (request.offset ?? 0);
  return {
    ok: true,
    page: { url: tab.url ?? "", title: tab.title ?? "" },
    ...(withText ? textWindow(text, offset, request.maxTextChars) : {}),
    ...(focused ? { focused } : {}),
    ...(request.describe
      ? {
          described: Object.fromEntries(
            request.describe.map((ref) => [ref, describedIn(text, ref)]),
          ),
        }
      : {}),
    ...(session.unfinished === null ? {} : { unfinished: session.unfinished }),
    blockedHosts: [...session.blocked].sort(),
  };
}

function locate(ref) {
  const match = REF_PATTERN.exec(String(ref));
  if (!match) throw new BrowserError("BROWSER_INPUT_INVALID", "ref");
  const prefix = match[1] ? `f${match[1]}` : "";
  const frameId = session.frames.get(prefix);
  if (frameId === undefined) throw new BrowserError("BROWSER_REF_UNKNOWN", ref);
  return frameId;
}

async function ask(request, step, more = {}) {
  const answer = await inFrame(locate(request.ref), onElement, [
    {
      attribute: REF_ATTRIBUTE,
      ref: request.ref,
      text: request.text,
      checked: request.checked,
      step,
      ...more,
    },
  ]);
  if (!answer || answer.missing) throw new BrowserError("BROWSER_REF_UNKNOWN", request.ref);
  if (answer.problem) throw new BrowserError("BROWSER_ACTION_FAILED", answer.problem);
  if (answer.chooses) throw new BrowserError("BROWSER_FILE_ON_MAC");
  return answer;
}

function keyEvents(key) {
  const parts = String(key).split("+");
  const main = parts.pop();
  let modifiers = 0;
  for (const part of parts) {
    if (!(part in MODIFIERS)) throw new BrowserError("BROWSER_INPUT_INVALID", "key");
    modifiers |= MODIFIERS[part];
  }
  const named = NAMED_KEYS[main];
  let description;
  if (named) description = { key: named.key ?? main, ...named };
  else if (/^[A-Za-z0-9]$/.test(main))
    description = {
      key: main,
      code: /[0-9]/.test(main) ? `Digit${main}` : `Key${main.toUpperCase()}`,
      keyCode: main.toUpperCase().charCodeAt(0),
      text: main,
    };
  else throw new BrowserError("BROWSER_INPUT_INVALID", "key");
  const typed =
    description.text !== undefined && (modifiers & (MODIFIERS.Control | MODIFIERS.Meta)) === 0;
  const base = {
    modifiers,
    key: description.key,
    code: description.code,
    windowsVirtualKeyCode: description.keyCode,
  };
  return [
    {
      ...base,
      type: typed ? "keyDown" : "rawKeyDown",
      ...(typed ? { text: description.text } : {}),
    },
    { ...base, type: "keyUp" },
  ];
}

async function press(key) {
  for (const event of keyEvents(key)) await command("Input.dispatchKeyEvent", event);
}

async function pressCharacter(character) {
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: character, text: character });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: character });
}

async function stepImage(request, response) {
  if (request.stepImageQuality === undefined || session.tabId === null) return response;
  const shot = await withTimeout(
    command("Page.captureScreenshot", { format: "jpeg", quality: request.stepImageQuality }),
    Math.min(request.timeoutMs, SETTLE_MS),
    "BROWSER_SCREENSHOT_TIMEOUT",
  ).catch(() => null);
  return shot ? { ...response, stepImage: { mimeType: "image/jpeg", data: shot.data } } : response;
}

function validate(request) {
  if (!request || typeof request !== "object") throw new BrowserError("BROWSER_INPUT_INVALID");
  if (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1)
    throw new BrowserError("BROWSER_INPUT_INVALID", "timeoutMs");
  if (!Number.isSafeInteger(request.maxTextChars) || request.maxTextChars < 1)
    throw new BrowserError("BROWSER_INPUT_INVALID", "maxTextChars");
  if (
    request.offset !== undefined &&
    (request.action !== "read" || !Number.isSafeInteger(request.offset) || request.offset < 0)
  )
    throw new BrowserError("BROWSER_INPUT_INVALID", "offset");
}

async function pressOn(request) {
  const inMainFrame = locate(request.ref) === 0;
  if ((await ask(request, "press")).pressed) return;
  await ask(request, "inTheWay");
  if (!inMainFrame) {
    await ask(request, "click");
    return;
  }
  const { x, y } = await ask(request, "point");
  const at = { x, y, button: "left", clickCount: 1 };
  await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
  await command("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
  await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...at });
}

async function writeIn(request) {
  const { option, exact, before } = await ask(request, "field");
  if (option !== undefined) {
    await ask(request, "choose", { option });
    return;
  }
  if (exact) {
    await ask(request, "write");
    return;
  }
  await ask(request, "focus");
  if (request.text === "") await press("Backspace");
  else await command("Input.insertText", { text: request.text });
  let kept = await ask(request, "kept", { before });
  if (kept.lost && !kept.covered) {
    await ask(request, "focus");
    for (const character of request.text) await pressCharacter(character);
    kept = await ask(request, "kept", { before });
  }
  if (kept.lost) throw new BrowserError("BROWSER_ACTION_FAILED", kept.lost);
}

async function problems(entries, work) {
  const found = [];
  for (const entry of entries) {
    if (session.stopped) throw new BrowserError("BROWSER_OWNER_STOPPED");
    try {
      await work(entry);
    } catch (error) {
      found.push({ entry, problem: String(error?.detail ?? error?.code ?? error?.message) });
    }
  }
  return found;
}

async function fill(request, giveUpAt) {
  const put = async (entry) => {
    if (entry.checked === undefined) await writeIn(entry);
    else if (!(await ask(entry, "tick")).done) await pressOn(entry);
  };
  const holds = async (entry) => {
    const { lost } = await ask(entry, "holds");
    if (lost) throw new BrowserError("BROWSER_ACTION_FAILED", lost);
  };
  await acting(() => problems(request.entries, put));
  await afterAction(giveUpAt);
  const missed = (await problems(request.entries, holds)).map(({ entry }) => entry);
  if (missed.length === 0) return [];
  const refused = await acting(() => problems(missed, put));
  await afterAction(giveUpAt);
  return (await problems(missed, holds)).map(({ entry, problem }) => ({
    ref: entry.ref,
    problem: refused.find((one) => one.entry === entry)?.problem ?? problem,
  }));
}

async function act(request) {
  validate(request);
  const giveUpAt = Date.now() + request.timeoutMs;
  session.unfinished = null;
  if (request.action === "status") {
    if (session.stopped || !(await tabAlive())) return { ok: true };
    return result(request, false);
  }
  if (request.action === "open") {
    if (typeof request.run !== "string") throw new BrowserError("BROWSER_INPUT_INVALID", "run");
    if (session.run !== null && session.run !== request.run) await release(session.run, false);
    if (!Array.isArray(request.allowedHosts))
      throw new BrowserError("BROWSER_INPUT_INVALID", "allowedHosts");
    if (hostOf(request.url) === null) throw new BrowserError("BROWSER_INPUT_INVALID", "url");
    session.run = request.run;
    session.stopped = false;
    session.allowed = new Set(request.allowedHosts.map((host) => String(host).toLowerCase()));
    session.blocked = new Set();
    session.denied = null;
    await ensureTab();
    await navigate(request, giveUpAt);
    await guard("himawari-working");
    return stepImage(request, await result(request, true));
  }
  if (typeof request.run === "string" && session.run !== null && session.run !== request.run) {
    if (session.run !== request.follows) throw new BrowserError("BROWSER_PAGE_TAKEN");
    session.run = request.run;
  }
  if (session.stopped) throw new BrowserError("BROWSER_OWNER_STOPPED");
  if (!(await tabAlive())) throw new BrowserError("BROWSER_NO_PAGE");
  session.blocked = new Set();
  session.denied = null;
  if (Array.isArray(request.allowedHosts))
    session.allowed = new Set(request.allowedHosts.map((host) => String(host).toLowerCase()));
  if (request.action === "read") return result(request, true);
  if (request.action === "screenshot") {
    const shot = await withTimeout(
      command("Page.captureScreenshot", { format: "png" }),
      request.timeoutMs,
      "BROWSER_SCREENSHOT_TIMEOUT",
    );
    return {
      ...(await result(request, false)),
      screenshot: { mimeType: "image/png", data: shot.data },
    };
  }
  if (request.action === "back") {
    const history = await command("Page.getNavigationHistory");
    const previous = history.entries[history.currentIndex - 1];
    if (previous) {
      session.loading = true;
      session.heading = hostOf(previous.url);
      await command("Page.navigateToHistoryEntry", { entryId: previous.id });
      const silent = await arrive(giveUpAt);
      throwIfDenied();
      if (silent) throw new BrowserError("BROWSER_NAVIGATION_FAILED", silent);
      await until(loaded, Math.min(PARSE_MS, giveUpAt - Date.now()));
    }
    return stepImage(request, await result(request, true));
  }
  if (request.action === "press") {
    await acting(() => press(request.key));
    await afterAction(giveUpAt);
    return stepImage(request, await result(request, true));
  }
  if (request.action === "click") {
    await acting(() => pressOn(request));
    await afterAction(giveUpAt);
    return stepImage(request, await result(request, true));
  }
  if (request.action === "type") {
    if (typeof request.text !== "string") throw new BrowserError("BROWSER_INPUT_INVALID", "text");
    await acting(async () => {
      await writeIn(request);
      if (request.submit === true) await press("Enter");
    });
    await afterAction(giveUpAt);
    return stepImage(request, await result(request, true));
  }
  if (request.action === "fill") {
    const unfilled = await fill(request, giveUpAt);
    return stepImage(request, {
      ...(await result(request, true)),
      ...(unfilled.length > 0 ? { unfilled } : {}),
    });
  }
  throw new BrowserError("BROWSER_INPUT_INVALID", "action");
}

async function forget() {
  session.tabId = null;
  session.groupId = null;
  session.mainFrameId = null;
  session.frames = new Map();
  settled();
  await chrome.storage.session.remove("himawari");
}

async function stop() {
  if (session.stopped || session.tabId === null) return;
  session.stopped = true;
  const tabId = session.tabId;
  await forget();
  await chrome.debugger.detach({ tabId }).catch(() => undefined);
  await chrome.tabs.ungroup(tabId).catch(() => undefined);
  await chrome.tabs.sendMessage(tabId, { type: "himawari-stopped" }).catch(() => undefined);
  send({ type: "stopped", run: session.run });
}

async function release(run, close) {
  if (session.run !== run) return;
  const tabId = session.tabId;
  await forget();
  if (tabId !== null) {
    await chrome.debugger.detach({ tabId }).catch(() => undefined);
    if (close) await chrome.tabs.remove(tabId).catch(() => undefined);
    else {
      await chrome.tabs.ungroup(tabId).catch(() => undefined);
      await chrome.tabs.sendMessage(tabId, { type: "himawari-released" }).catch(() => undefined);
    }
  }
  session.run = null;
  session.stopped = false;
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId !== session.tabId) return;
  if (method === "Fetch.requestPaused") {
    const host = hostOf(params.request.url);
    const mainFrame = params.frameId === session.mainFrameId;
    if (!mainFrame || host === null || session.allowed.has(host)) {
      if (mainFrame && host !== null) {
        session.loading = true;
        session.heading = host;
      }
      command("Fetch.continueRequest", { requestId: params.requestId }).catch(() => undefined);
      return;
    }
    session.blocked.add(host);
    session.denied = host;
    command("Fetch.failRequest", {
      requestId: params.requestId,
      errorReason: "BlockedByClient",
    }).catch(() => undefined);
    return;
  }
  if (method === "Page.frameNavigated" && params.frame.parentId === undefined) {
    session.heading = null;
    look();
  }
  if (method === "Page.frameStartedLoading" && params.frameId === session.mainFrameId)
    session.loading = true;
  if (
    (method === "Page.domContentEventFired" ||
      (method === "Page.frameStoppedLoading" && params.frameId === session.mainFrameId)) &&
    session.loading
  )
    settled();
});

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId === session.tabId && !session.stopped) void stop();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === session.tabId) void stop();
});

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (tabId === session.tabId && "groupId" in change && change.groupId !== session.groupId)
    void stop();
});

chrome.webNavigation.onDOMContentLoaded.addListener((details) => {
  if (details.tabId === session.tabId && !session.stopped) void guard(null);
});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "himawari-stop" && sender.tab?.id === session.tabId) void stop();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RECONNECT_ALARM) {
    quickRetry = 0;
    void connect();
  }
});

chrome.runtime.onStartup.addListener(() => void connect());
chrome.runtime.onInstalled.addListener(() => void connect());
chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 });
void (async () => {
  const saved = (await chrome.storage.session.get("himawari")).himawari;
  if (saved && typeof saved.tabId === "number") {
    await chrome.debugger.detach({ tabId: saved.tabId }).catch(() => undefined);
    await chrome.tabs.ungroup(saved.tabId).catch(() => undefined);
    await chrome.storage.session.remove("himawari");
  }
  await connect();
})();
