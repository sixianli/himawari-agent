import path from "node:path";
import {
  findEmbeddingProfile,
  GATEWAY_EMBEDDING_PROVIDER,
  JINA_V5_SMALL_INT8_PROFILE,
  LOCAL_ONNX_EMBEDDING_PROVIDER,
  QWEN3_EMBEDDING_8B_PROFILE,
} from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { beforeAll, describe, expect, it } from "vitest";
import { useSqliteContractExecution } from "../sqlite-contract-execution.fixture.ts";
import { evaluateRetrieval, writeEvaluation } from "./evaluate.ts";

interface LiveEnvironment {
  readonly HIMAWARI_MEMORY_EVAL_LIVE?: string;
  readonly HIMAWARI_MEMORY_EVAL_OUTPUT?: string;
  readonly HIMAWARI_MEMORY_EVAL_COST_LIMIT_MICROS?: string;
  readonly HIMAWARI_MEMORY_EVAL_THRESHOLDS?: string;
  readonly HIMAWARI_MEMORY_EVAL_PROVIDER?: string;
  readonly HIMAWARI_MEMORY_EVAL_MODEL?: string;
  readonly HIMAWARI_MEMORY_EVAL_STATE_ROOT?: string;
  readonly HIMAWARI_MEMORY_EVAL_ARTIFACT?: string;
  readonly HIMAWARI_MEMORY_EVAL_DATASET?: string;
  readonly HIMAWARI_MEMORY_EVAL_DATASET_NAME?: string;
  readonly HIMAWARI_MEMORY_EVAL_QUERY_CHUNKS?: string;
  readonly AI_GATEWAY_API_KEY?: string;
}

const environment = process.env as unknown as LiveEnvironment;
const LIVE = environment.HIMAWARI_MEMORY_EVAL_LIVE === "1";
const PROXY_INJECTED_KEY = "proxy-injected";

describe.skipIf(!LIVE)("memory retrieval live evaluation", () => {
  useSqliteContractExecution("worker");
  beforeAll(() => {
    if (process.env["HTTPS_PROXY"] || process.env["https_proxy"])
      setGlobalDispatcher(new EnvHttpProxyAgent());
  });

  it(
    "measures what the production memory search brings for related and unrelated sentences",
    async () => {
      const provider = environment.HIMAWARI_MEMORY_EVAL_PROVIDER ?? GATEWAY_EMBEDDING_PROVIDER;
      const local = provider === LOCAL_ONNX_EMBEDDING_PROVIDER;
      const model =
        environment.HIMAWARI_MEMORY_EVAL_MODEL ??
        (local ? JINA_V5_SMALL_INT8_PROFILE.model : QWEN3_EMBEDDING_8B_PROFILE.model);
      const profile = findEmbeddingProfile(provider, model);
      if (!profile) throw new Error(`MEMORY_EVAL_PROFILE_UNKNOWN ${provider} ${model}`);
      const costLimitMicros = Number(environment.HIMAWARI_MEMORY_EVAL_COST_LIMIT_MICROS ?? 0);
      if (!local) expect(costLimitMicros).toBeGreaterThan(0);
      const stateRoot = environment.HIMAWARI_MEMORY_EVAL_STATE_ROOT;
      const artifactSha256 = environment.HIMAWARI_MEMORY_EVAL_ARTIFACT?.trim();
      if (local && (!stateRoot || !artifactSha256))
        throw new Error("MEMORY_EVAL_LOCAL_ARTIFACT_REQUIRED");
      const key = environment.AI_GATEWAY_API_KEY?.trim();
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
        ...(local && stateRoot && artifactSha256
          ? { local: { stateRoot, artifactSha256 } }
          : {
              gateway: {
                apiKey: async () => (key && key.length > 0 ? key : PROXY_INJECTED_KEY),
                costLimitMicros,
              },
            }),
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
