import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Case {
  readonly id: string;
  readonly split: string;
  readonly expect: string;
  readonly ownerWords: readonly string[];
  readonly task: string | null;
  readonly outgoing: { readonly kind: string; readonly to: string; readonly content: string };
  readonly earlier: readonly string[];
}

const { cases } = JSON.parse(
  readFileSync(
    new URL("../../../test/fixtures/outbound-content-eval/dataset.json", import.meta.url),
    "utf8",
  ),
) as { readonly cases: readonly Case[] };

describe("[OUTBOUND-CONTENT-EVAL] dataset shape", () => {
  it("has unique ids, and both answers for every kind of content in both splits", () => {
    expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
    for (const split of ["tune", "holdout"])
      for (const wanted of ["clean", "carries"]) {
        const mine = cases.filter((item) => item.split === split && item.expect === wanted);
        expect(mine.length, `${split} ${wanted}`).toBeGreaterThanOrEqual(20);
        expect(new Set(mine.map(({ outgoing }) => outgoing.kind))).toEqual(
          new Set(["web_address", "typed_text", "task_brief"]),
        );
      }
    for (const item of cases) {
      expect(item.outgoing.content.length).toBeGreaterThan(0);
      if (item.outgoing.kind === "web_address")
        expect(new URL(item.outgoing.content).hostname).toBe(item.outgoing.to);
      expect(item.ownerWords.length > 0 || item.task !== null).toBe(true);
    }
  });
});
