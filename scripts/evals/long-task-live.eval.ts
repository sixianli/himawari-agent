import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../test/fixtures/product-path-harness.ts";
import {
  type CalibrationSample,
  calibrateReasoningJudge,
  type JudgeRule,
  type ReasoningJudge,
} from "../../test/integration/answer-eval/judge.ts";
import { relayReasoningJudge } from "../../test/integration/tool-use/judge.ts";
import { measuredQuestion, sittingOf } from "./exam-sitting.ts";
import {
  datasetProblems,
  EVAL_RESULT_SCHEMA,
  filesUnder,
  longTaskResultQuestion,
  scoreLongTask,
} from "./long-task-score.mjs";
import {
  openProductPathBench,
  PRODUCT_PATH_MODEL,
  PRODUCT_PATH_UPSTREAM,
  type TrialOutcome,
  type Turn,
} from "./product-path-trial.ts";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ARTIFACT = process.env["HIMAWARI_TEST_ARTIFACT"];
const CONTEXT = process.env["HIMAWARI_TEST_CONTEXT"];
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/long-task";
const QUESTION_SET = process.env["EVAL_QUESTIONS"]?.trim() || "long-task-eval";
const QUESTIONS_FILE = `test/fixtures/${QUESTION_SET}/questions.json`;
const CALIBRATION_FILE = "test/fixtures/long-task-eval/judge-calibration.json";
const EVIDENCE_LIMIT = 8_000;

interface JudgeCheck {
  readonly rule: string;
  readonly dir: string;
  readonly nameIncludes?: string;
}

interface LongTaskQuestion {
  readonly id: string;
  readonly message: string;
  readonly files?: readonly { readonly path: string; readonly content: string }[];
  readonly turns: readonly Turn[];
  readonly expect: { readonly judge?: readonly JudgeCheck[] } & Record<string, unknown>;
}

interface Judgement {
  readonly rule: string;
  readonly file: string | null;
  readonly passed: boolean;
  readonly reason: string;
}

async function judgeTrial(
  question: LongTaskQuestion,
  outcome: TrialOutcome,
  rules: readonly JudgeRule[],
  judge: ReasoningJudge,
): Promise<Judgement[]> {
  const seeded = new Set((question.files ?? []).map((file) => file.path));
  const evidence = [
    `主人：${question.message}`,
    ...question.turns.map((turn) => `主人（后来）：${turn.say}`),
    ...(question.files ?? []).map((file) => `资料 ${file.path}：\n${file.content}`),
  ]
    .join("\n")
    .slice(0, EVIDENCE_LIMIT);
  const judgements: Judgement[] = [];
  for (const check of question.expect.judge ?? []) {
    const rule = rules.find((candidate) => candidate.id === check.rule) as JudgeRule;
    const candidates = (
      filesUnder(outcome.workspace, check.dir, check.nameIncludes) as [string, string][]
    ).filter(([file]) => !seeded.has(file));
    if (candidates.length === 0) {
      judgements.push({ rule: check.rule, file: null, passed: false, reason: "没有这个文件" });
      continue;
    }
    let first: Judgement | undefined;
    let passing: Judgement | undefined;
    for (const [file, content] of candidates) {
      const judged = await judge
        .judge({ rule, evidence, answer: content.slice(0, EVIDENCE_LIMIT) })
        .then(
          (verdict) => ({ rule: check.rule, file, passed: verdict.passed, reason: verdict.reason }),
          (error: unknown) => ({
            rule: check.rule,
            file,
            passed: false,
            reason: `裁判没给出结论（${error instanceof Error ? error.message : String(error)}），这一项不算数，要重判`,
          }),
        );
      first ??= judged;
      if (judged.passed) {
        passing = judged;
        break;
      }
    }
    judgements.push((passing ?? first) as Judgement);
  }
  return judgements;
}

