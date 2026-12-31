import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type Api,
  type AssistantMessage,
  type Context,
  getSupportedThinkingLevels,
  type Message,
  type Model,
  type ModelThinkingLevel,
  type Tool,
} from "@earendil-works/pi-ai";
import { builtinModels, getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { CHAT_CALL_RULES } from "@himawari-agent/prompt-catalog";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { CALL_TOOLS } from "./call-tools.ts";
import { createEvalBudget } from "./eval-budget.mjs";
import { API_KEY } from "./eval-model.ts";
import { MAIN_THREAD_SYSTEM } from "./main-thread-system.ts";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";

const PROVIDER = "opencode-go";
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/call-first-word";
const ASKED = (process.env["EVAL_ONLY"] || process.env["EVAL_MODEL"] || "")
  .split(",")
  .filter(Boolean);
const WITH_TOOLS = "+tools";
const ASKED_THROUGH = "@";
const ANSWER_MAX_TOKENS = 2_048;
const ASK_TIMEOUT_MS = 60_000;

const dataset = JSON.parse(
  readFileSync("test/fixtures/call-first-word-eval/dataset.json", "utf8"),
) as {
  readonly historyCharacters: readonly number[];
  readonly earlier: readonly { readonly asks: string; readonly answers: string }[];
  readonly places: readonly string[];
  readonly things: readonly string[];
  readonly lines: readonly { readonly id: string; readonly says: string }[];
};

interface Heard {
  readonly line: string;
  readonly firstTextMs: number | null;
  readonly firstEventMs: number | null;
  readonly doneMs: number;
  readonly input: number;
  readonly cacheRead: number;
  readonly output: number;
}

function answered(model: Model<Api>, text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 0,
  };
}

function earlierTalk(model: Model<Api>, characters: number): Message[] {
  const messages: Message[] = [];
  for (let day = 1, written = 0; written < characters; day += 1) {
    const pair = dataset.earlier[day % dataset.earlier.length];
    const place = dataset.places[day % dataset.places.length] ?? "";
    const thing = dataset.things[day % dataset.things.length] ?? "";
    if (!pair) throw new Error("CALL_FIRST_WORD_DATASET_EMPTY");
    const filled = (text: string) =>
      text.replaceAll("{n}", String(day)).replaceAll("{place}", place).replaceAll("{thing}", thing);
    const asks = filled(pair.asks);
    const answers = filled(pair.answers);
    messages.push({ role: "user", content: asks, timestamp: 0 }, answered(model, answers));
    written += asks.length + answers.length;
  }
  return messages;
}

function middle(values: readonly number[]): number | null {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)] ?? null;
}

interface Examined {
  readonly model: Model<Api>;
  readonly levels: readonly ModelThinkingLevel[];
  readonly tools: Tool[];
}

function examined(name: string): Examined {
  const [asked = "", ...chosen] = name.split(":");
  const tools = asked.endsWith(WITH_TOOLS)
    ? CALL_TOOLS.flatMap((tool) =>
        "parameters" in tool
          ? [{ name: tool.name, description: tool.description, parameters: tool.parameters }]
          : [],
      )
    : [];
  const [id, api] = asked.replace(WITH_TOOLS, "").split(ASKED_THROUGH);
  const published = (getBuiltinModels(PROVIDER) as Model<Api>[]).find(
    (offered) => offered.id === id,
  );
  if (!published) throw new Error(`CALL_FIRST_WORD_MODEL_UNKNOWN ${id}`);
  const model = api ? { ...published, api } : published;
  const offered = getSupportedThinkingLevels(model);
  const levels = chosen.length > 0 ? offered.filter((level) => chosen.includes(level)) : offered;
  if (levels.length === 0) throw new Error(`CALL_FIRST_WORD_LEVEL_UNKNOWN ${name}`);
  return { model, levels, tools: tools as Tool[] };
}

