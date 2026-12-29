import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { JINA_V5_SMALL_INT8_PROFILE, RecallPickJudgment } from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import {
  CONVERSATIONS_DATASET,
  evaluateConversationRecall,
  FOLLOW_UPS_DATASET,
} from "../../test/integration/memory-retrieval-eval/conversations.ts";
import { RETRIEVAL_DATASETS } from "../../test/integration/memory-retrieval-eval/evaluate.ts";
import { findArtifact } from "../../test/integration/memory-retrieval-eval/gate.ts";
import type { RetrievalQuery } from "../../test/integration/memory-retrieval-eval/metrics.ts";
import { recordPicks } from "../../test/integration/memory-retrieval-eval/recorded-picks.ts";
import { questionsOverRuns } from "../memory-retrieval-eval/result.mjs";
import { createEvalBudget } from "./eval-budget.mjs";
import { notingAsks } from "./exam-asks.mjs";
import { failWhenRefused, judgeUnderTest } from "./judge-under-test.ts";
import {
  FOLLOW_UPS,
  type RecallPickOutcome,
  RUNS_NEEDED,
  standingOf,
  verdict,
} from "./recall-pick-score.mjs";
import { RESULT_SCHEMA } from "./suites.mjs";

const RUNS = Number(process.env["EVAL_RUNS"] ?? String(RUNS_NEEDED));
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/recall-pick";
const STATE_ROOT = process.env["EVAL_EMBEDDING_STATE"] ?? ".ci-output/embedding-state";
const CONVERSATION_SETS = {
  conversations: CONVERSATIONS_DATASET,
  [FOLLOW_UPS]: FOLLOW_UPS_DATASET,
};

interface MemoryDataset {
  readonly memories: readonly { readonly id: string; readonly text: string }[];
  readonly queries: readonly RetrievalQuery[];
}

interface Outcome extends RecallPickOutcome {
  readonly expected: readonly string[];
  readonly picked: readonly string[];
}

const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const SOURCES = Object.fromEntries(
  Object.entries({ ...RETRIEVAL_DATASETS, ...CONVERSATION_SETS }).map(([set, file]) => [
    set,
    { file, dataset: read(file) },
  ]),
);
const followUpQuestions = (
  read(FOLLOW_UPS_DATASET) as { readonly queries: readonly { readonly id: string }[] }
).queries.length;
const tested = judgeUnderTest(["recallPick"], (price) =>
  createEvalBudget({ capUsd: CAP_USD, price }),
);
const pick = new RecallPickJudgment(tested.judge);

async function pickedMemories(set: string, file: string, run: number): Promise<Outcome[]> {
  const { memories, queries } = read(file) as MemoryDataset;
  const outcomes: Outcome[] = [];
  for (const { id, kind, text, expected } of queries) {
    if (ONLY && !ONLY.includes(id)) continue;
    const answer = await pick.pick({
      said: text,
      before: [],
      memories: memories.map((memory) => ({ id: memory.id, text: memory.text })),
      turns: [],
    });
    const picked = [...answer.memories];
    outcomes.push({
      set,
      run,
      id,
      kind,
      ok:
        expected.length === 0
          ? picked.length === 0
          : picked.some((each) => expected.includes(each)),
      answered: answer.complete,
      expected,
      picked,
    });
  }
  return outcomes;
}

async function pickedConversations(
  set: string,
  datasetPath: string,
  run: number,
): Promise<Outcome[]> {
  const profile = JINA_V5_SMALL_INT8_PROFILE;
  const round = await evaluateConversationRecall({
    datasetPath,
    datasetName: set,
    profile,
    thresholds: [],
    queryChunks: true,
    local: { stateRoot: STATE_ROOT, artifactSha256: await findArtifact(STATE_ROOT, profile.model) },
    pick,
    ...(ONLY ? { only: ONLY } : {}),
  });
  const expected = new Map(
    (read(datasetPath) as Pick<MemoryDataset, "queries">).queries.map((query) => [
      query.id,
      query.expected,
    ]),
  );
  return round.questions.map(({ id, kind, hit, returned }) => ({
    set,
    run,
    id,
    kind,
    ok: hit ?? returned.length === 0,
    answered: !round.unanswered?.includes(id),
    expected: expected.get(id) ?? [],
    picked: returned.map((one) => one.id),
  }));
}

describe.skipIf(!(CAP_USD > 0))("[ADR-0412-D6] 该附哪几段旧对话、哪几条记忆，挑得对不对", () => {
  it("每道旧题和接话题走真对话同一段代码，由判断模型挑", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    const outcomes: Outcome[] = [];
    for (let run = 1; run <= RUNS; run += 1) {
      const sheets = await Promise.all([
        ...Object.entries(RETRIEVAL_DATASETS).map(([set, file]) => pickedMemories(set, file, run)),
        ...Object.entries(CONVERSATION_SETS).map(([set, file]) =>
          pickedConversations(set, file, run),
        ),
      ]);
      outcomes.push(...sheets.flat());
      if (tested.overBudget() || tested.refused().length > 0) break;
    }
    if (notingAsks()) return;
    const result = verdict(outcomes, followUpQuestions);
    const asked = outcomes.map((outcome) => ({
      ...outcome,
      error: outcome.answered ? null : "RECALL_PICK_UNANSWERED",
      trials: [{ ok: outcome.ok }],
    }));
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "result.json"),
      `${JSON.stringify({ ...tested.described(), runs: RUNS, ...result, outcomes: asked })}\n`,
    );
    failWhenRefused(tested.refused());
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "recorded-picks.json"),
      `${JSON.stringify(
        recordPicks(
          tested.settings.modelRef,
          outcomes.filter(({ set, run }) => set === "conversations" && run === 1),
        ),
        null,
        2,
      )}\n`,
    );
    if (process.env["EVAL_RESULT"])
      writeFileSync(
        process.env["EVAL_RESULT"],
        `${JSON.stringify({
          schema: RESULT_SCHEMA,
          questions: questionsOverRuns(outcomes, SOURCES),
        })}\n`,
      );
    console.log(
      JSON.stringify(
        { ...tested.described(), standing: standingOf(outcomes), reasons: result.reasons },
        null,
        1,
      ),
    );
    tested.failWhenOverBudget();
    if (ONLY) expect(outcomes.filter(({ answered }) => !answered)).toEqual([]);
    else expect(result.reasons).toEqual([]);
  });
});
