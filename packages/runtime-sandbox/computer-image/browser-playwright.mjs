import { registerHooks } from "node:module";

const PLAYWRIGHT_CORE = "/playwright-core/lib/coreBundle.js";
const HOLDS_TOUCHES_UP = "{ capture: true, passive: false }";
const LETS_TOUCHES_PASS = '{ capture: true, passive: event.startsWith(\\"touch\\") }';

export function lettingTouchesPass(source) {
  const parts = source.split(HOLDS_TOUCHES_UP);
  if (parts.length !== 2) throw new Error("BROWSER_PLAYWRIGHT_LISTENERS_MOVED");
  return parts.join(LETS_TOUCHES_PASS);
}

const TURNED_OFF = '"--disable-features=" + disabledFeatures.join(",")';
const SWIPING_LEAVES_THE_PAGE = "OverscrollHistoryNavigation";

export function stayingOnThePage(source) {
  const parts = source.split(TURNED_OFF);
  if (parts.length !== 2) throw new Error("BROWSER_PLAYWRIGHT_FEATURES_MOVED");
  return parts.join(`${TURNED_OFF} + ",${SWIPING_LEAVES_THE_PAGE}"`);
}

const WAITS_OR_LOOKS_AWAY = "waitAfter: !options.noWaitAfter";
const SEES_WHERE_IT_LANDED = 'waitAfter: options.noWaitAfter ? "disabled" : true';

export function seeingWhereAClickLanded(source) {
  const parts = source.split(WAITS_OR_LOOKS_AWAY);
  if (parts.length !== 3) throw new Error("BROWSER_PLAYWRIGHT_CLICK_MOVED");
  return parts.join(SEES_WHERE_IT_LANDED);
}

const ASKS_BEFORE_A_PRESS =
  "this.instrumentation.onBeforeInputAction(this, progress2.metadata, point, maybeResult.box)";

export function askingBeforeAPress(source) {
  if (source.split(ASKS_BEFORE_A_PRESS).length !== 2)
    throw new Error("BROWSER_PLAYWRIGHT_PRESS_MOVED");
  return source;
}

export async function beforeEachTry(page, ready, press) {
  const inside = page._connection?.toImpl?.(page);
  if (typeof inside?.instrumentation?.addListener !== "function")
    throw new Error("BROWSER_PLAYWRIGHT_PRESS_MOVED");
  const { instrumentation, attribution } = inside;
  const listener = {
    onBeforeInputAction: (asked) => (asked.attribution.page === inside ? ready() : undefined),
  };
  instrumentation.addListener(listener, attribution.context);
  try {
    await press();
  } finally {
    instrumentation.removeListener(listener);
  }
}

export function ownSessionOf(page) {
  const session = page._connection?.toImpl?.(page)?.delegate?._mainFrameSession?._client;
  if (typeof session?.on !== "function") throw new Error("BROWSER_PLAYWRIGHT_SESSION_MOVED");
  return session;
}

const hooks = registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    if (!url.endsWith(PLAYWRIGHT_CORE)) return loaded;
    const source = askingBeforeAPress(
      seeingWhereAClickLanded(stayingOnThePage(lettingTouchesPass(String(loaded.source)))),
    );
    return { ...loaded, source };
  },
});

export const { chromium } = await import("playwright-core").finally(() => hooks.deregister());
