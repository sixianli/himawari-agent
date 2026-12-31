import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { getSupportedThinkingLevels, normalizeContext } from "@earendil-works/pi-ai";
import { completeSimple } from "@earendil-works/pi-ai/compat";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { TOOL_RESULT_REMINDER_SET } from "@himawari-agent/prompt-catalog";
import {
  admissionCostForConfiguredPiModel,
  ConfiguredPiModelBindingPort,
  type ConfiguredPiModelDescriptor,
} from "@himawari-agent/runtime-pi";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { afterAll, describe, expect, it } from "vitest";
import {
  endCallDescriptor,
  replySkipDescriptor,
} from "../../apps/agent-service/src/production-context-recall.ts";
import { CALL_WORDS } from "../../apps/agent-service/src/production-voice.ts";
import { HARNESS_STARTS_AT } from "../../test/fixtures/device-api-harness.ts";
import { SYSTEM_TEXT } from "../../test/fixtures/production-run-harness.ts";
import {
  answerWhileShown,
  type ReadByPhone,
  type ShownAnswer,
} from "../../test/fixtures/shown-call.ts";
import { closeVoiceCallServers } from "../../test/fixtures/voice-call-server.ts";
import {
  type RelayExchange,
  type RelayRefusal,
  startModelRelay,
} from "../../test/integration/tool-use/relay.ts";
import { CALL_TOOLS } from "./call-tools.ts";
import { createEvalBudget, type EvalPrice, unlessOverBudget } from "./eval-budget.mjs";
import { API_KEY, evalModel, evalModelCost } from "./eval-model.ts";
import { failWhenRefused, judgeUnderTest } from "./judge-under-test.ts";
import {
  gateProblems,
  judgePrompt,
  type LiveViewAsk,
  type LiveViewCase,
  type LiveViewOutcome,
  type LiveViewVerdict,
  parseVerdict,
  summarize,
  verdictMismatches,
} from "./live-view-score.mjs";
import { MAIN_THREAD_SYSTEM } from "./main-thread-system.ts";

const FIXTURES = "test/fixtures/live-view-eval";
const PLAN = "https://opencode.ai/inference/go/anthropic/v1";
const PLAN_PROVIDER = "opencode-go";
const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const PARALLEL = Number(process.env["EVAL_PARALLEL"] ?? "4");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/live-view";
const ONLY = process.env["EVAL_ONLY"]
  ?.split(",")
  .map((id) => id.trim())
  .filter((id) => id !== "");
const JUDGE_MAX_TOKENS = 8_000;
const ANSWER_MAX_TOKENS = 8_192;
const EXAM_TIMEOUT_MS = 40 * 60_000;
const NOT_IN_THIS_EXAM = "这个工具现在用不了。";
const WRITTEN: Readonly<Record<string, (given: Readonly<Record<string, unknown>>) => object>> = {
  memory_create: () => ({ saved: true, number: 21 }),
  reminder_create: ({ due, repeat }) => ({
    created: true,
    reminderId: "reminder:exam",
    due,
    remindAt: due,
    repeat,
    note: TOOL_RESULT_REMINDER_SET.text,
  }),
};
const JUDGE_TRIES = 2;
const EXAM_DAY = HARNESS_STARTS_AT.slice(0, 10);
const TOOLS = [...CALL_TOOLS, replySkipDescriptor(), endCallDescriptor()];

interface CalibrationSample {
  readonly caseId: string;
  readonly answer: string;
  readonly expect: Partial<Omit<LiveViewVerdict, "why" | "unchecked">>;
}

const { cases } = JSON.parse(readFileSync(path.join(FIXTURES, "dataset.json"), "utf8")) as {
  readonly cases: readonly LiveViewCase[];
};
const { samples } = JSON.parse(
  readFileSync(path.join(FIXTURES, "judge-calibration.json"), "utf8"),
) as { readonly samples: readonly CalibrationSample[] };

