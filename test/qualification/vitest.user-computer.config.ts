import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "qualification-user-computer",
    environment: "node",
    include: [
      "test/qualification/user-computer-qualification.ts",
      "test/qualification/project-computer-qualification.ts",
      "test/qualification/draft-saves-qualification.ts",
      "test/qualification/own-files-qualification.ts",
    ],
    fileParallelism: false,
    allowOnly: false,
    passWithNoTests: false,
    retry: 0,
  },
});
