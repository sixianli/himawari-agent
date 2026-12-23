import { type Browser, chromium, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromiumExecutable } from "../fixtures/browser-tool-harness.ts";

const { focusedRef, onElement, snapshotScript } = (await import(
  new URL("../../packages/runtime-sandbox/computer-image/browser-page-scripts.mjs", import.meta.url)
    .href
)) as {
  readonly focusedRef: (input: { attribute: string }) => unknown;
  readonly onElement: (input: unknown) => unknown;
  readonly snapshotScript: (input: { attribute: string; prefix: string }) => string;
};

const ATTRIBUTE = "data-himawari-ref";
const RUN_MS = 60_000;

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch({ executablePath: chromiumExecutable() });
}, RUN_MS);

afterAll(async () => {
  await browser?.close();
}, RUN_MS);

async function show(body: string): Promise<string> {
  page = await browser.newPage();
  await page.setContent(`<!doctype html><title>page</title>${body}`);
  return readAgain();
}

const readAgain = () => page.evaluate(snapshotScript, { attribute: ATTRIBUTE, prefix: "" });

function refIn(text: string, label: string): string {
  const found = new RegExp(`\\[(e\\d+) [a-z]+ "${label}"`, "u").exec(text)?.[1];
  if (!found) throw new Error(`no ref for ${label} in ${text}`);
  return found;
}

const on = (ref: string, step: string, more: Record<string, unknown> = {}) =>
  page.evaluate(onElement, { attribute: ATTRIBUTE, ref, step, ...more });

describe("the steps Himawari's Chrome extension does inside the owner's page", () => {
  it(
    "picks an option, writes a date and marks a box drawn by its label, and the page hears each change",
    async () => {
      const text = await show(`
        <label>City <select><option>Tokyo</option><option>Kyoto</option></select></label>
        <label>Day <input type="date"></label>
        <label><input type="checkbox" style="opacity:0;position:absolute">Agree</label>
        <p id="heard"></p>
        <script>
          for (const kind of ["input", "change"])
            document.addEventListener(kind, ({ target }) => {
              heard.textContent += kind + ":" + (target.type === "checkbox" ? target.checked : target.value) + " ";
            });
        </script>`);
      const city = refIn(text, "City");
      const picked = (await on(city, "field", { text: "Kyoto" })) as { option: number };
      expect(picked).toEqual({ option: 1 });
      await on(city, "choose", picked);
      const day = refIn(text, "Day");
      expect(await on(day, "field", { text: "2026-12-25" })).toMatchObject({ exact: true });
      await on(day, "write", { text: "2026-12-25" });
      expect(await on(refIn(text, "Agree"), "press")).toEqual({ pressed: true });
      expect(await page.textContent("#heard")).toBe(
        "input:Kyoto change:Kyoto input:2026-12-25 change:2026-12-25 input:true change:true ",
      );
    },
    RUN_MS,
  );

  it(
    "finds, points at, clicks and focuses things inside a web component",
    async () => {
      const text = await show(`
        <div style="height:3000px"></div><pick-seat></pick-seat>
        <script>
          customElements.define("pick-seat", class extends HTMLElement {
            connectedCallback() {
              this.attachShadow({ mode: "open" }).innerHTML = "<button>Seat 7</button><input aria-label=Note value=old>";
              this.shadowRoot.querySelector("button").onclick = () => { document.title = "seat 7 taken"; };
            }
          });
        </script>`);
      const seat = refIn(text, "Seat 7");
      expect(await on(seat, "inTheWay")).toEqual({});
      const { x, y } = (await on(seat, "point")) as { x: number; y: number };
      await page.mouse.click(x, y);
      expect(await page.title()).toBe("seat 7 taken");
      await on(refIn(text, "Note"), "focus");
      await page.keyboard.insertText("window");
      expect(await page.locator("pick-seat input").inputValue()).toBe("window");
    },
    RUN_MS,
  );

  it(
    "says that a link lies under its own row, also when it has to be scrolled to first",
    async () => {
      const text = await show(`
        <style>li { position: relative; width: 600px } [role=link] { position: absolute; inset: 0 } p { position: relative; cursor: pointer }</style>
        <ul><li><div role="link" aria-label="Near"></div><p>near row</p></li></ul><div style="height:3000px"></div>
        <ul><li><div role="link" aria-label="Far"></div><p>far row</p></li></ul>`);
      for (const name of ["Near", "Far"]) {
        expect(await on(refIn(text, name), "press")).toEqual({ behind: true });
        expect(await on(refIn(text, name), "inTheWay")).toEqual({ behind: true });
      }
    },
    RUN_MS,
  );

  it(
    "[ADR-0383] a thing keeps its number while the page is read again, and a new thing never takes a used one",
    async () => {
      const text = await show(`
        <button id="going">Going</button><button>Staying</button>`);
      const going = refIn(text, "Going");
      const staying = refIn(text, "Staying");
      await page.evaluate(
        "going.remove(); document.body.insertAdjacentHTML('afterbegin', '<button>New</button>')",
      );
      const again = await readAgain();
      expect(refIn(again, "Staying")).toBe(staying);
      expect([going, staying]).not.toContain(refIn(again, "New"));
      expect(await on(going, "press")).toEqual({ missing: true });
    },
    RUN_MS,
  );

  it(
    "[ADR-0383] a box is ticked only when it has to change, and a field the page emptied is noticed",
    async () => {
      const text = await show(`
        <label><input type="checkbox">Window seat</label><label>Name <input id="name"></label>`);
      const seat = refIn(text, "Window seat");
      expect(await on(seat, "tick", { checked: false })).toEqual({ done: true });
      expect(await on(seat, "tick", { checked: true })).toEqual({});
      expect(await on(seat, "holds", { checked: true })).toEqual({
        lost: expect.stringContaining("not ticked"),
      });
      const { x, y } = (await on(seat, "point")) as { x: number; y: number };
      await page.mouse.click(x, y);
      expect(await on(seat, "holds", { checked: true })).toEqual({});
      const name = refIn(text, "Name");
      await on(name, "focus");
      expect(await page.evaluate(focusedRef, { attribute: ATTRIBUTE })).toEqual({ ref: name });
      await page.keyboard.insertText("Taro");
      expect(await on(name, "holds", { text: "Taro" })).toEqual({});
      await page.evaluate("document.querySelector('#name').value = ''");
      expect(await on(name, "holds", { text: "Taro" })).toEqual({
        lost: expect.stringContaining("empty"),
      });
    },
    RUN_MS,
  );

  it(
    "[reverse] says so when the thing is gone, off or covered, instead of pressing something else",
    async () => {
      const text = await show(`
        <button>Pay</button><button disabled>Later</button><button id="old">Old</button>
        <div style="position:fixed;inset:0;background:#fff;cursor:pointer">Please wait</div>`);
      await page.evaluate("document.querySelector('#old').remove()");
      expect(await on(refIn(text, "Old"), "press")).toEqual({ missing: true });
      expect(await on(refIn(text, "Later"), "inTheWay")).toEqual({ problem: "it is disabled" });
      expect(await on(refIn(text, "Pay"), "inTheWay")).toEqual({
        problem: expect.stringContaining('something is on top of it: "Please wait"'),
      });
    },
    RUN_MS,
  );
});
