import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["scripts/evals/*-live.eval.ts"],
    testTimeout: 3_600_000,
    fileParallelism: false,
    retry: 0,
  },
});
