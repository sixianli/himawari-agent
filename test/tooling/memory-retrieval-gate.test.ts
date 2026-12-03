import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { JINA_V5_SMALL_INT8_PROFILE } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import {
  evaluateRetrieval,
  RETRIEVAL_DATASETS,
  type RetrievalDatasetName,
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

  for (const name of Object.keys(RETRIEVAL_DATASETS) as RetrievalDatasetName[])
    it(
      `${name} scores no worse than the committed baseline with the production model`,
      async () => {
        assertCpuMatchesProduction();
        const profile = JINA_V5_SMALL_INT8_PROFILE;
        const artifactSha256 = await findArtifact(STATE_ROOT, profile.model);
        const evaluation = await evaluateRetrieval({
          datasetPath: path.join(ROOT, RETRIEVAL_DATASETS[name]),
          datasetName: name,
          profile,
          thresholds: [profile.chatMinimumSimilarity],
          queryChunks: true,
          local: { stateRoot: STATE_ROOT, artifactSha256 },
        });
        await mkdir(OUTPUT, { recursive: true });
        await writeFile(path.join(OUTPUT, `${name}.json`), `${JSON.stringify(evaluation.round)}\n`);
        const baseline = await readBaseline(ROOT);
        expect(
          regressions(baseline, evaluation.round),
          `这次的分数 ${JSON.stringify(scoreOf(evaluation.round))}`,
        ).toEqual([]);
      },
      10 * 60 * 1000,
    );
});
