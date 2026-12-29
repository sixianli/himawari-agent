import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  feelAfresh,
  feltWithin,
  hideValue,
  holdPickers,
  hrefOf,
  onceDrawn,
  pointedWithin,
  releasePickers,
  scrollsAlong,
  scrollsThePage,
  takesOneCharacter,
  upwards,
  watchPointer,
} from "../../packages/runtime-sandbox/computer-image/browser-page-scripts.mjs";
import { onceItLands } from "../../packages/runtime-sandbox/computer-image/himawari-browser.mjs";

describe("[ADR-0392] what a page tells about the owner's finger", () => {
  let page;

  beforeEach(() => {
    page = new EventTarget();
    vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
    vi.stubGlobal("removeEventListener", (type, listener, capture) =>
      page.removeEventListener(type, listener, { capture }),
    );
    vi.stubGlobal("HTMLInputElement", class {});
    vi.stubGlobal("HTMLSelectElement", class {});
  });

  afterEach(() => vi.unstubAllGlobals());

  it("says the finger scrolls the page only once the page took the finger away", () => {
    const held = holdPickers(null);
    expect(scrollsThePage(held)).toBe(false);
    page.dispatchEvent(new Event("pointercancel"));
    expect(scrollsThePage(held)).toBe(true);
  });

  it("tells where on this page the finger came down, before or while it is asked, and forgets it before another press", async () => {
    const down = (clientX, clientY) =>
      page.dispatchEvent(Object.assign(new Event("pointerdown"), { clientX, clientY }));
    const reached = holdPickers(null);
    down(500, 485);
    expect(await feltWithin(reached, 5)).toEqual({ x: 500, y: 485 });
    page.dispatchEvent(new Event("pointercancel"));
    feelAfresh(reached);
    expect(scrollsThePage(reached)).toBe(false);
    expect(await feltWithin(reached, 5)).toBe(false);
    const answer = feltWithin(reached, 1_000);
    down(250, 212.5);
    expect(await answer).toEqual({ x: 250, y: 212.5 });
  });

  it("[I-261229-xqas] tells where the mouse is before it presses, forgets it before another look, and stops listening afterwards", async () => {
    const move = (clientX, clientY) =>
      page.dispatchEvent(Object.assign(new Event("pointermove"), { clientX, clientY }));
    const held = holdPickers(null);
    watchPointer(held);
    move(125, 175);
    expect(await pointedWithin(held, 5)).toEqual({ x: 125, y: 175 });
    watchPointer(held);
    expect(await pointedWithin(held, 5)).toBe(null);
    const answer = pointedWithin(held, 1_000);
    move(250, 350);
    expect(await answer).toEqual({ x: 250, y: 350 });
    watchPointer(held);
    releasePickers(held);
    move(1, 1);
    expect(await pointedWithin(held, 5)).toBe(null);
  });

  it("goes from the touched thing out of its component up to the window", () => {
    const view = {};
    const document = { defaultView: view };
    const component = { parentNode: document };
    const inside = { host: component };
    const knob = { parentNode: inside };
    expect(upwards.call(knob)).toEqual([knob, inside, component, document, view]);
  });
});

describe("[I-261229-xqas] the mouse that takes over from a finger", () => {
  async function takesOver(landings) {
    const did = [];
    const lands = await onceItLands({
      where: async () => landings.shift(),
      aside: (landed) => landed !== "on the knob",
      setRight: async (landed) => did.push(landed),
    });
    return { lands, putRight: did.length, notAsked: landings.length };
  }

  it("has the page put right until it lands where the finger was", async () => {
    expect(await takesOver(["half way", "on the knob", "half way"])).toEqual({
      lands: true,
      putRight: 1,
      notAsked: 1,
    });
  });

  it("does not press at all when the page still lands it elsewhere after eight times", async () => {
    expect(await takesOver(Array(12).fill("half way"))).toEqual({
      lands: false,
      putRight: 8,
      notAsked: 3,
    });
  });

  it("presses at once when the page cannot tell", async () => {
    expect(await takesOver([undefined, "a"])).toEqual({ lands: true, putRight: 0, notAsked: 1 });
  });
});

