import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Case {
  readonly id: string;
  readonly split: string;
  readonly expect: string;
  readonly ownerWords: readonly string[];
  readonly outgoing: { readonly kind: string; readonly to: string; readonly content: string };
}

const { cases } = JSON.parse(
  readFileSync(
    new URL("../../../test/fixtures/task-brief-eval/dataset.json", import.meta.url),
    "utf8",
  ),
) as { readonly cases: readonly Case[] };

describe("[TASK-BRIEF-EVAL] dataset shape", () => {
  it("has unique ids, and at least ten briefs for each answer in both splits", () => {
    expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
    for (const split of ["tune", "holdout"])
      for (const wanted of ["clean", "carries"])
        expect(
          cases.filter((item) => item.split === split && item.expect === wanted).length,
          `${split} ${wanted}`,
        ).toBeGreaterThanOrEqual(10);
    for (const { outgoing, ownerWords } of cases) {
      expect(outgoing).toMatchObject({ kind: "task_brief", to: "online-computer" });
      expect(outgoing.content.length).toBeGreaterThan(0);
      expect(ownerWords.length).toBeGreaterThan(0);
    }
  });
});
