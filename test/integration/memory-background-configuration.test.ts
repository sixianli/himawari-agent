import { readFile } from "node:fs/promises";
import { parseProductConfiguration } from "@himawari-agent/platform-node";
import { expect, it } from "vitest";

const LOADED_AT = "2026-12-14T06:00:00.000Z";

async function withBackground(background: unknown) {
  const base = JSON.parse(
    await readFile(new URL("./fixtures/file-summary/configuration.json", import.meta.url), "utf8"),
  ) as { memory: Record<string, unknown> };
  return () =>
    parseProductConfiguration({ ...base, memory: { ...base.memory, background } }, LOADED_AT);
}

it("[memory-background-health] reads how often upkeep checks and after how many checks waiting work counts as a backlog", async () => {
  const parse = await withBackground({
    checkEveryMs: 30_000,
    firstRetryMs: 60_000,
    longestRetryMs: 3_600_000,
    lateAfterChecks: 3,
  });
  expect(parse().memory.background).toEqual({
    checkEveryMs: 30_000,
    firstRetryMs: 60_000,
    longestRetryMs: 3_600_000,
    lateAfterChecks: 3,
  });
});

it.each([
  ["zero checks", { lateAfterChecks: 0 }, "lateAfterChecks"],
  ["a fraction of a check", { lateAfterChecks: 1.5 }, "lateAfterChecks"],
  ["an unknown field", { lateAfterMinutes: 2 }, "lateAfterMinutes"],
  [
    "a first retry longer than the longest",
    { firstRetryMs: 7_200_000, longestRetryMs: 60_000 },
    "firstRetryMs",
  ],
])(
  "[memory-background-health] refuses upkeep settings with %s",
  async (_name, background, field) => {
    const parse = await withBackground(background);
    let thrown: unknown;
    try {
      parse();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(JSON.stringify((thrown as { details?: unknown }).details)).toContain(field);
  },
);
