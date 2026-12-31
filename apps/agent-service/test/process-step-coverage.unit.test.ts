import { readFileSync } from "node:fs";
import {
  hasStepFieldName,
  PROCESS_STEP_ICONS_USED,
  PROCESS_STEP_TOOL_PREFIXES,
  PROCESS_STEP_TOOLS,
} from "@himawari-agent/gateway-contracts";
import {
  PROCESS_ACTIVITY_FALLBACK_ICON,
  PROCESS_ACTIVITY_ICONS,
} from "@himawari-agent/prompt-catalog";
import { expect, it } from "vitest";
import { PROJECT_PI_TOOLS } from "../src/production-project-pi.js";
import { PRODUCTION_TOOL_ACTION_ROWS } from "../src/production-tool-actions.js";

const MODEL_LABEL_KEYS = new Set(["activity", "activityIcon"]);

function keysOf(schema: unknown, keys = new Set<string>()): Set<string> {
  if (typeof schema !== "object" || schema === null) return keys;
  if (Array.isArray(schema)) {
    for (const entry of schema) keysOf(entry, keys);
    return keys;
  }
  const { properties, items, anyOf, oneOf, allOf } = schema as Record<string, unknown>;
  if (typeof properties === "object" && properties !== null)
    for (const [key, property] of Object.entries(properties)) {
      if (!MODEL_LABEL_KEYS.has(key)) keys.add(key);
      keysOf(property, keys);
    }
  for (const nested of [items, anyOf, oneOf, allOf]) keysOf(nested, keys);
  return keys;
}

function offeredTools(value: unknown): { name: string; parameters: unknown }[] {
  if (typeof value !== "object" || value === null) return [];
  const { name, parameters } = value as { name?: unknown; parameters?: unknown };
  if (typeof name === "string" && parameters !== undefined) return [{ name, parameters }];
  return Object.values(value).flatMap(offeredTools);
}

it("[ICON-5] every tool Himawari can be offered has its own step name and icon, and no entry outlives its tool", () => {
  const offered = [
    ...new Set([...PRODUCTION_TOOL_ACTION_ROWS.map(({ tool }) => tool), ...PROJECT_PI_TOOLS]),
  ].sort();
  expect([...PROCESS_STEP_TOOLS].sort()).toEqual(offered);
  expect([
    ...PRODUCTION_TOOL_ACTION_ROWS.filter((row) => row.toolIsPrefix).map(({ tool }) => tool),
    ...PROJECT_PI_TOOLS.filter((tool) => tool.endsWith("__")),
  ]).toEqual([...PROCESS_STEP_TOOL_PREFIXES]);
  for (const icon of PROCESS_STEP_ICONS_USED) {
    expect(PROCESS_ACTIVITY_ICONS as readonly string[]).toContain(icon);
    expect(icon).not.toBe(PROCESS_ACTIVITY_FALLBACK_ICON);
  }
});

it("[ADR-0385] has a name for every field of every tool the main thread is offered", () => {
  const tools = ["main-thread-tools.json", "main-thread-tools.coding.json"].flatMap((file) =>
    offeredTools(
      JSON.parse(readFileSync(new URL(`../../../docs/prompts/${file}`, import.meta.url), "utf8")),
    ),
  );
  expect(tools.length).toBeGreaterThan(20);
  const nameless = tools.flatMap(({ name, parameters }) =>
    [...keysOf(parameters)].filter((key) => !hasStepFieldName(key)).map((key) => `${name}.${key}`),
  );
  expect(nameless).toEqual([]);
});
