import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { JINA_V5_SMALL_INT8_PROFILE } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import {
  CONVERSATIONS_DATASET,
  evaluateConversationRecall,
} from "../integration/memory-retrieval-eval/conversations.ts";
import {
  evaluateRetrieval,
  RETRIEVAL_DATASETS,
  type RetrievalEvaluationOptions,
  type RetrievalRound,
} from "../integration/memory-retrieval-eval/evaluate.ts";
import {
  assertCpuMatchesProduction,
  findArtifact,
  GATE_STATE_ROOT,
  readBaseline,
  regressions,
  scoreOf,
} from "../integration/memory-retrieval-eval/gate.ts";
import { useSqliteContractExecution } from "../integration/sqlite-contract-execution.fixture.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const STATE_ROOT = path.resolve(
  process.env["HIMAWARI_MEMORY_GATE_STATE_ROOT"] ?? path.join(ROOT, GATE_STATE_ROOT),
);
const OUTPUT = path.resolve(
  process.env["HIMAWARI_MEMORY_GATE_OUTPUT"] ?? path.join(ROOT, ".ci-output/memory-retrieval/gate"),
);

describe("memory retrieval regression gate", () => {
  useSqliteContractExecution("worker");

  const memories = async (options: RetrievalEvaluationOptions) =>
    (await evaluateRetrieval(options)).round;
  const rounds: readonly (readonly [
    string,
    string,
    (options: RetrievalEvaluationOptions) => Promise<RetrievalRound>,
  ])[] = [
    ...Object.entries(RETRIEVAL_DATASETS).map(([name, file]) => [name, file, memories] as const),
    ["conversations", CONVERSATIONS_DATASET, evaluateConversationRecall],
  ];
  for (const [name, file, evaluate] of rounds)
    it(
      `${name} scores no worse than the committed baseline with the production model`,
      async () => {
        assertCpuMatchesProduction();
        const profile = JINA_V5_SMALL_INT8_PROFILE;
        const artifactSha256 = await findArtifact(STATE_ROOT, profile.model);
        const round = await evaluate({
          datasetPath: path.join(ROOT, file),
          datasetName: name,
          profile,
          thresholds: [profile.chatMinimumSimilarity],
          queryChunks: true,
          local: { stateRoot: STATE_ROOT, artifactSha256 },
        });
        await mkdir(OUTPUT, { recursive: true });
        await writeFile(path.join(OUTPUT, `${name}.json`), `${JSON.stringify(round)}\n`);
        const baseline = await readBaseline(ROOT);
        expect(
          regressions(baseline, round),
          `这次的分数 ${JSON.stringify(scoreOf(round))}`,
        ).toEqual([]);
      },
      10 * 60 * 1000,
    );
});
