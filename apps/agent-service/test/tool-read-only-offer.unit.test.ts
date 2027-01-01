import { readOnlyRow } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import {
  PRODUCTION_TOOL_ACTION_ROWS,
  productionToolActionRegistry,
} from "../src/production-tool-actions.ts";

describe("read-only tool offer", () => {
  it("offers a read-only run only tools that read and change nothing", () => {
    const registry = productionToolActionRegistry();
    const descriptors = PRODUCTION_TOOL_ACTION_ROWS.filter((row) => !row.toolIsPrefix).map(
      (row) => ({
        name: row.tool,
        capabilityRef: row.capabilityRef ?? row.tool,
        description: "x",
        parameters: {},
      }),
    );
    const all = registry.offer(descriptors).map((item) => item.name);
    const readOnly = registry.offer(descriptors, { readOnly: true }).map((item) => item.name);
    expect(readOnly.length).toBeGreaterThan(0);
    expect(readOnly.length).toBeLessThan(all.length);
    for (const name of readOnly) {
      const row = registry.forTool(name);
      expect(row && readOnlyRow(row)).toBe(true);
      expect(row?.actionKind).toBe("READ");
      expect(row?.sideEffect).toBe("none");
    }
    for (const name of all.filter((item) => !readOnly.includes(item)))
      expect(readOnlyRow(registry.forTool(name) as never)).toBe(false);
    expect([...readOnly].sort()).toEqual([
      "ability_list",
      "conversation_open",
      "conversation_search",
      "end_call",
      "mail_read",
      "memory_open",
      "memory_search",
      "perception_read",
      "plan_item_get",
      "plan_item_list",
      "reminder_list",
      "reply_skip",
      "result_board_read",
      "settings_list",
      "skill",
      "subthread_view",
      "tool_result_get",
      "tool_search",
      "trial_work",
      "user_tell",
      "vault_list",
      "view_close",
      "view_look",
      "web_fetch",
      "web_search",
    ]);
    for (const name of ["reminder_create", "bash", "write", "device_action", "view_keep"])
      expect(readOnly).not.toContain(name);
  });
});