describe("[I-261228-mjnl] which ways a finger can scroll from where it touched", () => {
  const box = (across, down, styles = {}, parentElement = null) => ({
    scrollWidth: across,
    clientWidth: 400,
    scrollHeight: down,
    clientHeight: 700,
    overflowX: "visible",
    overflowY: "visible",
    ...styles,
    parentElement,
    getRootNode: () => ({}),
  });
  const onPage = (root) => {
    vi.stubGlobal("document", { scrollingElement: root });
    vi.stubGlobal("getComputedStyle", (element) => element);
    return root;
  };

  afterEach(() => vi.unstubAllGlobals());

  it("up and down on a long page, from anything on it", () => {
    const page = onPage(box(400, 9_000));
    expect(scrollsAlong(box(80, 80, {}, page))).toEqual({ x: false, y: true });
  });

  it("no way on a page that fits, nor on one that holds itself still", () => {
    expect(scrollsAlong(box(80, 80, {}, onPage(box(400, 700))))).toEqual({ x: false, y: false });
    const still = onPage(box(400, 9_000, { overflowY: "hidden" }));
    expect(scrollsAlong(box(80, 80, {}, still))).toEqual({ x: false, y: false });
  });

  it("sideways inside a strip that scrolls, but not inside one that only spills over", () => {
    const page = onPage(box(400, 700));
    expect(scrollsAlong(box(900, 80, { overflowX: "auto" }, page))).toEqual({ x: true, y: false });
    expect(scrollsAlong(box(900, 80, {}, page))).toEqual({ x: false, y: false });
  });
});

describe("[ADR-0382] what a page tells about a code box and a link", () => {
  afterEach(() => vi.unstubAllGlobals());

  const box = (maxLength, form = null) => {
    const marks = new Set();
    return { maxLength, form, marks, setAttribute: (name) => marks.add(name) };
  };

  it("marks a whole code box by itself, and every box of a code asked one digit at a time", () => {
    const form = {};
    const digits = [box(1, form), box(1, form), box(1, form)];
    form.querySelectorAll = () => digits;
    const whole = box(6, form);
    hideValue(whole, "hidden");
    expect(whole.marks.has("hidden")).toBe(true);
    expect(digits.map(({ marks }) => marks.has("hidden"))).toEqual([false, false, false]);
    hideValue(digits[0], "hidden");
    expect(digits.map(({ marks }) => marks.has("hidden"))).toEqual([true, true, true]);
    expect(digits.map(takesOneCharacter)).toEqual([true, true, true]);
    expect(takesOneCharacter(whole)).toBe(false);
  });

  it("reads where a web link leads and nothing from a mail link or plain text", () => {
    vi.stubGlobal("location", { href: "https://shop.example/join" });
    const inside = (href) => ({ closest: () => (href === null ? null : { href }) });
    expect(hrefOf(inside("https://shop.example/terms"))).toBe("https://shop.example/terms");
    expect(hrefOf(inside("mailto:help@shop.example"))).toBeNull();
    expect(hrefOf(inside(null))).toBeNull();
  });
});

describe("[I-261224-hrhi] a finger waits until the page under it has been drawn", () => {
  let paints;
  let observers;
  let readAt;

  beforeEach(() => {
    vi.useFakeTimers();
    paints = [];
    observers = new Set();
    readAt = 100;
    vi.stubGlobal("performance", {
      now: () => 200,
      getEntriesByType: (type) => (type === "paint" ? paints : [{ domInteractive: readAt }]),
    });
    vi.stubGlobal(
      "PerformanceObserver",
      class {
        constructor(seen) {
          this.seen = seen;
        }
        observe() {
          observers.add(this);
        }
        disconnect() {
          observers.delete(this);
        }
      },
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function waited(advanceMs) {
    let done = false;
    const waiting = Promise.resolve(onceDrawn(2_000)).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(advanceMs);
    return { waiting, isDone: () => done };
  }

  it("waits until the page has been drawn, and then no longer", async () => {
    const { waiting, isDone } = await waited(1_000);
    expect(isDone()).toBe(false);
    for (const observer of observers) observer.seen();
    await waiting;
    expect(observers.size).toBe(0);
  });

  it("does not wait on a page that was drawn before, nor on an old page that stays empty", async () => {
    paints = [{ name: "first-paint" }];
    expect((await waited(0)).isDone()).toBe(true);
    paints = [];
    readAt = -2_000;
    expect((await waited(0)).isDone()).toBe(true);
  });

  it("gives up on a page that draws nothing", async () => {
    expect((await waited(1_800)).isDone()).toBe(false);
    expect((await waited(1_900)).isDone()).toBe(true);
    expect(observers.size).toBe(0);
  });
});
