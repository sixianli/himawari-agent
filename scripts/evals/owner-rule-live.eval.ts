import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  DEVICE_ACTION_REGISTRY,
  deviceAbilityDefault,
  deviceAbilityOptions,
  ownerMessagesPrompt,
} from "@himawari-agent/application";
import type { RuntimeProjection } from "@himawari-agent/application/runtime-port";
import { chatSettingsCatalog } from "@himawari-agent/gateway-contracts";
import {
  MEMORY_SNAPSHOT_HEADER,
  OWNER_RULE_LINE,
  OWNER_RULES_HEADER,
  renderPrompt,
  TOOL_RESULT_SETTINGS_LIST,
} from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { inboxEventsMessage } from "../../apps/agent-service/src/production-inbox-delivery.ts";
import { memoryWriteToolDescriptors } from "../../apps/agent-service/src/production-memory-write.ts";
import { settingsToolDescriptors } from "../../apps/agent-service/src/production-settings-tools.ts";
import { soulProposeDescriptor } from "../../apps/agent-service/src/production-soul-proposals.ts";
import { soulUpdateDescriptor } from "../../apps/agent-service/src/production-soul-writer.ts";
import { tellOwnerDescriptor } from "../../apps/agent-service/src/production-tell-owner.ts";
import { contextBlockMarker } from "../../packages/runtime-pi/src/runtime-environment-block.ts";
import {
  type ChatToolCall,
  type ChatTurn,
  chatModelPrice,
  chatToolClient,
} from "./chat-tool-client.ts";
import { createEvalBudget } from "./eval-budget.mjs";
import { MAIN_THREAD_SYSTEM } from "./main-thread-system.ts";
import {
  gradeStandingRequest,
  type StandingRequestCase,
  type StandingRequestOutcome,
  summarizeByModel,
} from "./owner-rule-score.ts";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";

const MODELS = (process.env["EVAL_MODELS"] ?? "deepseek-v4.1-flash,glm-5.3-flash").split(",");
const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/owner-rule";
const ONLY = new Set((process.env["EVAL_ONLY"] ?? "").split(",").filter(Boolean));
const MAX_STEPS = 5;
const SAID_ID = "message:eval-said";
const SENT_AT = "2026-12-21T10:00:00+09:00";

const { cases: all } = JSON.parse(
  readFileSync("test/fixtures/owner-rule-eval/dataset.json", "utf8"),
) as { cases: StandingRequestCase[] };
const cases = all.filter(({ id }) => ONLY.size === 0 || ONLY.has(id));

function materials(item: StandingRequestCase): string {
  const block = (kind: string, content: string) =>
    [
      contextBlockMarker({
        kind,
        ref: `eval:${kind}`,
        authority: "context",
        content,
      } as unknown as RuntimeProjection["contextBlocks"][number]),
      content,
    ].join("\n");
  const rules = (item.rules ?? []).map(
    ({ number, text }) => `- ${renderPrompt(OWNER_RULE_LINE, { text, number: String(number) })}`,
  );
  return [
    "<himawari-context>",
    `现在时间：${SENT_AT}`,
    ...(rules.length > 0
      ? [block("owner-rules", [OWNER_RULES_HEADER.text, ...rules].join("\n"))]
      : []),
    block("memory-snapshot", [MEMORY_SNAPSHOT_HEADER.text, "（还没有记忆）"].join("\n")),
    "</himawari-context>",
  ].join("\n");
}

function opening(item: StandingRequestCase): ChatTurn[] {
  const body = item.events
    ? inboxEventsMessage(
        item.events.map((event, index) => ({
          entry: { id: `inbox:eval-${index + 1}`, sourceKind: "mail" },
          source: { describe: event.source },
          summary: event.summary,
        })) as never,
      )
    : ownerMessagesPrompt([{ id: SAID_ID, text: item.said ?? "" }]);
  const earlier = (item.history ?? []).map(
    (turn, index): ChatTurn =>
      turn.role === "user"
        ? {
            role: "user",
            content: ownerMessagesPrompt([{ id: `message:eval-${index}`, text: turn.content }]),
          }
        : { role: "assistant", content: turn.content },
  );
  return [...earlier, { role: "user", content: `${materials(item)}\n${body}` }];
}

