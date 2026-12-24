import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  holdPickers,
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

  it("goes from the touched thing out of its component up to the window", () => {
    const view = {};
    const document = { defaultView: view };
    const component = { parentNode: document };
    const inside = { host: component };
    const knob = { parentNode: inside };
    expect(upwards.call(knob)).toEqual([knob, inside, component, document, view]);
  });
});
