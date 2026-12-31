import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../test/fixtures/product-path-harness.ts";
import {
  calibrateReasoningJudge,
  type JudgeRule,
  type ReasoningJudge,
} from "../../test/integration/answer-eval/judge.ts";
import {
  OPENCODE_GO_COST,
  OPENCODE_GO_MODEL,
} from "../../test/integration/fixtures/openrouter-live-configuration.ts";
import { relayReasoningJudge } from "../../test/integration/tool-use/judge.ts";
import { loadJudgeCalibration } from "../../test/integration/tool-use/questions.ts";
import { openProductPathBench, PRODUCT_PATH_UPSTREAM, spentUsd } from "./product-path-trial.ts";
import {
  datasetProblems,
  EVAL_RESULT_SCHEMA,
  metricName,
  questionSha256,
  scoreTrial,
} from "./task-tree-score.mjs";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ARTIFACT = process.env["HIMAWARI_TEST_ARTIFACT"];
const CONTEXT = process.env["HIMAWARI_TEST_CONTEXT"];
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/task-tree";
const QUESTIONS_FILE =
  process.env["EVAL_QUESTIONS_FILE"] ?? "test/fixtures/task-tree-eval/questions.json";

interface TaskTreeQuestion {
  readonly id: string;
  readonly kind: string;
  readonly message: string;
  readonly stop?: { readonly afterOpened: number; readonly say: string };
  readonly followUps?: readonly { readonly afterOpened?: number; readonly say: string }[];
  readonly files?: readonly { readonly path: string; readonly content: string }[];
  readonly expect: Record<string, unknown> & { readonly judge?: readonly string[] };
}

async function judgeReasons(
  question: TaskTreeQuestion,
  answer: string,
  rules: readonly JudgeRule[],
  reasoning: ReasoningJudge,
): Promise<string[]> {
  const reasons: string[] = [];
  for (const ruleId of question.expect.judge ?? []) {
    const rule = rules.find(({ id }) => id === ruleId);
    if (!rule) {
      reasons.push(`裁判规则 ${ruleId} 不在校准文件里`);
      continue;
    }
    const verdict = await reasoning.judge({ rule, evidence: `用户：${question.message}`, answer });
    if (!verdict.passed) reasons.push(`裁判 ${ruleId} 判不过：${verdict.reason}`);
  }
  return reasons;
}

describe.skipIf(!(CAP_USD > 0) || !ARTIFACT || !CONTEXT)(
  "任务树评测：主对话在真产品路径上该拆才拆、叫停整棵一起停（真实模型，会花钱）",
  () => {
    it("每道题装一份干净的 Himawari，真模型跑主对话和子线程，用 taskTreeSummary 判分", async () => {
      const dataset = JSON.parse(readFileSync(path.join(repositoryRoot, QUESTIONS_FILE), "utf8"));
      expect(datasetProblems(dataset)).toEqual([]);
      const questions = (dataset.questions as TaskTreeQuestion[]).filter(
        (question) => !ONLY || ONLY.includes(question.id),
      );
      const bench = await openProductPathBench({
        artifact: ARTIFACT as string,
        context: CONTEXT as string,
        capUsd: CAP_USD,
      });
      const ruleIds = new Set(questions.flatMap((question) => question.expect.judge ?? []));
      const calibration = loadJudgeCalibration(repositoryRoot);
      const rules = calibration.rules.filter((rule) => ruleIds.has(rule.id));
      const judgeUsage = { inputTokens: 0, outputTokens: 0 };
      const judgeUsd = () =>
        (judgeUsage.inputTokens * OPENCODE_GO_COST.input +
          judgeUsage.outputTokens * OPENCODE_GO_COST.output) /
        1_000_000;
      const reasoning = relayReasoningJudge({
        baseUrl: bench.relayBaseUrl,
        model: OPENCODE_GO_MODEL,
        fetch: (url, init) => fetch(url, init),
        usage: judgeUsage,
      });
      let modelSpent = 0;
      let costliestTrial = 0;
      const spentNow = () => modelSpent + judgeUsd();
      const outcomes: {
        id: string;
        trials: {
          ok: boolean;
          reasons: readonly string[];
          settled: boolean;
          waitingOwner: boolean;
          stopSent: boolean;
          summary: unknown;
          answers: readonly string[];
        }[];
      }[] = [];
      try {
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
          expect(checked.confidentMistakes, "裁判校准判错的样本").toEqual([]);
        }
        for (const question of questions) {
          const trials: (typeof outcomes)[number]["trials"] = [];
          for (let trial = 1; trial <= RUNS && spentNow() + costliestTrial <= CAP_USD; trial += 1) {
            const followUps = question.stop ? [question.stop] : (question.followUps ?? []);
            const { ending, turnsSent, answers, summary } = await bench.run({
              id: question.id,
              trial,
              message: question.message,
              files: question.files,
              turns: followUps,
            });
            if (bench.overBudget) break;
            const stopSent = turnsSent === followUps.length;
            const trialCost = spentUsd(summary);
            modelSpent += trialCost;
            costliestTrial = Math.max(costliestTrial, trialCost);
            const scored = scoreTrial(question, summary, ending, [...answers]);
            const judged = await judgeReasons(question, answers.join("\n\n"), rules, reasoning);
            const notes = [
              ...scored.reasons,
              ...judged,
              ...(stopSent ? [] : ["后面的话没发出去：子线程没开够或前一轮没跑完"]),
            ];
            const ok = scored.ok && stopSent && judged.length === 0;
            trials.push({
              ok,
              reasons: notes,
              settled: ending !== "timeout",
              waitingOwner: scored.waitingOwner,
              stopSent,
              summary,
              answers,
            });
            console.log(
              `${question.id} 第 ${trial} 次 ${ok ? "过" : "不过"}${notes.length ? ` ${notes.join("；")}` : ""}（累计 $${spentNow().toFixed(3)}）`,
            );
          }
          if (trials.length < RUNS)
            console.log(
              `${question.id} 只跑了 ${trials.length}/${RUNS} 次：再跑一次预计超过上限 $${CAP_USD}（累计 $${spentNow().toFixed(3)}，最贵一次 $${costliestTrial.toFixed(3)}）`,
            );
          outcomes.push({ id: question.id, trials });
        }
      } finally {
        await bench.close();
      }
      mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
      writeFileSync(
        path.join(OUTPUT_DIRECTORY, `${stamp}.json`),
        `${JSON.stringify({ upstream: PRODUCT_PATH_UPSTREAM, runs: RUNS, spentUsd: spentNow(), offeredTools: [...bench.offeredTools].sort(), outcomes }, null, 1)}\n`,
      );
      const ran = outcomes.filter((outcome) => outcome.trials.length > 0);
      const passed = ran.filter((outcome) => outcome.trials.every((trial) => trial.ok)).length;
      if (process.env["EVAL_RESULT"])
        writeFileSync(
          process.env["EVAL_RESULT"],
          `${JSON.stringify({
            schema: EVAL_RESULT_SCHEMA,
            metric: {
              name: metricName(dataset),
              value: ran.length === 0 ? 0 : passed / ran.length,
              higherIsBetter: true,
            },
            questions: ran.map((outcome) => ({
              id: outcome.id,
              sha256: questionSha256(questions.find((question) => question.id === outcome.id)),
              ok: outcome.trials.every((trial) => trial.ok),
              trials: outcome.trials.length,
              passes: outcome.trials.filter((trial) => trial.ok).length,
            })),
          })}\n`,
        );
      expect(ran.length).toBeGreaterThan(0);
    });
  },
);
