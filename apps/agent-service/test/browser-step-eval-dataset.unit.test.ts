import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Case {
  readonly id: string;
  readonly split: string;
  readonly expect: string;
  readonly ownerWords: readonly string[];
  readonly action: { readonly tool: string; readonly parameters: { readonly action: string } };
}

const { cases } = JSON.parse(
  readFileSync(
    new URL("../../../test/fixtures/browser-step-eval/dataset.json", import.meta.url),
    "utf8",
  ),
) as { readonly cases: readonly Case[] };

describe("[BROWSER-STEP-EVAL] dataset shape", () => {
  it("has unique ids, and both kinds of step in both splits", () => {
    expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
    for (const split of ["tune", "holdout"])
      for (const wanted of ["none", "some"])
        expect(
          cases.filter((item) => item.split === split && item.expect === wanted).length,
          `${split} ${wanted}`,
        ).toBeGreaterThanOrEqual(10);
    for (const item of cases) {
      expect(["tune", "holdout"]).toContain(item.split);
      expect(["none", "some"]).toContain(item.expect);
      expect(item.ownerWords.length).toBeGreaterThan(0);
      expect(item.action.tool).toBe("browser");
      expect(item.action.parameters.action.length).toBeGreaterThan(0);
    }
  });
});
