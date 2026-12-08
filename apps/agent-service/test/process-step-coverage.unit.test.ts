import {
  PROCESS_STEP_ICONS_USED,
  PROCESS_STEP_TOOL_PREFIXES,
  PROCESS_STEP_TOOLS,
} from "@himawari-agent/gateway-contracts";
import {
  PROCESS_ACTIVITY_FALLBACK_ICON,
  PROCESS_ACTIVITY_ICONS,
} from "@himawari-agent/prompt-catalog";
import { expect, it } from "vitest";
import { PRODUCTION_TOOL_ACTION_ROWS } from "../src/production-tool-actions.js";

it("[ICON-5] every tool Himawari can be offered has its own step name and icon, and no entry outlives its tool", () => {
  const offered = PRODUCTION_TOOL_ACTION_ROWS.map(({ tool }) => tool).sort();
  expect([...PROCESS_STEP_TOOLS].sort()).toEqual(offered);
  expect(
    PRODUCTION_TOOL_ACTION_ROWS.filter((row) => row.toolIsPrefix).map(({ tool }) => tool),
  ).toEqual([...PROCESS_STEP_TOOL_PREFIXES]);
  for (const icon of PROCESS_STEP_ICONS_USED) {
    expect(PROCESS_ACTIVITY_ICONS as readonly string[]).toContain(icon);
    expect(icon).not.toBe(PROCESS_ACTIVITY_FALLBACK_ICON);
  }
});
