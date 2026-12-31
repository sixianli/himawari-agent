import { readFile } from "node:fs/promises";
import { VAULT_ERROR_CODES } from "@himawari-agent/application";
import {
  isToolFailureCode,
  reportedToolFailure,
  TOOL_FAILURES,
} from "@himawari-agent/application/tool-failures";
import { describe, expect, it } from "vitest";

const BROWSER_PROGRAMS = [
  "packages/runtime-sandbox/computer-image/himawari-browser.mjs",
  "clients/chrome-extension/worker.js",
].map((file) => new URL(`../../../${file}`, import.meta.url));

describe("[I-261229-wbcy] every way a tool can fail has words for a person", () => {
  it("gives each failure its own short title and a full sentence, with no code or JSON in them", () => {
    const words = Object.values(TOOL_FAILURES);
    expect(new Set(words.map(({ title }) => title)).size).toBe(words.length);
    for (const { title, meaning } of words) {
      expect(title).toMatch(/^[^。]{3,22}$/u);
      expect(meaning).toMatch(/。$/u);
      expect(`${title}${meaning}`).not.toMatch(/[{}"]|[a-z]_[a-z]|[A-Z]_[A-Z]/u);
    }
  });

  it("knows the codes that programs outside the type checker send", async () => {
    const programs = await Promise.all(BROWSER_PROGRAMS.map((file) => readFile(file, "utf8")));
    const sent = programs.flatMap((program) =>
      (program.match(/"(?:BROWSER|VAULT)_[A-Z_]+"/gu) ?? []).map((code) => code.slice(1, -1)),
    );
    expect(sent).toContain("VAULT_FIELD_NOT_ALLOWED");
    expect(sent.length).toBeGreaterThan(50);
    const codes = [...sent, ...Object.values(VAULT_ERROR_CODES)];
    expect([...new Set(codes)].filter((code) => !isToolFailureCode(code))).toEqual([]);
  });

  it("still tells the model the exact code a program sent when nobody registered it", () => {
    const told = (code: string, detail?: string) =>
      reportedToolFailure(code, "BROWSER_FAILED", detail);
    expect(told("SOMETHING_NEW")).toEqual({ code: "BROWSER_FAILED", detail: "SOMETHING_NEW" });
    expect(told("SOMETHING_NEW", "e1").detail).toBe("SOMETHING_NEW: e1");
    expect(told("BROWSER_REF_UNKNOWN", "e1")).toEqual({
      code: "BROWSER_REF_UNKNOWN",
      detail: "e1",
    });
  });

  it("does not pretend to know a code nobody registered", () => {
    expect(isToolFailureCode("SOMETHING_NEW")).toBe(false);
    expect(isToolFailureCode("toString")).toBe(false);
  });
});
