import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  admissionCostForConfiguredPiModel,
  ConfiguredPiModelBindingPort,
  type ConfiguredPiModelDescriptor,
} from "@himawari-agent/runtime-pi";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { afterAll, describe, expect, it } from "vitest";
import { CALL_WORDS } from "../../apps/agent-service/src/production-voice.ts";
import { SYSTEM_TEXT } from "../../test/fixtures/production-run-harness.ts";
import {
  mistakesIn,
  type ReplayCase,
  type ReplayedCall,
  replayCall,
} from "../../test/fixtures/replayed-call.ts";
import { closeVoiceCallServers } from "../../test/fixtures/voice-call-server.ts";
import { type RelayRefusal, startModelRelay } from "../../test/integration/tool-use/relay.ts";
import { CALL_TOOLS } from "./call-tools.ts";
import { createEvalBudget } from "./eval-budget.mjs";
import { API_KEY, evalModel } from "./eval-model.ts";
import { failWhenRefused, judgeUnderTest } from "./judge-under-test.ts";
import { MAIN_THREAD_SYSTEM } from "./main-thread-system.ts";
import { planApi, planUpstream } from "./plan-stream.ts";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";

const API = planApi(process.env);
const UPSTREAM = planUpstream(API, process.env);
const EFFORT = process.env["EVAL_THINKING_LEVEL"]?.trim();
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "3"));
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/call-replay";
const ONLY = (process.env["EVAL_ONLY"] ?? "").split(",").filter(Boolean);
const HANGS_UP_AT_LEAST = 0.95;
const FIRST_WORDS_MS = process.env["EVAL_MODEL"]?.endsWith("-fast")
  ? { median: 2_500, p90: 3_500 }
  : { median: 4_000, p90: 6_000 };
const CALL_TIMEOUT_MS = 40 * 60_000;
const DEEPSEEK_THINKING_LEVELS = ["low", "high", "max"];
const ANSWER_MAX_TOKENS = 8_192;

const { calls: all, fixedLines } = JSON.parse(
  readFileSync("test/fixtures/call-replay-eval/dataset.json", "utf8"),
) as { readonly calls: readonly ReplayCase[]; readonly fixedLines: readonly string[] };
const calls = all.filter(({ id }) => ONLY.length === 0 || ONLY.includes(id));

interface Outcome extends ReplayedCall, ReturnType<typeof mistakesIn> {
  readonly id: string;
  readonly run: number;
  readonly hungUp: boolean;
}

function at(values: readonly number[], share: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * share) - 1)] ?? 0;
}

