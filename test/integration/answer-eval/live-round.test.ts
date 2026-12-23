import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EnvHttpProxyAgent, fetch as proxiedFetch } from "undici";
import { describe, expect, it } from "vitest";
import { appendHistory } from "../../../scripts/answer-eval/history.mjs";
import { createEvalBudget } from "../../../scripts/evals/eval-budget.mjs";
import {
  API_KEY,
  EVAL_MODEL,
  EVAL_UPSTREAM,
  evalModelCost,
} from "../../../scripts/evals/eval-model.ts";
import {
  createMagpieLiveConfiguration,
  LIVE_CATALOG_VERSION,
} from "../fixtures/openrouter-live-configuration.ts";
import { useSqliteContractExecution } from "../sqlite-contract-execution.fixture.ts";
import { type RelayJudgeUsage, relayReasoningJudge } from "../tool-use/judge.ts";
import { startModelRelay } from "../tool-use/relay.ts";
import { type AnswerCase, loadCalibration, loadDataset } from "./cases.ts";
import { gradeTrial, type TrialGrade } from "./grade.ts";
import { calibrateReasoningJudge } from "./judge.ts";
import { liveConfiguration, runTrial, type TrialResult, type TrialUsage } from "./live-harness.ts";

interface LiveEnvironment {
  readonly HIMAWARI_ANSWER_EVAL_LIVE?: string;
  readonly HIMAWARI_ANSWER_EVAL_CASES?: string;
  readonly HIMAWARI_ANSWER_EVAL_TRIALS?: string;
  readonly HIMAWARI_ANSWER_EVAL_TOKEN_LIMIT?: string;
  readonly HIMAWARI_ANSWER_EVAL_CALIBRATED?: string;
  readonly HIMAWARI_ANSWER_EVAL_RECORD?: string;
  readonly HIMAWARI_ANSWER_EVAL_OUTPUT?: string;
  readonly HIMAWARI_ANSWER_EVAL_COST_LIMIT_MICROS?: string;
  readonly EVAL_JUDGE_MODEL?: string;
}

const environment = process.env as unknown as LiveEnvironment;
const LIVE = environment.HIMAWARI_ANSWER_EVAL_LIVE === "1";
const DEFAULT_TOKEN_LIMIT = 2_500_000;
const PARALLEL_CASES = 3;
const ROUND_TIMEOUT_MS = 3 * 60 * 60 * 1000;
const DEFAULT_MAX_OUTPUT_TOKENS = 32_000;

interface CaseOutcome {
  readonly item: AnswerCase;
  readonly trials: {
    readonly result: TrialResult | null;
    readonly grade: TrialGrade | null;
    readonly durationMs: number | null;
  }[];
}

async function inBatches<T, R>(
  items: readonly T[],
  size: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let index = 0; index < items.length; index += size)
    results.push(...(await Promise.all(items.slice(index, index + size).map(run))));
  return results;
}

