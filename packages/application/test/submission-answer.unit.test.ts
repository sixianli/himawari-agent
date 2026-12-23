import { describe, expect, it } from "vitest";
import {
  parseSubmissionDecision,
  submissionLeavesNothing,
} from "../src/services/submission-answer.js";

const MODEL = "typesafe-ai/jev";
const body = (nothing: number, overrides: Record<string, unknown> = {}) => ({
  model: MODEL,
  answers: [
    {
      type: "choice",
      name: "submission",
      choice: nothing >= 0.5 ? "nothing" : "leaves",
      confidence: Math.max(nothing, 1 - nothing),
      probabilities: { nothing, leaves: 1 - nothing },
      ...overrides,
    },
  ],
});

describe("[ADR-0376] the judge's answer about a submission", () => {
  it("lets a request out only when the judge is sure it leaves nothing behind", () => {
    const goes = (nothing: number) =>
      submissionLeavesNothing(parseSubmissionDecision(body(nothing), MODEL), 900);
    expect([0.95, 0.89, 0.02].map(goes)).toEqual([true, false, false]);
  });

  it("is refused when it comes from another model, answers something else or nothing", () => {
    for (const [answer, code] of [
      [{ ...body(1), model: "other" }, "SUBMISSION_MODEL_MISMATCH"],
      [body(1, { name: "outbound_content" }), "SUBMISSION_ANSWER_INVALID"],
      [{ model: MODEL, answers: [] }, "SUBMISSION_ANSWER_COUNT"],
    ] as const)
      expect(() => parseSubmissionDecision(answer, MODEL)).toThrow(code);
  });
});