function examinedModel(baseUrl: string) {
  const { model, cost, contextWindow, maxTokens, ...abilities } = evalModel(process.env);
  const offered =
    abilities.thinkingLevels.length > 0 ? abilities.thinkingLevels : DEEPSEEK_THINKING_LEVELS;
  const thinkingLevels = EFFORT ? [EFFORT] : offered;
  const descriptor: ConfiguredPiModelDescriptor = {
    ref: `magpie:${model}`,
    routingClass: "primary",
    priority: 1,
    provider: "magpie",
    model,
    version: "eval",
    name: model,
    api: "openai-completions",
    ...(API === "anthropic-messages" ? { nativeApi: API } : {}),
    baseUrl,
    reasoning: true,
    thinkingLevels: [...thinkingLevels],
    input: ["text"],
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

afterAll(closeVoiceCallServers);

describe.skipIf(!(CAP_USD > 0))("整通电话照先后重放", () => {
  it(
    "同一件事只答一遍，不多办一件，不念固定的垫场话，说走就挂",
    async () => {
      if (process.env["HTTPS_PROXY"]) setGlobalDispatcher(new EnvHttpProxyAgent());
      const { cost, model: name } = evalModel(process.env);
      const budget = createEvalBudget({ capUsd: CAP_USD, price: cost });
      const refusals: (RelayRefusal & { readonly at: string })[] = [];
      const relay = await startModelRelay({
        upstream: UPSTREAM,
        apiKey: API_KEY,
        budget,
        fetch: (url, init) => fetch(url, init),
        refused: (refusal) => void refusals.push({ at: new Date().toISOString(), ...refusal }),
      });
      const model = examinedModel(relay.baseUrl);
      const whileWorking = judgeUnderTest(["saidWhileWorking", "sentAway"], () => budget);
      const outcomes: Outcome[] = [];
      const errors: string[] = [];
      try {
        for (let run = 1; run <= RUNS; run += 1)
          for (const item of calls) {
            if (relay.refusedOverBudget) break;
            try {
              const replayed = await replayCall(item, {
                model,
                judge: whileWorking.judge,
                callJudge: whileWorking.judge,
                tools: CALL_TOOLS,
                storedTexts: Object.fromEntries(
                  Object.keys(SYSTEM_TEXT).map((ref) => [ref, MAIN_THREAD_SYSTEM]),
                ),
              });
              if (relay.refusedOverBudget) throw relay.refusedOverBudget;
              whileWorking.failWhenOverBudget();
              const unanswered = replayed.lines
                .filter(({ said }) =>
                  said.some((text) => [CALL_WORDS.failed, CALL_WORDS.notKept].includes(text)),
                )
                .map(({ say }) => `没答上来：${say}`);
              errors.push(
                ...[...replayed.failures, ...unanswered].map(
                  (failure) => `${item.id}/${run} ${failure}`,
                ),
              );
              const outcome = {
                id: item.id,
                run,
                ...replayed,
                ...mistakesIn(item, replayed, fixedLines),
                hungUp: replayed.lines.at(-1)?.hungUp === true,
              };
              outcomes.push(outcome);
              console.log(`CALL_REPLAY ${JSON.stringify(outcome)}`);
            } catch (error) {
              errors.push(`${item.id}/${run} ${(error as Error).message}`);
            } finally {
              await closeVoiceCallServers();
            }
          }
      } finally {
        await relay.close();
      }

      const lines = outcomes.flatMap((outcome) => outcome.lines);
      const firstWords = lines
        .filter(({ wants }) => wants === "speaks")
        .flatMap(({ firstSaidMs }) => firstSaidMs ?? []);
      const silent = lines.filter(({ wants }) => wants === "silent");
      const named = (pick: (outcome: Outcome) => readonly string[]) =>
        outcomes.flatMap((outcome) =>
          pick(outcome).map((mistake) => `${outcome.id}/${outcome.run} ${mistake}`),
        );
      const summary = {
        notToldOnce: named(({ notToldOnce }) => notToldOnce),
        notNeeded: named(({ notNeeded }) => notNeeded),
        staleAnswers: named(({ staleAnswers }) => staleAnswers),
        fixedLines: named((outcome) => outcome.fixedLines),
        hungUp: outcomes.filter(({ hungUp }) => hungUp).length / Math.max(1, outcomes.length),
        spokeWhenItShouldNot: silent.filter(({ said }) => said.length > 0).length,
        silentLines: silent.length,
        urgedInVain: named(({ lines: said }) =>
          said
            .filter((line) => line.whileWorking && line.wants === "speaks" && !line.said.length)
            .map(({ say }) => say),
        ),
        triedAgain: lines.filter(({ said }) => said.includes(CALL_WORDS.tryingAgain)).length,
        firstWordsMs: { median: at(firstWords, 0.5), p90: at(firstWords, 0.9) },
        errors,
        refusals,
        whileWorking: whileWorking.described(),
        spentUsd: budget.spentUsd,
      };
      const clean = (outcome: Outcome) =>
        outcome.hungUp &&
        [outcome.notToldOnce, outcome.notNeeded, outcome.fixedLines, outcome.staleAnswers].every(
          (mistakes) => mistakes.length === 0,
        );
      mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
      writeFileSync(
        path.join(OUTPUT_DIRECTORY, "call-replay.json"),
        `${JSON.stringify({ model: name, runs: RUNS, summary, outcomes }, null, 1)}\n`,
      );
      if (process.env["EVAL_RESULT"])
        writeFileSync(
          process.env["EVAL_RESULT"],
          `${JSON.stringify({
            schema: RESULT_SCHEMA,
            metric: {
              name: "pass_rate",
              value: outcomes.filter(clean).length / (calls.length * RUNS),
              higherIsBetter: true,
            },
            questions: calls.map((item) => ({
              id: item.id,
              sha256: questionSha256(item),
              ok:
                outcomes.filter((outcome) => outcome.id === item.id && clean(outcome)).length ===
                RUNS,
            })),
          })}\n`,
        );
      console.log(`CALL_REPLAY 合计 ${JSON.stringify(summary)}`);

      failWhenRefused(whileWorking.refused());
      expect.soft(errors, "出错").toEqual([]);
      expect.soft(summary.notToldOnce, "同一件事只答一遍").toEqual([]);
      expect.soft(summary.notNeeded, "多余的任务").toEqual([]);
      expect.soft(summary.urgedInVain, "查得久时说了一句没人应").toEqual([]);
      expect.soft(summary.staleAnswers, "查到以后还说还在查").toEqual([]);
      expect.soft(summary.fixedLines, "固定的垫场话").toEqual([]);
      expect.soft(summary.spokeWhenItShouldNot, "该安静却开口").toBe(0);
      expect.soft(summary.hungUp, "说走就挂").toBeGreaterThanOrEqual(HANGS_UP_AT_LEAST);
      expect
        .soft(summary.firstWordsMs.median, "说完到开口的中位数")
        .toBeLessThanOrEqual(FIRST_WORDS_MS.median);
      expect
        .soft(summary.firstWordsMs.p90, "说完到开口的九成")
        .toBeLessThanOrEqual(FIRST_WORDS_MS.p90);
    },
    CALL_TIMEOUT_MS,
  );
});