describe.skipIf(!LIVE)("Answer eval live round", () => {
  useSqliteContractExecution("worker");
  it(
    "runs every case against the real model and records the round",
    async () => {
      const dataset = loadDataset();
      const calibration = loadCalibration();
      const selected = environment.HIMAWARI_ANSWER_EVAL_CASES?.split(",").map((id) => id.trim());
      const cases = selected
        ? dataset.cases.filter(({ id }) => selected.includes(id))
        : dataset.cases;
      const trials = Number(environment.HIMAWARI_ANSWER_EVAL_TRIALS ?? 3);
      const tokenLimit = Number(
        environment.HIMAWARI_ANSWER_EVAL_TOKEN_LIMIT ?? DEFAULT_TOKEN_LIMIT,
      );
      const fullRound = !selected && trials === 3;
      const startedAt = new Date().toISOString();
      const output =
        environment.HIMAWARI_ANSWER_EVAL_OUTPUT ??
        path.resolve(".ci-output/answer-eval", startedAt.replace(/[:.]/gu, "-"));
      await mkdir(output, { recursive: true });
      const subjectUsage: TrialUsage = { inputTokens: 0, outputTokens: 0, costMicros: 0 };
      const judgeUsage: RelayJudgeUsage = { inputTokens: 0, outputTokens: 0 };
      const spent = () =>
        subjectUsage.inputTokens +
        subjectUsage.outputTokens +
        judgeUsage.inputTokens +
        judgeUsage.outputTokens;
      const costLimitMicros = Number(environment.HIMAWARI_ANSWER_EVAL_COST_LIMIT_MICROS);
      expect(costLimitMicros).toBeGreaterThan(0);
      const judgeModel = environment.EVAL_JUDGE_MODEL?.trim() ?? "";
      expect(judgeModel, "裁判要和被测的模型不同").not.toBe("");
      expect(judgeModel, "裁判要和被测的模型不同").not.toBe(EVAL_MODEL.model);
      const budget = createEvalBudget({
        capUsd: costLimitMicros / 1_000_000,
        price: EVAL_MODEL.cost,
      });
      const dispatcher =
        process.env["HTTPS_PROXY"] || process.env["https_proxy"]
          ? new EnvHttpProxyAgent()
          : undefined;
      const relayWith = (price: typeof EVAL_MODEL.cost) =>
        startModelRelay({
          upstream: EVAL_UPSTREAM,
          apiKey: API_KEY,
          budget,
          price,
          defaultMaxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
          fetch: (url, init) =>
            proxiedFetch(
              url,
              Object.assign({ ...init }, dispatcher ? { dispatcher } : {}) as never,
            ) as never,
        });
      const subjectRelay = await relayWith(EVAL_MODEL.cost);
      const judgeRelay = await relayWith(
        evalModelCost(process.env, "EVAL_JUDGE_COST", EVAL_MODEL.cost),
      );
      const overLimit = () =>
        spent() >= tokenLimit ||
        subjectRelay.refusedOverBudget !== undefined ||
        judgeRelay.refusedOverBudget !== undefined;

      const reasoning = relayReasoningJudge({
        baseUrl: judgeRelay.baseUrl,
        model: judgeModel,
        fetch: (url, init) => fetch(url, init),
        usage: judgeUsage,
        temperature: EVAL_MODEL.messagesEndpoint ? null : 0,
      });
      const reasoningCalibration = await calibrateReasoningJudge(
        reasoning,
        dataset.judgeRules,
        calibration.samples,
      );
      await writeFile(
        path.join(output, "calibration.json"),
        `${JSON.stringify({ reasoning: reasoningCalibration }, null, 2)}\n`,
      );

      const scratch = await mkdtemp(path.join(tmpdir(), "himawari-answer-eval-live-"));
      let stoppedByLimit = false;
      try {
        const outcomes: CaseOutcome[] = await inBatches(cases, PARALLEL_CASES, async (item) => {
          const results: CaseOutcome["trials"] = [];
          for (let trial = 1; trial <= trials; trial += 1) {
            if (overLimit()) {
              stoppedByLimit = true;
              results.push({ result: null, grade: null, durationMs: null });
              continue;
            }
            const trialStartedAt = performance.now();
            const result = await runTrial({
              dataset,
              item,
              root: scratch,
              trial,
              secret: async () => "relay",
              usage: subjectUsage,
              overLimit,
              configuration: (stateRoot) =>
                liveConfiguration(
                  createMagpieLiveConfiguration(stateRoot, subjectRelay.baseUrl, EVAL_MODEL),
                ),
            });
            const durationMs = Math.round(performance.now() - trialStartedAt);
            if (result.outcome === "stopped_by_limit") stoppedByLimit = true;
            const grade = await gradeTrial({
              dataset,
              item,
              transcript: result.transcript,
              context: result.context,
              workspaceRoot: result.workspaceRoot,
              judges: { decision: null, reasoning },
            }).catch((error: unknown) => {
              if (judgeRelay.refusedOverBudget === undefined) throw error;
              stoppedByLimit = true;
              return null;
            });
            await writeFile(
              path.join(output, `${item.id}-trial-${trial}.json`),
              `${JSON.stringify({ case: item.id, trial, durationMs, result, grade }, null, 2)}\n`,
            );
            results.push({ result, grade, durationMs });
          }
          return { item, trials: results };
        });

        const record = {
          schemaVersion: 1,
          runAt: startedAt,
          commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
          datasetVersion: dataset.datasetVersion,
          calibrationVersion: calibration.calibrationVersion,
          graderCalibrated:
            environment.HIMAWARI_ANSWER_EVAL_CALIBRATED === "1" && reasoningCalibration.qualified,
          trials,
          models: {
            subject: { id: EVAL_MODEL.model, version: LIVE_CATALOG_VERSION },
            decisionJudge: null,
            reasoningJudge: reasoning.identity,
          },
          judgeMode: "reasoning_only",
          tokens: {
            subject: subjectUsage.inputTokens + subjectUsage.outputTokens,
            judge: judgeUsage.inputTokens + judgeUsage.outputTokens,
          },
          tokenLimit,
          costLimitMicros,
          costMicros: Math.round(budget.spentUsd * 1_000_000),
          subjectCostMicros: subjectUsage.costMicros,
          stoppedByLimit: stoppedByLimit || overLimit(),
          cases: outcomes.map(({ item, trials: runs }) => {
            return {
              id: item.id,
              scenario: item.scenario,
              ...(item.shouldPropose === undefined ? {} : { shouldPropose: item.shouldPropose }),
              trials: runs.map(({ grade }) => grade?.passed === true),
              jev_probability: null,
              judge_tier: item.judgeRules.length > 0 ? "reasoning_only" : "code_only",
              durationsMs: runs.map(({ durationMs }) => durationMs),
            };
          }),
        };
        await writeFile(path.join(output, "round.json"), `${JSON.stringify(record, null, 2)}\n`);
        if (fullRound && environment.HIMAWARI_ANSWER_EVAL_RECORD === "1")
          await appendHistory(path.resolve("evals/answer-graders/history.jsonl"), record);
        expect(record.cases).toHaveLength(cases.length);
      } finally {
        await rm(scratch, { recursive: true, force: true });
        await subjectRelay.close();
        await judgeRelay.close();
      }
    },
    ROUND_TIMEOUT_MS,
  );
});
