import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "scripts/evals/memory-capture-live.eval.ts",
      "scripts/evals/memory-conversation-review-live.eval.ts",
      "scripts/evals/owner-rule-live.eval.ts",
      "scripts/evals/owner-intent-live.eval.ts",
      "scripts/evals/memory-time-scope-live.eval.ts",
      "scripts/evals/proactive-live.eval.ts",
      "scripts/evals/memory-write-live.eval.ts",
      "scripts/evals/tool-use-live.eval.ts",
      "scripts/evals/task-tree-live.eval.ts",
      "scripts/evals/memory-dream-live.eval.ts",
      "scripts/evals/memory-cascade-live.eval.ts",
    ],
    testTimeout: 3_600_000,
    fileParallelism: false,
    retry: 0,
  },
});
