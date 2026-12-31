import { readFile } from "node:fs/promises";
import { VAULT_ERROR_CODES } from "@himawari-agent/application";
import { isToolFailureCode, TOOL_FAILURES } from "@himawari-agent/application/tool-failures";
import { describe, expect, it } from "vitest";

const BROWSER_PROGRAM = new URL(
  "../../../packages/runtime-sandbox/computer-image/himawari-browser.mjs",
  import.meta.url,
);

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
    const program = await readFile(BROWSER_PROGRAM, "utf8");
    const sent = [...new Set(program.match(/"BROWSER_[A-Z_]+"/gu))].map((code) =>
      code.slice(1, -1),
    );
    expect(sent.length).toBeGreaterThan(20);
    const codes = [...sent, ...Object.values(VAULT_ERROR_CODES)];
    expect(codes.filter((code) => !isToolFailureCode(code))).toEqual([]);
  });

  it("does not pretend to know a code nobody registered", () => {
    expect(isToolFailureCode("SOMETHING_NEW")).toBe(false);
    expect(isToolFailureCode("toString")).toBe(false);
  });
});
