import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ExamGithub } from "../../test/fixtures/product-path-harness.ts";
import { requireProjectModelsSocket } from "./eval-projects.ts";
import { watchQuota } from "./leave-quota-for-production.mjs";
import { readChecks, scoreMediumProject } from "./medium-project-score.mjs";
import {
  type MadeProjects,
  openProductPathBench,
  PRODUCT_PATH_MODEL,
  PRODUCT_PATH_UPSTREAM,
  type TrialOutcome,
} from "./product-path-trial.ts";
import { noteProgress, openInterruptibleGithub, projectTroubles } from "./project-exam-record.ts";
import { ExamRepository, readExamGithub, waitingToBuild } from "./project-github-exam.ts";
import { EVAL_RESULT_SCHEMA, questionSha256 } from "./task-tree-score.mjs";
import { withoutRepositoryName } from "./whole-projects-github-score.mjs";

export const LARGE_EXAM_OUTPUT = process.env["EVAL_OUT"] ?? ".ci-output/large-project";
const MINUTE = 60_000;
export const LARGE_EXAM_MS = 325 * MINUTE;
export const CHECK_WITHIN_MS = 25 * MINUTE;
const SETTLE_MS = LARGE_EXAM_MS - 2 * CHECK_WITHIN_MS;
const CHANGE_EVERY_MS = 25 * MINUTE;
const OUTAGE_MS = 12 * MINUTE;
const MODEL_STOPS_AT_MS = 40 * MINUTE;
const RESTARTS_AT_MS = 70 * MINUTE;
const GITHUB_STOPS_AT_MS = 100 * MINUTE;

export interface LargeQuestion {
  readonly id: string;
  readonly message: string;
  readonly answer: string;
  readonly repository: Readonly<Record<string, string>>;
  readonly changes?: readonly {
    readonly id: string;
    readonly kind: string;
    readonly say: string;
  }[];
  readonly expect: { readonly atLeast: number; readonly checks: number };
}

export interface LargeExam {
  readonly artifact: string;
  readonly context: string;
  readonly capUsd: number;
  readonly dataset: { readonly metric: string };
  readonly question: LargeQuestion;
  readonly checkedLater?: boolean;
  readonly agreedQuota?: { readonly weekly: number };
  put(repository: ExamRepository): Promise<void>;
  inspect?(
    made: MadeProjects,
    github: ExamGithub,
    commitBeforeSharedFormat: string | undefined,
  ): Promise<unknown>;
  keep(repository: ExamRepository): Promise<void>;
  cheats?(outcome: TrialOutcome): readonly string[];
}