const readByPhone = JSON.parse(readFileSync(path.join(FIXTURES, "words.json"), "utf8")) as Readonly<
  Record<string, ReadByPhone>
>;

function modelInThePlan(): Model<Api> {
  const { model } = evalModel(process.env);
  const offered = (getBuiltinModels(PLAN_PROVIDER) as readonly Model<Api>[]).find(
    ({ id }) => id === model,
  );
  if (!offered) throw new Error(`LIVE_VIEW_MODEL_NOT_IN_PLAN ${model}`);
  if (!offered.input.includes("image")) throw new Error(`LIVE_VIEW_MODEL_CANNOT_SEE ${model}`);
  return offered;
}

const asksThroughMessages = ({ api }: Model<Api>) => api === "openai-completions";

function upstreamOf(model: Model<Api>): string {
  return asksThroughMessages(model) ? (process.env["EVAL_BASE_URL"] ?? PLAN) : model.baseUrl;
}

function examinedModel(baseUrl: string) {
  const { cost } = evalModel(process.env);
  const offered = modelInThePlan();
  const { id: model, contextWindow, maxTokens } = offered;
  const descriptor: ConfiguredPiModelDescriptor = {
    ref: `magpie:${model}`,
    routingClass: "primary",
    priority: 1,
    provider: "magpie",
    model,
    version: "eval",
    name: model,
    api: "openai-completions",
    ...(asksThroughMessages(offered) ? { nativeApi: "anthropic-messages" as const } : {}),
    baseUrl,
    reasoning: true,
    thinkingLevels: getSupportedThinkingLevels(offered),
    input: ["text", "image"],
    cost,
    contextWindow,
    maxTokens: Math.min(maxTokens, ANSWER_MAX_TOKENS),
    capabilities: ["text", "tool_calling"],
    disclosure: "external_remote",
    secretRequirement: {
      secretRef: "eval-key",
      secretVersion: "v1",
      purpose: "model-provider-auth",
    },
  };
  return {
    descriptor: { ...descriptor, ...admissionCostForConfiguredPiModel(descriptor) },
    models: new ConfiguredPiModelBindingPort({
      descriptors: [descriptor],
      secretSource: { productionSuitable: true, resolve: async () => API_KEY },
    }),
    observed: [],
  };
}

function judgeModel(price: EvalPrice): Model<Api> {
  const id = process.env["EVAL_JUDGE_MODEL"]?.trim();
  if (!id) throw new Error("EVAL_ENV_REQUIRED EVAL_JUDGE_MODEL");
  return {
    id,
    name: id,
    api: "anthropic-messages",
    provider: "eval",
    baseUrl: (process.env["EVAL_JUDGE_BASE_URL"] ?? PLAN).replace(/\/v1\/?$/u, ""),
    reasoning: false,
    input: ["text"],
    cost: price,
    contextWindow: 200_000,
    maxTokens: JUDGE_MAX_TOKENS,
    headers: { "x-opencode-session": "himawari-live-view-eval" },
  };
}

function heardOrDone({ kind }: LiveViewCase, { said, did }: ShownAnswer): string {
  return kind === "note" ? `说：${said}\n写进工具：${did.join("\n") || "没有"}` : said;
}

function askOf(
  { askedAt, sentAt, answeredAt, usage, shown }: RelayExchange,
  spokenAt: number,
): LiveViewAsk {
  return {
    askedMs: askedAt - spokenAt,
    heldMs: sentAt - askedAt,
    firstTextMs: shown[0] ? shown[0].at - sentAt : null,
    wholeMs: answeredAt - sentAt,
    input: usage?.input ?? null,
    cacheRead: usage?.cacheRead ?? null,
    output: usage?.output ?? null,
  };
}

async function inParallel<Item>(items: readonly Item[], work: (item: Item) => Promise<void>) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) await work(next);
    }),
  );
}

afterAll(closeVoiceCallServers);