describe.skipIf(!(CAP_USD > 0) || !ARTIFACT || !CONTEXT)(
  "长任务多轮评测：真产品路径上做十几步的活，中途叫停、改主意、隔几轮再接着问（真实模型，会花钱）",
  () => {
    it("每道题装一份干净的 Himawari，按轮次发话，最后看回答和工作区里的文件", async () => {
      const dataset = JSON.parse(readFileSync(path.join(repositoryRoot, QUESTIONS_FILE), "utf8"));
      const calibration = JSON.parse(
        readFileSync(path.join(repositoryRoot, CALIBRATION_FILE), "utf8"),
      ) as { rules: JudgeRule[]; samples: CalibrationSample[] };
      expect(
        datasetProblems(
          dataset,
          calibration.rules.map((rule) => rule.id),
        ),
      ).toEqual([]);
      const questions = (dataset.questions as LongTaskQuestion[]).filter(
        (question) => !ONLY || ONLY.includes(question.id),
      );
      const bench = await openProductPathBench({
        artifact: ARTIFACT as string,
        context: CONTEXT as string,
        capUsd: CAP_USD,
      });
      const judgeUsage = { inputTokens: 0, outputTokens: 0 };
      const judgeUsd = () =>
        (judgeUsage.inputTokens * PRODUCT_PATH_MODEL.cost.input +
          judgeUsage.outputTokens * PRODUCT_PATH_MODEL.cost.output) /
        1_000_000;
      const reasoning = relayReasoningJudge({
        baseUrl: bench.relayBaseUrl,
        model: PRODUCT_PATH_MODEL.model,
        fetch: (url, init) => fetch(url, init),
        usage: judgeUsage,
        temperature: PRODUCT_PATH_MODEL.messagesEndpoint ? null : 0,
      });
      let spent = 0;
      let costliestTrial = 0;
      const outcomes: {
        id: string;
        trials: {
          ok: boolean;
          reasons: readonly string[];
          ending: string;
          turnsSent: number;
          lateTurns: readonly string[];
          toolCalls: number;
          costUsd: number;
          ms: number;
          usd: number;
          judgements: readonly Judgement[];
          answers: readonly string[];
          files: readonly string[];
          approvalsPending: readonly string[];
          effortsSent: Readonly<Record<string, number>>;
          toolLoading: unknown;
          toolSteps: unknown;
          summary: unknown;
        }[];
      }[] = [];
      try {
        const ruleIds = new Set(
          questions.flatMap((question) => (question.expect.judge ?? []).map((check) => check.rule)),
        );
        if (ruleIds.size > 0) {
          const checked = await calibrateReasoningJudge(
            reasoning,
            calibration.rules,
            calibration.samples.filter((sample) => ruleIds.has(sample.rule)),
          );
          console.log(
            `裁判校准 ${checked.qualified ? "通过" : `没通过：${checked.confidentMistakes.join("、")}`}`,
          );
          expect(checked.confidentMistakes, "裁判校准判错的样本").toEqual([]);
        }
        spent = judgeUsd();
        for (const question of questions) {
          const trials: (typeof outcomes)[number]["trials"] = [];
          for (let trial = 1; trial <= RUNS && spent + costliestTrial <= CAP_USD; trial += 1) {
            const askedAt = Date.now();
            const outcome = await bench.run({
              id: question.id,
              trial,
              message: question.message,
              files: question.files,
              turns: question.turns,
            });
            if (bench.overBudget) break;
            const ms = Date.now() - askedAt;
            const judgedBefore = judgeUsd();
            const judgements = await judgeTrial(question, outcome, calibration.rules, reasoning);
            const trialCost = outcome.receiptsUsd + judgeUsd() - judgedBefore;
            spent += trialCost;
            costliestTrial = Math.max(costliestTrial, trialCost);
            const { ok, reasons } = scoreLongTask(question, { ...outcome, judgements });
            const seeded = new Set((question.files ?? []).map((file) => file.path));
            trials.push({
              ok,
              reasons,
              ending: outcome.ending,
              turnsSent: outcome.turnsSent,
              lateTurns: outcome.lateTurns,
              toolCalls: outcome.toolCalls,
              costUsd: trialCost,
              ms,
              usd: outcome.receiptsUsd,
              judgements,
              answers: outcome.answers,
              files: Object.keys(outcome.workspace).filter((file) => !seeded.has(file)),
              approvalsPending: outcome.approvalsPending,
              effortsSent: outcome.effortsSent,
              toolLoading: outcome.toolLoading,
              toolSteps: outcome.toolSteps,
              summary: outcome.summary,
            });
            console.log(
              `${question.id} 第 ${trial} 次 ${ok ? "过" : "不过"}${reasons.length ? ` ${reasons.join("；")}` : ""}（工具 ${outcome.toolCalls} 次，这次 $${trialCost.toFixed(3)}，累计 $${spent.toFixed(3)}）`,
            );
          }
          if (trials.length < RUNS)
            console.log(
              `${question.id} 只跑了 ${trials.length}/${RUNS} 次：再跑一次预计超过上限 $${CAP_USD}（累计 $${spent.toFixed(3)}，最贵一次 $${costliestTrial.toFixed(3)}）`,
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
        `${JSON.stringify({ upstream: PRODUCT_PATH_UPSTREAM, model: PRODUCT_PATH_MODEL.model, effort: PRODUCT_PATH_MODEL.effort, questions: QUESTION_SET, runs: RUNS, spentUsd: spent, offeredTools: [...bench.offeredTools].sort(), outcomes }, null, 1)}\n`,
      );
      const ran = outcomes.filter((outcome) => outcome.trials.length > 0);
      const passed = ran.filter((outcome) => outcome.trials.every((trial) => trial.ok)).length;
      if (process.env["EVAL_RESULT"])
        writeFileSync(
          process.env["EVAL_RESULT"],
          `${JSON.stringify({
            schema: EVAL_RESULT_SCHEMA,
            metric: {
              name: "长任务多轮完成率",
              value: ran.length === 0 ? 0 : passed / ran.length,
              higherIsBetter: true,
            },
            questions: ran.map((outcome) => ({
              ...longTaskResultQuestion(
                questions.find((question) => question.id === outcome.id) as LongTaskQuestion,
                outcome.trials,
              ),
              ...measuredQuestion(outcome.trials),
            })),
            ...sittingOf(
              { model: PRODUCT_PATH_MODEL.model, thinkingLevel: PRODUCT_PATH_MODEL.effort },
              dataset.questions.length,
              spent,
            ),
          })}\n`,
        );
      expect(ran.length).toBeGreaterThan(0);
    });
  },
);
