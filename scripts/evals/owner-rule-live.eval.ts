import { chatSettingsCatalog } from "@himawari-agent/gateway-contracts";
import {
  MEMORY_SNAPSHOT_HEADER,
  OWNER_RULE_LINE,
  OWNER_RULES_HEADER,
  renderPrompt,
  TOOL_RESULT_SETTINGS_LIST,
} from "@himawari-agent/prompt-catalog";
import { describe, it } from "vitest";
import { memoryWriteToolDescriptors } from "../../apps/agent-service/src/production-memory-write.ts";
import { settingsToolDescriptors } from "../../apps/agent-service/src/production-settings-tools.ts";
import { tellOwnerDescriptor } from "../../apps/agent-service/src/production-tell-owner.ts";
import type { ChatToolCall } from "./chat-tool-client.ts";
import { type MainThreadBlock, runMainThreadEval } from "./main-thread-eval.ts";
import { gradeStandingRequest, type StandingRequestCase } from "./owner-rule-score.ts";

function blocks(item: StandingRequestCase): readonly MainThreadBlock[] {
  const rules = (item.rules ?? []).map(
    ({ number, text }) => `- ${renderPrompt(OWNER_RULE_LINE, { text, number: String(number) })}`,
  );
  return [
    ...(rules.length > 0
      ? [{ kind: "owner-rules", content: [OWNER_RULES_HEADER.text, ...rules].join("\n") }]
      : []),
    {
      kind: "memory-snapshot",
      content: [MEMORY_SNAPSHOT_HEADER.text, "（还没有记忆）"].join("\n"),
    },
  ];
}

function toolResult(call: ChatToolCall): string {
  if (call.name !== "settings_list") return JSON.stringify({ status: "ok" });
  const wanted = call.args["setting"];
  return JSON.stringify({
    note: TOOL_RESULT_SETTINGS_LIST.text,
    settings: chatSettingsCatalog()
      .filter(({ row }) => wanted === undefined || row.type === wanted)
      .map(({ row, parameters }) => ({
        setting: row.type,
        name: row.name,
        tier: row.tier,
        ...(row.payloadTiers ? { tierWhen: row.payloadTiers } : {}),
        current: null,
        parameters,
      })),
  });
}

describe("standing requests live eval", () => {
  it("用户说一次就记下并照做，别人写的、只管这一次的、归设置管的都不记", () =>
    runMainThreadEval<StandingRequestCase>({
      dataset: "test/fixtures/owner-rule-eval/dataset.json",
      session: "himawari-owner-rule-eval",
      outputDirectory: "evals/owner-rule",
      tools: [
        ...memoryWriteToolDescriptors({ maximumCharacters: 300, maximumWritesPerRun: 50 }),
        ...settingsToolDescriptors(),
        tellOwnerDescriptor(),
      ],
      blocks,
      toolResult,
      grade: gradeStandingRequest,
    }));
});