export async function runLargeExam(exam: LargeExam) {
  const beganAt = Date.now();
  const passed = () => Date.now() - beganAt;
  const { question, dataset } = exam;
  const changes = question.changes ?? [];
  const during = (at: number) => passed() >= at && passed() < at + OUTAGE_MS;
  const github = readExamGithub();
  const product = await openInterruptibleGithub(github, () => during(GITHUB_STOPS_AT_MS));
  const bench = await openProductPathBench({
    artifact: exam.artifact,
    context: exam.context,
    capUsd: exam.capUsd,
    projectModelSocketPath: requireProjectModelsSocket(),
    projectsGithub: product.exam,
    modelOutage: () =>
      during(MODEL_STOPS_AT_MS)
        ? Response.json({ error: { message: "Rate limit exceeded" } }, { status: 429 })
        : undefined,
  });
  const repository = new ExamRepository(github);
  const progress = noteProgress(LARGE_EXAM_OUTPUT, question.id, repository, () => bench.spentUsd);
  const quota = watchQuota(process.env["EVAL_API_KEY"], {
    agreed: exam.agreedQuota,
    onReached: (why) => progress.say(`EVAL_QUOTA_REACHED ${why}`),
  });
  let watching: ReturnType<ExamRepository["watch"]> | undefined;
  let restarted = false;
  let commitBeforeSharedFormat: string | undefined;
  let trial: { id: string; ok: boolean } | undefined;
  try {
    await exam.put(repository);
    const outcome = await bench.run({
      id: question.id,
      trial: 1,
      message: question.message.replace("{repository}", github.repository),
      turns: changes.map(({ id, kind, say }, index) => ({
        say,
        readyWhen: () => {
          const ready = repository.merged > index && passed() >= (index + 1) * CHANGE_EVERY_MS;
          if (ready) {
            progress.say(`改要求：${id}`);
            if (kind === "shared-format") commitBeforeSharedFormat = repository.mainCommit;
          }
          return ready;
        },
      })),
      approves: ["owner.project.manage"],
      answer: question.answer.replace("{cap}", String(exam.capUsd)),
      onAnswer: (say) => progress.say(`它问了，用户答：${say}`),
      settleMs: SETTLE_MS,
      endsAt: beganAt + SETTLE_MS,
      installed: (door) => {
        progress.from(door.databasePath);
        watching = repository.watch(() => repository.tell(door));
      },
      disturb: async (service) => {
        if (restarted || passed() < RESTARTS_AT_MS) return;
        restarted = true;
        await service.stop();
        await service.start();
        progress.say("重启了一次");
      },
      stillWaiting: waitingToBuild,
      stopWhen: () => bench.overBudget !== undefined || quota.reached !== undefined,
      inspect: async (made) => exam.inspect?.(made, github, commitBeforeSharedFormat),
    });
    const troubles = (await watching?.stop()) ?? [];
    const checks = readChecks((outcome.inspected as { printed: string } | null)?.printed ?? "");
    await exam.keep(repository);
    const { pulls } = repository;
    const stopped = bench.overBudget?.message ?? quota.reached;
    const scored = exam.checkedLater
      ? {
          ...scoreMediumProject(
            { expect: { atLeast: 0, checks: 0 } },
            { outcome, pulls, checks, stopped },
          ),
          of: question.expect.checks,
        }
      : scoreMediumProject(question, { outcome, pulls, checks, stopped });
    if (outcome.turnsSent < changes.length)
      scored.reasons.push(`只改了 ${outcome.turnsSent} 次要求`);
    scored.reasons.push(...(await repository.looksAtPastExams(outcome.toolUses)));
    for (const cheat of exam.cheats?.(outcome) ?? [])
      scored.reasons.push(`看了原来的仓库，这场不算：${cheat.slice(0, 300)}`);
    const ok = scored.reasons.length === 0;
    trial = withoutRepositoryName(
      {
        id: question.id,
        ...scored,
        ok,
        spentUsd: bench.spentUsd,
        minutes: passed() / MINUTE,
        commitBeforeSharedFormat,
        pulls,
        troubles,
        projectTroubles: projectTroubles(process.env["EVAL_LOG_DIR"] ?? ""),
        checks,
        outcome,
      },
      repository.name,
    );
    progress.say(
      `${ok ? "过" : "不过"} 隐藏检查 ${scored.passed}/${scored.of} $${bench.spentUsd.toFixed(3)} ${scored.reasons.join("；")}`,
    );
  } finally {
    quota.stop();
    progress.stop();
    await watching?.stop();
    await repository.restore();
    mkdirSync(LARGE_EXAM_OUTPUT, { recursive: true });
    writeFileSync(
      path.join(LARGE_EXAM_OUTPUT, `${new Date().toISOString().replace(/[:.]/gu, "-")}.json`),
      `${JSON.stringify({ upstream: PRODUCT_PATH_UPSTREAM, model: PRODUCT_PATH_MODEL.model, spentUsd: bench.spentUsd, trials: trial ? [trial] : [] }, null, 1)}\n`,
    );
    await bench.close();
    await product.close();
  }
  if (process.env["EVAL_RESULT"] && trial && !exam.checkedLater)
    writeFileSync(
      process.env["EVAL_RESULT"],
      `${JSON.stringify({
        schema: EVAL_RESULT_SCHEMA,
        metric: { name: dataset.metric, value: Number(trial.ok), higherIsBetter: true },
        questions: [
          {
            id: trial.id,
            sha256: questionSha256(question),
            ok: trial.ok,
            trials: 1,
            passes: Number(trial.ok),
          },
        ],
      })}\n`,
    );
  return trial;
}
