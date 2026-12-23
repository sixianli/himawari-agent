import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { failureReason } from "../../scripts/vitest-failure-reason.mjs";

const timedOut = JSON.parse(
  readFileSync(new URL("./fixtures/vitest-timeout/tests.json", import.meta.url), "utf8"),
)
  .testResults.flatMap(({ assertionResults }) => assertionResults)
  .find(({ failureMessages }) => failureMessages?.[0]?.startsWith("Error: STACK_TRACE_ERROR"));

it("says a test timed out and how long it ran, using a report a real vitest timeout wrote", () => {
  expect(failureReason(timedOut)).toMatch(/^超时，跑了 \d+\.\d 秒$/u);
});

it("keeps the first line of a real assertion failure and never calls it a timeout", () => {
  expect(
    failureReason({
      duration: 1234,
      failureMessages: ["AssertionError: expected 0 to be greater than 0\n    at file.ts:1:1"],
    }),
  ).toBe("AssertionError: expected 0 to be greater than 0，跑了 1.2 秒");
  expect(failureReason({})).toBe("报告里没有原因，跑了 0.0 秒");
});
