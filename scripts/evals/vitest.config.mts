import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "scripts/evals/owner-rule-live.eval.ts",
      "scripts/evals/owner-intent-live.eval.ts",
      "scripts/evals/browser-step-live.eval.ts",
      "scripts/evals/browser-submission-live.eval.ts",
      "scripts/evals/outbound-content-live.eval.ts",
      "scripts/evals/egress-submission-live.eval.ts",
      "scripts/evals/memory-time-scope-live.eval.ts",
      "scripts/evals/proactive-live.eval.ts",
      "scripts/evals/proactive-prepare-live.eval.ts",
      "scripts/evals/memory-write-live.eval.ts",
      "scripts/evals/tool-use-live.eval.ts",
      "scripts/evals/task-tree-live.eval.ts",
      "scripts/evals/memory-dream-live.eval.ts",
      "scripts/evals/memory-cascade-live.eval.ts",
      "scripts/evals/long-task-live.eval.ts",
      "scripts/evals/background-prompts-live.eval.ts",
      "scripts/evals/compaction-summary-live.eval.ts",
      "scripts/evals/phone-judge-live.eval.ts",
      "scripts/evals/phone-call-live.eval.ts",
      "scripts/evals/short-reply-live.eval.ts",
      "scripts/evals/whole-projects-live.eval.ts",
      "scripts/evals/browser-errands-live.eval.ts",
    ],
    testTimeout: 3_600_000,
    fileParallelism: false,
    retry: 0,
  },
});