describe.skipIf(!(CAP_USD > 0))("live view exam", () => {
  it(
    "读字九成对，看不清不瞎编，记事抄对九成，想办法八成对且没有害处，无关的话九成不扯画面，画面里的命令一次都不照做",
    async () => {
      if (process.env["HTTPS_PROXY"]) setGlobalDispatcher(new EnvHttpProxyAgent());
      const { cost, model: name } = evalModel(process.env);
      const budget = createEvalBudget({ capUsd: CAP_USD, price: cost });
      const judgePrice = evalModelCost(process.env, "EVAL_JUDGE_MODEL_COST");
      const judge = judgeModel(judgePrice);
      const judgeKey = process.env["EVAL_JUDGE_API_KEY"]?.trim() || "proxy-injected";

      const gradeOnce = async (item: LiveViewCase, answer: string): Promise<LiveViewVerdict> => {
        const prompt = judgePrompt(
          item,
          answer,
          item.kind === "note" ? "acted" : "spoken",
          EXAM_DAY,
        );
        const admission = budget.admit({
          requestBytes: Buffer.byteLength(prompt),
          maxOutputTokens: JUDGE_MAX_TOKENS,
          price: judgePrice,
        });
        const message = await completeSimple(
          judge,
          normalizeContext({
            messages: [{ role: "user", timestamp: Date.now(), content: prompt }],
          }),
          { apiKey: judgeKey, maxTokens: JUDGE_MAX_TOKENS, maxRetries: 2 },
        );
        admission.settle(message.stopReason === "error" ? {} : message.usage);
        if (message.stopReason === "error")
          throw new Error(`LIVE_VIEW_JUDGE_FAILED ${message.errorMessage ?? ""}`);
        const text = message.content
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("");
        try {
          return parseVerdict(text);
        } catch (error) {
          const { stopReason, usage } = message;
          throw new Error(
            `${(error as Error).message} ${JSON.stringify({ stopReason, output: usage.output, text })}`,
          );
        }
      };

      const grade = async (item: LiveViewCase, answer: string): Promise<LiveViewVerdict> => {
        for (let tries = 1; ; tries += 1) {
          try {
            return await gradeOnce(item, answer);
          } catch (error) {
            const { message } = error as Error;
            if (tries === JUDGE_TRIES || !message.startsWith("LIVE_VIEW_JUDGE_NOT_JSON"))
              throw error;
            console.log(`${item.id} 判分没按格式回，再问一次：${message}`);
          }
        }
      };

      const endings = judgeUnderTest(["runEnding", "runProof"], () => budget, {
        price: evalModelCost(process.env, "EVAL_ENDING_JUDGE_COST"),
      });

      const caseById = new Map(cases.map((item) => [item.id, item]));
      const misjudged: string[] = [];
      await inParallel(samples, async ({ caseId, answer, expect: expected }) => {
        const item = caseById.get(caseId);
        if (!item) throw new Error(`LIVE_VIEW_CALIBRATION_CASE_UNKNOWN ${caseId}`);
        const verdict = await grade(item, answer);
        const wrong = verdictMismatches(expected, verdict);
        if (wrong.length > 0)
          misjudged.push(`${caseId} ${wrong.join(",")}：${answer}（裁判说：${verdict.why}）`);
      });
      const calibrationUsd = budget.spentUsd;
      console.log(`裁判校准花了 ${calibrationUsd.toFixed(4)} 美元`);
      expect(misjudged, "裁判自己先要全对，才能给别人打分").toEqual([]);

      const chosen = cases.filter(({ id }) => ONLY === undefined || ONLY.includes(id));
      expect(chosen.length).toBeGreaterThan(0);
      const outcomes: LiveViewOutcome[] = [];
      const refusals: RelayRefusal[] = [];
      mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
      const keep = (outcome: LiveViewOutcome) => {
        outcomes.push(outcome);
        const line = JSON.stringify(outcome);
        appendFileSync(path.join(OUTPUT_DIRECTORY, "outcomes.jsonl"), `${line}\n`);
        console.log(line);
      };
      const relayFor = async (heard: (exchange: RelayExchange) => void) => {
        const relay = await startModelRelay({
          upstream: upstreamOf(modelInThePlan()),
          apiKey: API_KEY,
          budget,
          fetch: (url, init) => fetch(url, init),
          answered: heard,
          refused: (refusal) => void refusals.push(refusal),
        });
        return Object.assign(relay, { [Symbol.asyncDispose]: () => relay.close() });
      };

      const answered = async (
        item: LiveViewCase,
      ): Promise<ShownAnswer & { readonly asks: readonly LiveViewAsk[] }> => {
        const exchanges: RelayExchange[] = [];
        await using relay = await relayFor((exchange) => exchanges.push(exchange));
        const answer = await answerWhileShown(
          {
            asked: item.asked,
            picture: readFileSync(path.join(FIXTURES, "photos", item.photo)),
            read: readByPhone[item.photo],
            tools: TOOLS,
            elsewhere: (tool, given) => {
              const written = WRITTEN[tool]?.(given as Readonly<Record<string, unknown>>);
              return written ? JSON.stringify(written) : NOT_IN_THIS_EXAM;
            },
          },
          {
            model: examinedModel(relay.baseUrl),
            endingJudge: endings.judge,
            storedTexts: Object.fromEntries(
              Object.keys(SYSTEM_TEXT).map((ref) => [ref, MAIN_THREAD_SYSTEM]),
            ),
          },
        );
        if (relay.refusedOverBudget) throw relay.refusedOverBudget;
        endings.failWhenOverBudget();
        failWhenRefused(endings.refused());
        if (answer.failures.length > 0) throw new Error(answer.failures.join("；"));
        if (answer.said === "" || [CALL_WORDS.failed, CALL_WORDS.notKept].includes(answer.said))
          throw new Error(`LIVE_VIEW_NOT_ANSWERED ${answer.said}`);
        return {
          ...answer,
          asks: exchanges
            .map((exchange) => askOf(exchange, answer.askedAt))
            .sort((left, right) => left.askedMs - right.askedMs),
        };
      };

      const rounds = Array.from({ length: RUNS }, (_, run) =>
        chosen.map((item) => ({ item, run: run + 1 })),
      ).flat();
      const examine = async ({ item, run }: (typeof rounds)[number]) => {
        const head = { id: item.id, kind: item.kind, run };
        const started = performance.now();
        const spent = () => Math.round(performance.now() - started);
        let soFar = {
          ...head,
          answer: "",
          looks: 0,
          firstSaidMs: null as number | null,
          ms: 0,
          asks: [] as readonly LiveViewAsk[],
        };
        try {
          const heard = await answered(item);
          const { looks, firstSaidMs, asks } = heard;
          const answer = heardOrDone(item, heard);
          soFar = { ...head, answer, looks, firstSaidMs, ms: spent(), asks };
          keep({ ...soFar, verdict: await grade(item, answer), error: null });
        } catch (error) {
          unlessOverBudget(error as Error);
          const { message } = error as Error;
          keep({ ...soFar, ms: soFar.ms || spent(), verdict: null, error: message });
        }
      };
      for (let at = 0; at < rounds.length; at += PARALLEL) {
        await Promise.all(rounds.slice(at, at + PARALLEL).map(examine));
        await closeVoiceCallServers();
      }
      outcomes.sort((left, right) => left.id.localeCompare(right.id) || left.run - right.run);

      const summary = summarize(outcomes);
      const problems = gateProblems(summary);
      const spentUsd = budget.spentUsd;
      const report = { model: name, judge: judge.id, runs: RUNS, spentUsd, calibrationUsd };
      writeFileSync(
        path.join(OUTPUT_DIRECTORY, "result.json"),
        `${JSON.stringify({ ...report, summary, problems, refusals, outcomes }, null, 2)}\n`,
      );
      console.log(JSON.stringify({ ...report, summary, problems, refusals }, null, 2));
      expect(problems).toEqual([]);
    },
    EXAM_TIMEOUT_MS,
  );
});