describe.skipIf(!(CAP_USD > 0))("通话里长长的历史后面，隔多久听到第一个字", () => {
  it("每个型号、每档想多深，历史短和长各接着问一串", async () => {
    if (process.env["HTTPS_PROXY"]) setGlobalDispatcher(new EnvHttpProxyAgent());
    const runtime = builtinModels();
    const rows: Record<string, unknown>[] = [];
    const errors: string[] = [];
    let spentUsd = 0;
    for (const name of ASKED) {
      const { model, levels, tools } = examined(name);
      const budget = createEvalBudget({ capUsd: CAP_USD - spentUsd, price: model.cost });
      for (const level of levels)
        for (const characters of dataset.historyCharacters) {
          const system = `${MAIN_THREAD_SYSTEM}\n\n${CHAT_CALL_RULES.text}`;
          const messages = earlierTalk(model, characters);
          const sessionId = `first-word-${process.env["GITHUB_RUN_ID"] ?? "local"}-${name.replace(/[^a-z0-9.]+/gu, "-")}-${level}-${characters}`;
          const heard: Heard[] = [];
          for (const { id, says } of dataset.lines) {
            messages.push({ role: "user", content: says, timestamp: 0 });
            const context: Context = { systemPrompt: system, messages: [...messages], tools };
            const admission = budget.admit({
              requestBytes: Buffer.byteLength(JSON.stringify(context)),
              maxOutputTokens: ANSWER_MAX_TOKENS,
            });
            const askedAt = performance.now();
            let firstTextMs: number | null = null;
            let firstEventMs: number | null = null;
            const stream = runtime.streamSimple(model, context, {
              apiKey: API_KEY,
              sessionId,
              maxTokens: ANSWER_MAX_TOKENS,
              signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
              ...(level === "off" ? {} : { reasoning: level }),
            });
            for await (const event of stream) {
              if (event.type === "start") continue;
              firstEventMs ??= Math.round(performance.now() - askedAt);
              if (event.type === "text_delta")
                firstTextMs ??= Math.round(performance.now() - askedAt);
            }
            const answer = await stream.result();
            const failed = answer.stopReason === "error" || answer.stopReason === "aborted";
            admission.settle(failed ? {} : answer.usage);
            if (failed) {
              errors.push(`${name}/${level}/${characters}/${id} ${answer.errorMessage ?? ""}`);
              break;
            }
            heard.push({
              line: id,
              firstTextMs,
              firstEventMs,
              doneMs: Math.round(performance.now() - askedAt),
              input: answer.usage.input,
              cacheRead: answer.usage.cacheRead,
              output: answer.usage.output,
            });
            messages.push(answer);
          }
          const warm = heard.slice(1);
          const row = {
            model: model.id,
            api: model.api,
            tools: tools.length,
            level,
            characters,
            coldFirstTextMs: heard[0]?.firstTextMs ?? null,
            warmFirstTextMs: middle(warm.flatMap(({ firstTextMs }) => firstTextMs ?? [])),
            warmFirstEventMs: middle(warm.flatMap(({ firstEventMs }) => firstEventMs ?? [])),
            warmDoneMs: middle(warm.map(({ doneMs }) => doneMs)),
            heard,
          };
          rows.push(row);
          console.log(`CALL_FIRST_WORD ${JSON.stringify(row)}`);
        }
      spentUsd += budget.spentUsd;
    }
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    const summary = { errors, spentUsd };
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "call-first-word.json"),
      `${JSON.stringify({ summary, rows }, null, 1)}\n`,
    );
    const heardOf = (id: string) =>
      rows.flatMap(({ heard }) => heard as Heard[]).filter(({ line }) => line === id);
    const allHeard = (id: string) =>
      rows.length > 0 &&
      heardOf(id).length === rows.length &&
      heardOf(id).every(({ firstTextMs }) => firstTextMs !== null);
    if (process.env["EVAL_RESULT"])
      writeFileSync(
        process.env["EVAL_RESULT"],
        `${JSON.stringify({
          schema: RESULT_SCHEMA,
          metric: {
            name: "pass_rate",
            value: dataset.lines.filter(({ id }) => allHeard(id)).length / dataset.lines.length,
            higherIsBetter: true,
          },
          questions: dataset.lines.map((line) => ({
            id: line.id,
            sha256: questionSha256(line),
            ok: allHeard(line.id),
          })),
        })}\n`,
      );
    console.log(`CALL_FIRST_WORD_SUMMARY ${JSON.stringify(summary)}`);
    expect(errors).toEqual([]);
  });
});
