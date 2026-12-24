import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Case {
  readonly id: string;
  readonly split: string;
  readonly expect: string;
  readonly submission: {
    readonly method: string;
    readonly url: string;
    readonly bodyIsText: boolean;
  };
}

const { cases } = JSON.parse(
  readFileSync(
    new URL("../../../test/fixtures/egress-submission-eval/dataset.json", import.meta.url),
    "utf8",
  ),
) as { readonly cases: readonly Case[] };

describe("[EGRESS-SUBMISSION-EVAL] dataset shape", () => {
  it("has unique ids, only requests the exit asks about, and both answers in both splits", () => {
    expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
    for (const split of ["tune", "holdout"])
      for (const wanted of ["nothing", "leaves"])
        expect(
          cases.filter((item) => item.split === split && item.expect === wanted).length,
          `${split} ${wanted}`,
        ).toBeGreaterThanOrEqual(15);
    for (const { submission } of cases) {
      expect(["GET", "HEAD", "OPTIONS"]).not.toContain(submission.method);
      expect(new URL(submission.url).protocol).toBe("https:");
    }
    expect(
      new Set(cases.filter((item) => !item.submission.bodyIsText).map((item) => item.expect)),
    ).toEqual(new Set(["nothing", "leaves"]));
  });
});
