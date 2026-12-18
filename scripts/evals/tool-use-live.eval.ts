import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EnvHttpProxyAgent, fetch as proxiedFetch } from "undici";
import { describe, expect, it } from "vitest";
import { calibrateReasoningJudge } from "../../test/integration/answer-eval/judge.ts";
import {
  OPENCODE_GO_COST,
  OPENCODE_GO_MODEL,
} from "../../test/integration/fixtures/openrouter-live-configuration.ts";
import { relayReasoningJudge } from "../../test/integration/tool-use/judge.ts";
import {
  loadJudgeCalibration,
  loadToolUseQuestions,
  questionsFile,
  type ToolUseQuestion,
} from "../../test/integration/tool-use/questions.ts";
import { startModelRelay } from "../../test/integration/tool-use/relay.ts";
import { runToolUseTrial } from "../../test/integration/tool-use/trial.ts";
import { createEvalBudget } from "./eval-budget.mjs";
import { RESULT_SCHEMA } from "./suites.mjs";
import { toolUseResultQuestion } from "./tool-use-result.mjs";

const UPSTREAM = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1";
const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const SPLIT = process.env["EVAL_SPLIT"] ?? "dev";
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const DEFAULT_MAX_OUTPUT_TOKENS = 32_000;
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? `.ci-output/tool-use-${SPLIT}`;

function spentUsd(usage: { inputTokens: number; outputTokens: number }): number {
  return (
    (usage.inputTokens * OPENCODE_GO_COST.input + usage.outputTokens * OPENCODE_GO_COST.output) /
    1_000_000
  );
}

describe.skipIf(!(CAP_USD > 0))(
  "工具评测：主模型该用工具时用对、不该用时不用（真实模型，会花钱）",
  () => {
    it("每道题走真实 Agent 循环和生产主线程工具清单，按最后的结果判分", async () => {
      const dispatcher =
        process.env["HTTPS_PROXY"] || process.env["https_proxy"]
          ? new EnvHttpProxyAgent()
          : undefined;
      const relay = await startModelRelay({
        upstream: UPSTREAM,
        apiKey: API_KEY,
        budget: createEvalBudget({
          capUsd: CAP_USD,
          price: { ...OPENCODE_GO_COST, cacheWrite: OPENCODE_GO_COST.input },
        }),
        defaultMaxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
        fetch: (url, init) =>
          proxiedFetch(url, { ...(init as never), ...(dispatcher ? { dispatcher } : {}) }) as never,
      });
      const file = loadToolUseQuestions();
      const questions = file.questions.filter(
        (question) => question.split === SPLIT && (!ONLY || ONLY.includes(question.id)),
      );
      const usage = { inputTokens: 0, outputTokens: 0, costMicros: 0, costReported: false };
      const overLimit = () => relay.refusedOverBudget !== undefined || spentUsd(usage) >= CAP_USD;
      const ruleIds = new Set(questions.flatMap((question) => question.expect.judge ?? []));
      const calibration = loadJudgeCalibration();
      const rules = calibration.rules.filter((rule) => ruleIds.has(rule.id));
      const reasoning = relayReasoningJudge({
        baseUrl: relay.baseUrl,
        model: OPENCODE_GO_MODEL,
        fetch: (url, init) => fetch(url, init),
        usage,
      });
      if (ruleIds.size > 0) {
        expect(
          [...ruleIds].filter((id) => !rules.some((rule) => rule.id === id)),
          "题目用到的裁判规则都要在校准文件里",
        ).toEqual([]);
        const checked = await calibrateReasoningJudge(
          reasoning,
          rules,
          calibration.samples.filter((sample) => ruleIds.has(sample.rule)),
        );
        console.log(
          `裁判校准 ${checked.qualified ? "通过" : `没通过：${checked.confidentMistakes.join("、")}`}`,
        );
        expect(checked.confidentMistakes, "裁判校准判错的样本").toEqual([]);
      }
      const judge = ruleIds.size > 0 ? { reasoning, rules } : undefined;
      const root = mkdtempSync(path.join(tmpdir(), "tool-use-eval-"));
      const outcomes: {
        question: ToolUseQuestion;
        trials: {
          passed: boolean;
          failures: readonly string[];
          outcome: string;
          errorCode: string | null;
          steps: readonly unknown[];
          judgements?: readonly unknown[];
        }[];
      }[] = [];
      try {
        for (const question of questions) {
          const trials = [];
          for (let trial = 1; trial <= RUNS && !overLimit(); trial += 1) {
            const result = await runToolUseTrial({
              file,
              question,
              trial,
              root,
              modelBaseUrl: relay.baseUrl,
              secret: async () => API_KEY,
              usage,
              overLimit,
              ...(judge ? { judge } : {}),
            });
            if (relay.refusedOverBudget) break;
            trials.push({
              passed: result.verdict.passed,
              failures: result.verdict.failures,
              outcome: result.outcome,
              errorCode: result.errorCode,
              steps: result.steps,
              ...(result.verdict.judgements ? { judgements: result.verdict.judgements } : {}),
            });
            console.log(
              `${question.id} 第 ${trial} 次 ${result.verdict.passed ? "过" : `不过 ${result.verdict.failures.join(" ")}`}（${result.outcome}${result.errorCode ? ` ${result.errorCode}` : ""}）`,
            );
          }
          outcomes.push({ question, trials });
        }
      } finally {
        await relay.close();
        rmSync(root, { recursive: true, force: true });
      }
      const totalTrials = outcomes.reduce((sum, { trials }) => sum + trials.length, 0);
      const totalPasses = outcomes.reduce(
        (sum, { trials }) => sum + trials.filter(({ passed }) => passed).length,
        0,
      );
      mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
      writeFileSync(
        path.join(OUTPUT_DIRECTORY, `${stamp}.json`),
        `${JSON.stringify({ upstream: UPSTREAM, split: SPLIT, runs: RUNS, usage, spentUsd: spentUsd(usage), outcomes }, null, 1)}\n`,
      );
      if (process.env["EVAL_RESULT"])
        writeFileSync(
          process.env["EVAL_RESULT"],
          `${JSON.stringify({
            schema: RESULT_SCHEMA,
            metric: {
              name: "平均通过率",
              value: totalTrials === 0 ? 0 : totalPasses / totalTrials,
              higherIsBetter: true,
            },
            questions: outcomes.map(({ question, trials }) =>
              toolUseResultQuestion(questionsFile(), question, trials),
            ),
          })}\n`,
        );
      console.log(
        `花费约 ${spentUsd(usage).toFixed(4)} 美元，${totalPasses}/${totalTrials} 次通过，过程在 ${OUTPUT_DIRECTORY}`,
      );
      expect(outcomes.length).toBe(questions.length);
    });
  },
);
