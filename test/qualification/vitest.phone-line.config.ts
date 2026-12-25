import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "qualification-phone-line",
    environment: "node",
    include: ["test/qualification/phone-line-qualification.ts"],
    fileParallelism: false,
    allowOnly: false,
    passWithNoTests: false,
    testTimeout: 30_000,
    retry: 0,
  },
});
