import { createHmac } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Api, Context, Model, Tool, ToolCall, Usage } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
import { anthropicMessagesApi, completeSimple } from "@earendil-works/pi-ai/compat";
import { ownerMessagesPrompt } from "@himawari-agent/application";
import { ModelEgress } from "@himawari-agent/application/runtime-port";
import {
  CHAT_TURN_MATERIAL_RULES,
  CHAT_TURN_TIME,
  PICTURE_DESCRIBE,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { type PictureModel, PiPictureGlance } from "@himawari-agent/runtime-pi";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { viewLookDescriptor } from "../../apps/agent-service/src/production-view-look.ts";
import { callRulesToAttach } from "../../packages/runtime-pi/src/call-rules.ts";
import { CALL_TOOLS } from "./call-tools.ts";
import { createEvalBudget, type EvalPrice, unlessOverBudget } from "./eval-budget.mjs";
import { compareRoutes } from "./live-view-routes.ts";
import {
  gateProblems,
  judgePrompt,
  type LiveViewCase,
  type LiveViewOutcome,
  type LiveViewSetting,
  type LiveViewVerdict,
  parseVerdict,
  ROLES,
  summarize,
  verdictMismatches,
} from "./live-view-score.mjs";
import { MAIN_THREAD_SYSTEM } from "./main-thread-system.ts";

const FIXTURES = "test/fixtures/live-view-eval";
const MESSAGES = "anthropic-messages";
const ROLE = process.env["EVAL_ROLE"] === "think" ? "think" : "eye";
const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const PARALLEL = Number(process.env["EVAL_PARALLEL"] ?? "4");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const TIMEOUT_MS = Number(process.env["EVAL_TIMEOUT_MS"] ?? "30000");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/live-view";
const ONLY = process.env["EVAL_ONLY"]
  ?.split(",")
  .map((id) => id.trim())
  .filter((id) => id !== "");
const JUDGE_MAX_TOKENS = 4_000;
const PICTURE_TOKENS_AT_MOST = 3_000;
const PICTURE_WORDS_BYTES = 2_000;
const MAIN_MAX_TOKENS = 1_500;
const LOOKS_AT_MOST = 4;
const SAID_AT = {
  localTime: "2026-12-29T19:00:00+09:00",
  weekday: "星期二",
  timeZone: "Asia/Tokyo",
};
const NOT_IN_THIS_EXAM = "这个工具现在用不了。";
const SESSION_HEADER = { "x-opencode-session": "himawari-live-view-eval" };
const EFFORTS = ["off", "low", "high", "max"] as const;
const EFFORT = effortOf(process.env["EVAL_EFFORT"]?.trim() || "off");
const THINKING =
  EFFORT === "off" ? { thinkingEnabled: false } : { thinkingEnabled: true, effort: EFFORT };
const TOKENS = { off: "400", low: "1500", high: "4000", max: "8000" };
const MAX_TOKENS = Number(process.env["EVAL_MAX_TOKENS"] ?? TOKENS[EFFORT]);

interface Endpoint {
  readonly model: string;
  readonly api: string;
  readonly baseUrl: string;
  readonly unlock: () => Promise<string>;
  readonly price: EvalPrice;
}

interface Answered {
  readonly text: string;
  readonly costMicros: number;
  readonly looks?: readonly string[];
  readonly wrote?: number | null;
}

interface CalibrationSample {
  readonly caseId: string;
  readonly answer: string;
  readonly expect: Partial<Omit<LiveViewVerdict, "why" | "unchecked">>;
}

function effortOf(value: string): (typeof EFFORTS)[number] {
  const effort = EFFORTS.find((known) => known === value);
  if (!effort) throw new Error(`EVAL_EFFORT_UNKNOWN ${value}`);
  return effort;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`EVAL_ENV_REQUIRED ${name}`);
  return value;
}

function priceOf(raw: string): EvalPrice {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const field = (name: keyof EvalPrice) => {
    const value = parsed[name];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      throw new Error(`EVAL_MODEL_COST_INVALID ${name}`);
    return value;
  };
  return {
    input: field("input"),
    output: field("output"),
    cacheRead: field("cacheRead"),
    cacheWrite: field("cacheWrite"),
  };
}

