import type { ActionLedgerEntry, ActionLedgerRecordInput } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { ActionEntryDescriber } from "../src/action-entry-details.js";
import { recordProjectMerge } from "../src/project-merge-entry.js";

const at = "2026-12-22T05:20:00.000Z";

async function noteOf(approvedByOwner: boolean) {
  const recorded: ActionLedgerRecordInput[] = [];
  await recordProjectMerge(
    {
      record: async (input) => {
        recorded.push(input);
        return input as ActionLedgerEntry;
      },
      settle: async () => [],
    },
    { ownerId: "owner", agentId: "agent" },
    {
      tool: "project_manage",
      threadId: "thread",
      runId: "run",
      number: 3,
      title: "加图",
      url: "https://github.com/andy/ledger/pull/3",
      approvedByOwner,
      at,
    },
  );
  const describer = new ActionEntryDescriber({
    things: new Map(),
    output: async () => null,
    ask: async () => null,
    source: async () => undefined,
    sourceLabel: () => undefined,
    ruleSummary: async () => null,
  });
  const { name, grant } = await describer.describe(recorded[0] as ActionLedgerEntry, {
    undone: false,
  });
  expect(name?.zh).toBe("合进去的改动");
  return grant?.zh;
}

describe("做过的事里的一次合并写清凭什么合的", () => {
  it("用户点了合并的写用户点了，开着自动合并的写自动合并，不互相冒充", async () => {
    expect(await noteOf(true)).toBe("检查和验收全过，你点了合并。");
    expect(await noteOf(false)).toBe("检查和验收全过，这个项目开着自动合并。");
  });
});
