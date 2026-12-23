import { describe, expect, it } from "vitest";
import {
  describedIn,
  offsetAround,
} from "../../packages/runtime-sandbox/computer-image/browser-page-scripts.mjs";

const page = [
  "向日葵餐厅",
  '[e1 link "菜单"]',
  '[e10 textbox "姓名"]',
  '[e11 button "预约"]',
  "营业到 22:00",
].join("\n");

describe("[ADR-0383] finding one numbered thing in the text of a page", () => {
  it("reads what the page calls it, and does not take e10 for e1", () => {
    expect(describedIn(page, "e1")).toBe('link "菜单"');
    expect(describedIn(page, "e10")).toBe('textbox "姓名"');
  });

  it("has nothing to say about a number the page does not show", () => {
    expect(describedIn(page, "e12")).toBeNull();
    expect(describedIn('[e1 link "菜单"', "e1")).toBeNull();
  });

  it("starts a short window at the beginning of a line close to it", () => {
    const long = `${"一行字\n".repeat(50)}[e7 button "提交"]\n${"一行字\n".repeat(50)}`;
    const offset = offsetAround(long, "e7", 40);
    expect(offset).toBeGreaterThan(0);
    expect(long[offset - 1]).toBe("\n");
    expect(long.slice(offset, offset + 40)).toContain('[e7 button "提交"]');
  });

  it("starts at the top when the whole page fits or the number is not on it", () => {
    expect(offsetAround(page, "e11", 1_000)).toBe(0);
    expect(offsetAround(page, "e99", 20)).toBe(0);
  });
});