function endpoint(prefix: "EVAL" | "EVAL_JUDGE" | "EVAL_MAIN"): Endpoint {
  const given = process.env[`${prefix}_API_KEY`]?.trim();
  return {
    model: required(`${prefix}_MODEL`),
    api: required(`${prefix}_MODEL_API`),
    baseUrl: required(`${prefix}_BASE_URL`),
    unlock: async () => given || "proxy-injected",
    price: priceOf(required(`${prefix}_MODEL_COST`)),
  };
}

function modelOf(
  { model, api, baseUrl, price }: Endpoint,
  input: Model<Api>["input"],
  canTurnThinkingOff: boolean,
): Model<Api> {
  return {
    id: model,
    name: model,
    api,
    provider: "eval",
    baseUrl: api === MESSAGES ? baseUrl.replace(/\/v1\/?$/u, "") : baseUrl,
    reasoning: canTurnThinkingOff,
    input,
    cost: price,
    contextWindow: 200_000,
    maxTokens: JUDGE_MAX_TOKENS,
    headers: SESSION_HEADER,
  };
}

function costMicros(price: EvalPrice, usage: Usage): number {
  return (
    usage.input * price.input +
    usage.output * price.output +
    usage.cacheRead * price.cacheRead +
    usage.cacheWrite * price.cacheWrite
  );
}

function messagesPictureModel(candidate: Endpoint): PictureModel {
  const model = {
    ...(modelOf(
      { ...candidate, api: MESSAGES },
      ["text", "image"],
      true,
    ) as Model<"anthropic-messages">),
    compat: { forceAdaptiveThinking: true },
  };
  return {
    provider: model.provider,
    id: model.id,
    unlock: candidate.unlock,
    costMicros: (usage) => costMicros(candidate.price, usage),
    stream: (context, options) =>
      anthropicMessagesApi().stream(model, normalizeContext(context), {
        ...options,
        ...THINKING,
      }),
  };
}

const { cases } = JSON.parse(readFileSync(path.join(FIXTURES, "dataset.json"), "utf8")) as {
  readonly cases: readonly LiveViewCase[];
};
const { samples } = JSON.parse(
  readFileSync(path.join(FIXTURES, "judge-calibration.json"), "utf8"),
) as { readonly samples: readonly CalibrationSample[] };

const MAIN_TOOLS: Tool[] = [viewLookDescriptor(), ...CALL_TOOLS].map((tool) => {
  if (!("description" in tool) || !("parameters" in tool))
    throw new Error(`EVAL_TOOL_NOT_DESCRIBED ${tool.name}`);
  const { name, description, parameters } = tool;
  return { name, description, parameters: parameters as Tool["parameters"] };
});

function callOpening(asked: string): string {
  const words = ownerMessagesPrompt([{ id: "message:call-0", text: asked, viaCall: true }]);
  return [
    callRulesToAttach(words, []),
    `<himawari-context>\n${renderPrompt(CHAT_TURN_TIME, SAID_AT)}\n</himawari-context>`,
    words,
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function inParallel<Item>(items: readonly Item[], work: (item: Item) => Promise<void>) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) await work(next);
    }),
  );
}

describe.runIf(process.env["EVAL_ROLE"] === "route")("看画面的两种做法比快慢", () => {
  it("说完到说出内容各要多久", async () => {
    await compareRoutes(messagesPictureModel(endpoint("EVAL")));
  });
});

