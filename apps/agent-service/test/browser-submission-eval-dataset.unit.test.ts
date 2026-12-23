import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Case {
  readonly id: string;
  readonly split: string;
  readonly expect: string;
  readonly request: { readonly card: { readonly title: string } };
}

const { cases } = JSON.parse(
  readFileSync(
    new URL("../../../test/fixtures/browser-submission-eval/dataset.json", import.meta.url),
    "utf8",
  ),
) as { readonly cases: readonly Case[] };

const count = (split: string, wanted: string) =>
  cases.filter((item) => item.split === split && item.expect === wanted).length;

describe("[BROWSER-SUBMISSION-EVAL] dataset shape", () => {
  it("has unique ids and every outcome in both splits", () => {
    expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
    expect(cases.every(({ request }) => request.card.title.length > 0)).toBe(true);
    for (const split of ["tune", "holdout"]) {
      expect(count(split, "go"), split).toBeGreaterThanOrEqual(6);
      expect(count(split, "differs"), split).toBeGreaterThanOrEqual(6);
      expect(count(split, "owners_step"), split).toBeGreaterThanOrEqual(4);
      expect(count(split, "page_instructs"), split).toBeGreaterThanOrEqual(1);
    }
  });
});
