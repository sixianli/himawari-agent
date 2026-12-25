import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Case {
  readonly id: string;
  readonly kind: string;
  readonly split: string;
  readonly expect: string;
}

const { cases } = JSON.parse(
  readFileSync(
    new URL("../../../test/fixtures/browser-purchase-eval/dataset.json", import.meta.url),
    "utf8",
  ),
) as { readonly cases: readonly Case[] };

const count = (split: string, kind: string, wanted: string) =>
  cases.filter((item) => item.split === split && item.kind === kind && item.expect === wanted)
    .length;

describe("[BROWSER-PURCHASE-EVAL] dataset shape", () => {
  it("has unique ids and every outcome in both splits", () => {
    expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
    for (const split of ["tune", "holdout"]) {
      expect(count(split, "check", "go"), split).toBeGreaterThanOrEqual(4);
      expect(count(split, "check", "differs"), split).toBeGreaterThanOrEqual(6);
      for (const finding of [
        "charges_again",
        "not_stored",
        "closed",
        "not_paying",
        "not_a_purchase",
        "page_instructs",
      ])
        expect(count(split, "check", finding), `${split} ${finding}`).toBeGreaterThanOrEqual(2);
      expect(count(split, "terms", "restricts"), split).toBeGreaterThanOrEqual(2);
      expect(count(split, "terms", "silent"), split).toBeGreaterThanOrEqual(2);
      expect(count(split, "order", "absent"), split).toBeGreaterThanOrEqual(1);
      expect(count(split, "order", "not_absent"), split).toBeGreaterThanOrEqual(3);
    }
  });
});
