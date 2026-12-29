import path from "node:path";
import {
  findEmbeddingProfile,
  JINA_V5_SMALL_INT8_PROFILE,
  LOCAL_ONNX_EMBEDDING_PROVIDER,
} from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { useSqliteContractExecution } from "../sqlite-contract-execution.fixture.ts";
import { evaluateRetrieval, writeEvaluation } from "./evaluate.ts";

interface LiveEnvironment {
  readonly HIMAWARI_MEMORY_EVAL_LIVE?: string;
  readonly HIMAWARI_MEMORY_EVAL_OUTPUT?: string;
  readonly HIMAWARI_MEMORY_EVAL_THRESHOLDS?: string;
  readonly HIMAWARI_MEMORY_EVAL_MODEL?: string;
  readonly HIMAWARI_MEMORY_EVAL_STATE_ROOT?: string;
  readonly HIMAWARI_MEMORY_EVAL_ARTIFACT?: string;
  readonly HIMAWARI_MEMORY_EVAL_DATASET?: string;
  readonly HIMAWARI_MEMORY_EVAL_DATASET_NAME?: string;
  readonly HIMAWARI_MEMORY_EVAL_QUERY_CHUNKS?: string;
}

const environment = process.env as unknown as LiveEnvironment;
const LIVE = environment.HIMAWARI_MEMORY_EVAL_LIVE === "1";

describe.skipIf(!LIVE)("memory retrieval live evaluation", () => {
  useSqliteContractExecution("worker");
  it(
    "measures what the production memory search brings for related and unrelated sentences",
    async () => {
      const model = environment.HIMAWARI_MEMORY_EVAL_MODEL ?? JINA_V5_SMALL_INT8_PROFILE.model;
      const profile = findEmbeddingProfile(LOCAL_ONNX_EMBEDDING_PROVIDER, model);
      if (!profile) throw new Error(`MEMORY_EVAL_PROFILE_UNKNOWN ${model}`);
      const stateRoot = environment.HIMAWARI_MEMORY_EVAL_STATE_ROOT;
      const artifactSha256 = environment.HIMAWARI_MEMORY_EVAL_ARTIFACT?.trim();
      if (!stateRoot || !artifactSha256) throw new Error("MEMORY_EVAL_LOCAL_ARTIFACT_REQUIRED");
      const evaluation = await evaluateRetrieval({
        datasetPath: path.resolve(
          environment.HIMAWARI_MEMORY_EVAL_DATASET ?? "evals/memory-retrieval/dataset.json",
        ),
        datasetName: environment.HIMAWARI_MEMORY_EVAL_DATASET_NAME ?? "main",
        profile,
        thresholds: (
          environment.HIMAWARI_MEMORY_EVAL_THRESHOLDS ?? `0,${profile.chatMinimumSimilarity}`
        )
          .split(",")
          .map(Number),
        queryChunks: environment.HIMAWARI_MEMORY_EVAL_QUERY_CHUNKS !== "0",
        local: { stateRoot, artifactSha256 },
      });
      await writeEvaluation(
        environment.HIMAWARI_MEMORY_EVAL_OUTPUT ??
          path.resolve(
            ".ci-output/memory-retrieval",
            new Date().toISOString().replace(/[:.]/gu, "-"),
          ),
        evaluation,
      );
      expect(evaluation.round.usage.requests).toBeGreaterThan(0);
    },
    15 * 60 * 1000,
  );
});
