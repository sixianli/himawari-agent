import { SUBMISSION_QUESTION } from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import { DECISION_REQUEST_MAXIMUM_BYTES } from "../src/decision-gateway.js";
import { submissionRequestBody } from "../src/submission-decision.js";

const MODEL = "typesafe-ai/jev";
const submission = {
  method: "POST",
  url: "https://shop.example/search",
  contentType: "application/json",
  body: '{"q":"rent"}',
  bodyIsText: true,
  bodyTruncated: false,
};
const dataOf = (request: string) => JSON.parse(request).input[0].content[0].data;

describe("[ADR-0376] submission decision", () => {
  it("asks one question with zero data retention and masks keys in what it shows the judge", () => {
    const request = submissionRequestBody(MODEL, {
      ...submission,
      body: "note=1&密码：Qz7mWx42Lp",
    });
    const body = JSON.parse(request);
    expect(body.providerOptions.gateway.zeroDataRetention).toBe(true);
    expect(body.questions).toEqual([
      {
        type: "choice",
        name: "submission",
        instructions: SUBMISSION_QUESTION.text,
        choices: [{ value: "nothing" }, { value: "leaves" }],
      },
    ]);
    expect(dataOf(request)).toMatchObject({
      method: "POST",
      url: submission.url,
      contentType: "application/json",
      readable: true,
      onlyStart: false,
    });
    expect(request).not.toContain("Qz7mWx42Lp");
  });

  it("shows as much of a long body as fits and says it is only the start", () => {
    for (const body of ["字".repeat(16_000), '"'.repeat(16_000), "\u0001".repeat(16_000)]) {
      const request = submissionRequestBody(MODEL, { ...submission, body });
      expect(Buffer.byteLength(request)).toBeLessThanOrEqual(DECISION_REQUEST_MAXIMUM_BYTES);
      const data = dataOf(request);
      expect(data.body.length).toBeGreaterThan(1_000);
      expect(body.startsWith(data.body)).toBe(true);
      expect(data.onlyStart).toBe(data.body.length < body.length);
    }
    expect(() =>
      submissionRequestBody(MODEL, {
        ...submission,
        url: `https://shop.example/${"a-".repeat(20_000)}`,
      }),
    ).toThrow("SUBMISSION_INPUT_TOO_LARGE");
  });
});