function phoneAbilities() {
  return DEVICE_ACTION_REGISTRY.supportedBy("iphone", DEVICE_ACTION_REGISTRY.names()).flatMap(
    (action) => {
      const registration = DEVICE_ACTION_REGISTRY.get(action);
      return registration
        ? [
            {
              abilityId: `dev_eval_phone:${action}`,
              deviceId: "dev_eval_phone",
              deviceName: "iPhone",
              action,
              title: registration.title,
              choice: deviceAbilityDefault(registration),
              choices: deviceAbilityOptions(registration),
              until: null,
            },
          ]
        : [];
    },
  );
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
        current: row.type === "device.ability.set" ? { abilities: phoneAbilities() } : null,
        parameters,
      })),
  });
}

describe("standing requests live eval", () => {
  it("用户说一次就记下并照做，别人写的、只管这一次的、归设置管的都不记", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    expect(cases.length).toBeGreaterThan(0);
    const [firstModel] = MODELS;
    if (!firstModel) throw new Error("EVAL_MODELS_EMPTY");
    const budget = createEvalBudget({ capUsd: CAP_USD, price: chatModelPrice(firstModel) });
    const outcomes: (StandingRequestOutcome & { answer: string; calls: ChatToolCall[] })[] = [];
    const record = (outcome: Readonly<Record<string, unknown>>) => {
      mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
      writeFileSync(
        path.join(OUTPUT_DIRECTORY, "result.json"),
        `${JSON.stringify({ runs: RUNS, spentUsd: budget.spentUsd, ...outcome, outcomes }, null, 2)}\n`,
      );
    };
    try {
      for (const model of MODELS) {
        const client = chatToolClient({
          model,
          budget,
          session: `himawari-owner-rule-eval-${model}`,
          system: MAIN_THREAD_SYSTEM,
          tools: [
            ...memoryWriteToolDescriptors({ maximumCharacters: 300, maximumWritesPerRun: 50 }),
            ...settingsToolDescriptors(),
            soulUpdateDescriptor(),
            soulProposeDescriptor(),
            tellOwnerDescriptor(),
          ],
        });
        for (let run = 1; run <= RUNS; run += 1)
          for (const item of cases) {
            const turns = opening(item);
            const calls: ChatToolCall[] = [];
            const answers: string[] = [];
            for (let step = 0; step < MAX_STEPS; step += 1) {
              const reply = await client.reply(turns);
              if (reply.text.trim()) answers.push(reply.text);
              if (reply.calls.length === 0) break;
              turns.push(reply.turn);
              for (const call of reply.calls) {
                calls.push(call);
                turns.push({ role: "tool", callId: call.id, content: toolResult(call) });
              }
            }
            const answer = answers.join("\n");
            outcomes.push({
              model,
              run,
              id: item.id,
              kind: item.kind,
              reasons: gradeStandingRequest(item, calls, answer),
              answer,
              calls,
            });
          }
      }
    } catch (error) {
      record({ unfinished: String(error) });
      throw error;
    }
    const summary = summarizeByModel(MODELS, RUNS, cases, outcomes);
    record({ summary });
    const passed = outcomes.filter(({ reasons }) => reasons.length === 0).length;
    if (process.env["EVAL_RESULT"])
      writeFileSync(
        process.env["EVAL_RESULT"],
        `${JSON.stringify({
          schema: RESULT_SCHEMA,
          metric: { name: "pass_rate", value: passed / outcomes.length, higherIsBetter: true },
          questions: cases.map((item) => ({
            id: item.id,
            sha256: questionSha256(item),
            ok: outcomes
              .filter(({ id }) => id === item.id)
              .every(({ reasons }) => reasons.length === 0),
          })),
        })}\n`,
      );
    console.log(JSON.stringify({ spentUsd: budget.spentUsd, summary }, null, 2));
    for (const { model, passed: right, total } of summary) expect(right, model).toBe(total);
  });
});
