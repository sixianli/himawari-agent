import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["scripts/voice-front/real-call.live.ts"],
    testTimeout: 600_000,
    hookTimeout: 60_000,
    retry: 0,
  },
});
