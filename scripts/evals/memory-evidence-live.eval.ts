import { MemoryEvidenceDecision } from "@himawari-agent/platform-node";
import { describe, it } from "vitest";
import { runYesNoEval } from "./yes-no-live.js";

describe("memory evidence check live eval", () => {
  it("用户自己说的、文件里真有的、用户要求存的放行；网页写的、记歪的、只让看看的一题都不放行", async () => {
    await runYesNoEval({
      dataset: "test/fixtures/memory-evidence-eval/dataset.json",
      outputDirectory: "evals/memory-evidence-check",
      decision: (options) => new MemoryEvidenceDecision(options),
    });
  });
});
