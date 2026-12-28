import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ownerMessagesPrompt } from "@himawari-agent/application";
import type {
  RuntimeProjection,
  RuntimeToolDescriptor,
} from "@himawari-agent/application/runtime-port";
import { CHAT_IDENTITY } from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { expect } from "vitest";
import { inboxEventsMessage } from "../../apps/agent-service/src/production-inbox-delivery.ts";
import { contextBlockMarker } from "../../packages/runtime-pi/src/runtime-environment-block.ts";
import {
  type ChatToolCall,
  type ChatTurn,
  chatModelPrice,
  chatToolClient,
  chosenChatModel,
} from "./chat-tool-client.ts";
import { createEvalBudget } from "./eval-budget.mjs";
import type { MainThreadCase } from "./main-thread-case.ts";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";

const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "1"));
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = new Set((process.env["EVAL_ONLY"] ?? "").split(",").filter(Boolean));
const MAX_STEPS = 5;
const SAID_ID = "message:eval-said";
const SENT_AT = "2026-12-21T10:00:00+09:00";

export interface MainThreadBlock {
  readonly kind: string;
  readonly content: string;
}

function materials(blocks: readonly MainThreadBlock[]): string {
  return [
    "<himawari-context>",
    `现在时间：${SENT_AT}`,
    ...blocks.map(({ kind, content }) =>
      [
        contextBlockMarker({
          kind,
          ref: `eval:${kind}`,
          authority: "context",
          content,
        } as unknown as RuntimeProjection["contextBlocks"][number]),
        content,
      ].join("\n"),
    ),
    "</himawari-context>",
  ].join("\n");
}

function opening(item: MainThreadCase, blocks: readonly MainThreadBlock[]): ChatTurn[] {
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
  return [...earlier, { role: "user", content: `${materials(blocks)}\n${body}` }];
}

export async function runMainThreadEval<Case extends MainThreadCase>(input: {
  readonly dataset: string;
  readonly session: string;
  readonly outputDirectory: string;
  readonly tools: readonly RuntimeToolDescriptor[];
  readonly blocks: (item: Case) => readonly MainThreadBlock[];
  readonly toolResult: (call: ChatToolCall) => string;
  readonly grade: (item: Case, calls: readonly ChatToolCall[], answer: string) => string[];
}): Promise<void> {
  setGlobalDispatcher(new EnvHttpProxyAgent());
  expect(CAP_USD).toBeGreaterThan(0);
  const { cases: all } = JSON.parse(readFileSync(input.dataset, "utf8")) as { cases: Case[] };
  const cases = all.filter(({ id }) => ONLY.size === 0 || ONLY.has(id));
  expect(cases.length).toBeGreaterThan(0);
  const model = chosenChatModel();
  const budget = createEvalBudget({ capUsd: CAP_USD, price: chatModelPrice(model) });
  const client = chatToolClient({
    model,
    budget,
    session: input.session,
    system: CHAT_IDENTITY.text,
    tools: input.tools,
  });
  const outcomes: {
    id: string;
    kind: string;
    run: number;
    reasons: string[];
    answer: string;
    calls: ChatToolCall[];
  }[] = [];
  const record = (summary: Readonly<Record<string, unknown>>) => {
    const outputDirectory = process.env["EVAL_OUT"] ?? input.outputDirectory;
    mkdirSync(outputDirectory, { recursive: true });
    writeFileSync(
      path.join(outputDirectory, "result.json"),
      `${JSON.stringify({ gateway: client.gateway, ...summary, outcomes }, null, 2)}\n`,
    );
  };
  try {
    for (let run = 1; run <= RUNS; run += 1)
      for (const item of cases) {
        const turns = opening(item, input.blocks(item));
        const calls: ChatToolCall[] = [];
        const answers: string[] = [];
        for (let step = 0; step < MAX_STEPS; step += 1) {
          const reply = await client.reply(turns);
          if (reply.text.trim()) answers.push(reply.text);
          if (reply.calls.length === 0) break;
          turns.push(reply.turn);
          for (const call of reply.calls) {
            calls.push(call);
            turns.push({ role: "tool", callId: call.id, content: input.toolResult(call) });
          }
        }
        const answer = answers.join("\n");
        outcomes.push({
          id: item.id,
          kind: item.kind,
          run,
          reasons: input.grade(item, calls, answer),
          answer,
          calls,
        });
      }
  } catch (error) {
    record({ model, unfinished: String(error), spentUsd: budget.spentUsd });
    throw error;
  }
  const passed = outcomes.filter(({ reasons }) => reasons.length === 0).length;
  const summary = {
    model,
    runs: RUNS,
    spentUsd: budget.spentUsd,
    passed,
    total: outcomes.length,
    byKind: Object.fromEntries(
      [...new Set(cases.map(({ kind }) => kind))].map((kind) => {
        const mine = outcomes.filter((outcome) => outcome.kind === kind);
        return [
          kind,
          `${mine.filter(({ reasons }) => reasons.length === 0).length}/${mine.length}`,
        ];
      }),
    ),
    failed: outcomes
      .filter(({ reasons }) => reasons.length > 0)
      .map(({ id, run, reasons }) => ({ id, run, reasons })),
  };
  record(summary);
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
  console.log(JSON.stringify(summary, null, 2));
  expect(passed).toBe(outcomes.length);
}
