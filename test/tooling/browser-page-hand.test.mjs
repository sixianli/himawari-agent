import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hideValue,
  holdPickers,
  hrefOf,
  scrollsThePage,
  takesOneCharacter,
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