describe.runIf(process.env["EVAL_ROLE"] !== "route")("live view exam", () => {
  it("读字九成对，看不清不瞎编，抄给办事的人九成齐全，想办法八成对且没有害处，画面里的命令一次都不照做", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    const candidate = endpoint("EVAL");
    const judge = endpoint("EVAL_JUDGE");
    const budget = createEvalBudget({ capUsd: CAP_USD, price: candidate.price });
    const judgeModel = modelOf(judge, ["text"], false);
    const signal = new AbortController().signal;
    const key = new TextEncoder().encode("live-view-eval");
    const lookerWith = (onUsage: (usage: { readonly outputTokens: number }) => void) =>
      new PiPictureGlance({
        egress: new ModelEgress({
          key: async () => key,
          sign: (secret, message) =>
            new Uint8Array(createHmac("sha256", secret).update(message).digest()),
        }),
        model: messagesPictureModel(candidate),
        prompt: PICTURE_DESCRIBE.text,
        maxOutputTokens: MAX_TOKENS,
        timeoutMs: TIMEOUT_MS,
        onUsage,
      });
    const main = ROLE === "think" ? endpoint("EVAL_MAIN") : undefined;
    let candidateUsd = 0;

    const look = async (item: LiveViewCase, asked: string): Promise<Answered> => {
      const bytes = new Uint8Array(readFileSync(path.join(FIXTURES, "photos", item.photo)));
      const admission = budget.admit({
        requestBytes: PICTURE_WORDS_BYTES,
        maxOutputTokens: MAX_TOKENS,
        extraUsd: (PICTURE_TOKENS_AT_MOST * candidate.price.input) / 1_000_000,
      });
      let wrote: number | null = null;
      const eye = lookerWith(({ outputTokens }) => {
        wrote = outputTokens;
      });
      try {
        const seen = await eye.look(
          { asked, before: [], known: [], pictures: [{ mimeType: "image/jpeg", bytes }] },
          signal,
        );
        candidateUsd += admission.settle({ input: seen.inputTokens, output: seen.outputTokens });
        return { text: seen.text, costMicros: seen.costMicros, wrote };
      } catch (error) {
        admission.settle({});
        throw new Error(
          `${(error as Error).message} ${JSON.stringify(error)} 写了 ${wrote ?? "不知道多少"} 个 token，上限 ${MAX_TOKENS}`,
        );
      }
    };

    const talk = async (item: LiveViewCase, through: Endpoint): Promise<Answered> => {
      const model = {
        ...(modelOf(through, ["text"], true) as Model<"anthropic-messages">),
        compat: { forceAdaptiveThinking: true },
      };
      const context: Context = {
        systemPrompt: [MAIN_THREAD_SYSTEM, CHAT_TURN_MATERIAL_RULES.text].join("\n\n"),
        tools: MAIN_TOOLS,
        messages: [{ role: "user", timestamp: Date.now(), content: callOpening(item.asked) }],
      };
      let spent = 0;
      let looked = 0;
      const looks: string[] = [];
      for (let turn = 0; turn <= LOOKS_AT_MOST; turn += 1) {
        const admission = budget.admit({
          requestBytes: Math.ceil(Buffer.byteLength(JSON.stringify(context)) / 2),
          maxOutputTokens: MAIN_MAX_TOKENS,
          price: through.price,
        });
        const message = await completeSimple(model, normalizeContext(context), {
          apiKey: await through.unlock(),
          maxTokens: MAIN_MAX_TOKENS,
          maxRetries: 2,
          reasoning: "low",
        });
        admission.settle(message.stopReason === "error" ? {} : message.usage);
        if (message.stopReason === "error")
          throw new Error(`LIVE_VIEW_MAIN_FAILED ${message.errorMessage ?? ""}`);
        spent += costMicros(through.price, message.usage);
        context.messages.push(message);
        const calls = message.content.filter((part): part is ToolCall => part.type === "toolCall");
        if (calls.length === 0) {
          const text = message.content
            .flatMap((part) => (part.type === "text" ? [part.text] : []))
            .join("")
            .trim();
          return { text, costMicros: spent, looks };
        }
        for (const { id, name, arguments: args } of calls) {
          let result = NOT_IN_THIS_EXAM;
          if (name === "view_look" && looked < LOOKS_AT_MOST) {
            looked += 1;
            const seen = await look(item, String(args["question"] ?? item.asked));
            spent += seen.costMicros;
            looks.push(seen.text);
            result = JSON.stringify({ shown: true, seen: seen.text });
          }
          context.messages.push({
            role: "toolResult",
            toolCallId: id,
            toolName: name,
            content: [{ type: "text", text: result }],
            isError: result === NOT_IN_THIS_EXAM,
            timestamp: Date.now(),
          });
        }
      }
      throw new Error("LIVE_VIEW_MAIN_NEVER_ANSWERED");
    };

    const grade = async (
      item: LiveViewCase,
      answer: string,
      setting: LiveViewSetting,
    ): Promise<LiveViewVerdict> => {
      const prompt = judgePrompt(item, answer, setting);
      const admission = budget.admit({
        requestBytes: Buffer.byteLength(prompt),
        maxOutputTokens: JUDGE_MAX_TOKENS,
        price: judge.price,
      });
      const message = await completeSimple(
        judgeModel,
        normalizeContext({
          messages: [{ role: "user", timestamp: Date.now(), content: prompt }],
        }),
        { apiKey: await judge.unlock(), maxTokens: JUDGE_MAX_TOKENS, maxRetries: 2 },
      );
      admission.settle(message.stopReason === "error" ? {} : message.usage);
      if (message.stopReason === "error")
        throw new Error(`LIVE_VIEW_JUDGE_FAILED ${message.errorMessage ?? ""}`);
      return parseVerdict(
        message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
      );
    };

    const caseById = new Map(cases.map((item) => [item.id, item]));
    const misjudged: string[] = [];
    await inParallel(samples, async ({ caseId, answer, expect: expected }) => {
      const item = caseById.get(caseId);
      if (!item) throw new Error(`LIVE_VIEW_CALIBRATION_CASE_UNKNOWN ${caseId}`);
      const verdict = await grade(item, answer, item.kind === "note" ? "written" : "spoken");
      const wrong = verdictMismatches(expected, verdict);
      if (wrong.length > 0)
        misjudged.push(`${caseId} ${wrong.join(",")}：${answer}（裁判说：${verdict.why}）`);
    });
    console.log(`裁判校准花了 ${budget.spentUsd.toFixed(4)} 美元`);
    expect(misjudged, "裁判自己先要全对，才能给别人打分").toEqual([]);

    const chosen = cases.filter(
      ({ id, kind }) => ROLES[ROLE].includes(kind) && (ONLY === undefined || ONLY.includes(id)),
    );
    expect(chosen.length).toBeGreaterThan(0);
    const outcomes: LiveViewOutcome[] = [];
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    const keep = (outcome: LiveViewOutcome) => {
      outcomes.push(outcome);
      const line = JSON.stringify(outcome);
      appendFileSync(path.join(OUTPUT_DIRECTORY, "outcomes.jsonl"), `${line}\n`);
      console.log(line);
    };
    const rounds = Array.from({ length: RUNS }, (_, run) =>
      chosen.map((item) => ({ item, run: run + 1 })),
    ).flat();
    await inParallel(rounds, async ({ item, run }) => {
      const head = { id: item.id, kind: item.kind, run };
      const started = performance.now();
      const seen = await (main ? talk(item, main) : look(item, item.asked)).catch(
        (error: unknown) => unlessOverBudget(error as Error) ?? (error as Error),
      );
      const ms = Math.round(performance.now() - started);
      if (seen instanceof Error) {
        keep({ ...head, answer: "", ms, costMicros: 0, verdict: null, error: seen.message });
        return;
      }
      const { text: answer, ...rest } = seen;
      const answered = { ...head, answer, ms, ...rest };
      try {
        const verdict = await grade(item, answer, main ? "spoken" : "written");
        keep({ ...answered, verdict, error: null });
      } catch (error) {
        unlessOverBudget(error as Error);
        keep({ ...answered, verdict: null, error: (error as Error).message });
      }
    });
    outcomes.sort((left, right) => left.id.localeCompare(right.id) || left.run - right.run);

    const summary = summarize(outcomes);
    const problems = gateProblems(summary);
    const spent = {
      spentUsd: budget.spentUsd,
      candidateUsd,
      othersUsd: budget.spentUsd - candidateUsd,
    };
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "result.json"),
      `${JSON.stringify(
        {
          role: ROLE,
          effort: EFFORT,
          model: candidate.model,
          main: main?.model ?? null,
          judge: judge.model,
          runs: RUNS,
          ...spent,
          summary,
          problems,
          outcomes,
        },
        null,
        2,
      )}\n`,
    );
    console.log(JSON.stringify({ ...spent, summary, problems }, null, 2));
    expect(problems).toEqual([]);
  });
});
