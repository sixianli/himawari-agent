import { judgeStandingRequest } from "@himawari-agent/application";
import { describe, it } from "vitest";
import { runYesNoEval } from "./yes-no-live.js";

describe("standing request check live eval", () => {
  it("用户亲口提的长期要求放行，只管一次的、别人写的、解释走样的一题都不放行", async () => {
    await runYesNoEval({
      kind: "standingRequest",
      dataset: "test/fixtures/standing-request-eval/dataset.json",
      outputDirectory: "evals/standing-request-check",
      check: judgeStandingRequest,
    });
  });
});
