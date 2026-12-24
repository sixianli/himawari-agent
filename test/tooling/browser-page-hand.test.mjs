import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  feltWithin,
  holdPickers,
  onceDrawn,
  scrollsThePage,
  upwards,
} from "../../packages/runtime-sandbox/computer-image/browser-page-scripts.mjs";

describe("[ADR-0392] what a page tells about the owner's finger", () => {
  let page;

  beforeEach(() => {
    page = new EventTarget();
    vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
    vi.stubGlobal("removeEventListener", page.removeEventListener.bind(page));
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

  it("tells whether the finger reached this page, before or while it is asked", async () => {
    const reached = holdPickers(null);
    page.dispatchEvent(new Event("pointerdown"));
    expect(await feltWithin(reached, 5)).toBe(true);
    const waiting = holdPickers(null);
    const answer = feltWithin(waiting, 1_000);
    page.dispatchEvent(new Event("pointerdown"));
    expect(await answer).toBe(true);
    expect(await feltWithin(holdPickers(null), 5)).toBe(false);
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
