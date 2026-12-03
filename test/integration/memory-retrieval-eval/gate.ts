import { readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { RetrievalRound } from "./evaluate.ts";

export const RETRIEVAL_BASELINE = "evals/memory-retrieval/baseline.json";
export const GATE_STATE_ROOT = ".ci-output/embedding-state";

export interface DatasetScore {
  readonly datasetSha256: string;
  readonly relevant: number;
  readonly hits: number;
  readonly inferential: number;
  readonly inferentialHits: number;
  readonly unrelated: number;
  readonly unrelatedBrought: number;
}

export interface RetrievalBaseline {
  readonly schema: "himawari-memory-retrieval-baseline.v1";
  readonly embeddingIdentity: string;
  readonly queryChunks: boolean;
  readonly datasets: Readonly<Record<string, DatasetScore>>;
}

export function scoreOf(round: RetrievalRound): DatasetScore {
  const relevant = round.questions.filter(({ hit }) => hit !== null);
  const inferential = relevant.filter(({ kind }) => kind === "inferential");
  const unrelated = round.questions.filter(({ hit }) => hit === null);
  return {
    datasetSha256: round.datasetSha256,
    relevant: relevant.length,
    hits: relevant.filter(({ hit }) => hit).length,
    inferential: inferential.length,
    inferentialHits: inferential.filter(({ hit }) => hit).length,
    unrelated: unrelated.length,
    unrelatedBrought: unrelated.reduce((sum, { returned }) => sum + returned.length, 0),
  };
}

export function regressions(baseline: RetrievalBaseline, round: RetrievalRound): readonly string[] {
  const expected = baseline.datasets[round.dataset];
  if (!expected) return [`MEMORY_GATE_BASELINE_MISSING ${round.dataset}`];
  if (baseline.embeddingIdentity !== round.embeddingIdentity)
    return [
      `MEMORY_GATE_MODEL_CHANGED ${round.dataset} 基线 ${baseline.embeddingIdentity}，这次 ${round.embeddingIdentity}`,
    ];
  if (baseline.queryChunks !== round.queryChunks)
    return [`MEMORY_GATE_CHUNKING_CHANGED ${round.dataset}`];
  const actual = scoreOf(round);
  if (expected.datasetSha256 !== actual.datasetSha256)
    return [`MEMORY_GATE_DATASET_CHANGED ${round.dataset} 题库改了，基线要在同一个 PR 里更新`];
  const found: string[] = [];
  if (actual.hits < expected.hits)
    found.push(
      `MEMORY_GATE_HITS_DROPPED ${round.dataset} 相关题命中 ${expected.hits} → ${actual.hits}（共 ${actual.relevant} 题）`,
    );
  if (actual.inferentialHits < expected.inferentialHits)
    found.push(
      `MEMORY_GATE_INFERENTIAL_DROPPED ${round.dataset} 推断题命中 ${expected.inferentialHits} → ${actual.inferentialHits}（共 ${actual.inferential} 题）`,
    );
  if (actual.unrelatedBrought > expected.unrelatedBrought)
    found.push(
      `MEMORY_GATE_NOISE_ROSE ${round.dataset} 无关题带出记忆 ${expected.unrelatedBrought} → ${actual.unrelatedBrought} 条`,
    );
  return found;
}

export async function readBaseline(root: string): Promise<RetrievalBaseline> {
  return JSON.parse(await readFile(path.join(root, RETRIEVAL_BASELINE), "utf8"));
}

export async function findArtifact(stateRoot: string, model: string): Promise<string> {
  const directory = path.join(stateRoot, "models", model);
  const entries = await readdir(directory).catch(() => []);
  const artifacts = entries.filter((entry) => /^[0-9a-f]{64}$/u.test(entry));
  if (artifacts.length !== 1)
    throw new Error(
      `MEMORY_GATE_MODEL_MISSING ${directory} 下要正好有一份模型（现在 ${artifacts.length} 份）。CI 由 scripts/memory-retrieval-eval/ensure-model.sh 准备；本机运行 bash scripts/memory-retrieval-eval/ensure-model.sh`,
    );
  return artifacts[0] as string;
}

export function int8Saturates(arch: string, cpuinfo: string): boolean {
  return arch === "x64" && !/\b(avx512_vnni|avx_vnni)\b/u.test(cpuinfo);
}

export function assertCpuMatchesProduction(
  arch: string = process.arch,
  readCpuinfo: () => string = () => readFileSync("/proc/cpuinfo", "utf8"),
): void {
  if (arch !== "x64") return;
  let cpuinfo = "";
  try {
    cpuinfo = readCpuinfo();
  } catch {
    cpuinfo = "";
  }
  if (int8Saturates(arch, cpuinfo))
    throw new Error(
      "MEMORY_GATE_CPU_SATURATES 这台 x64 机器没有 VNNI 指令，int8 模型会饱和、分数大掉，测不出生产（ARM）的成绩。到 ARM 或带 VNNI 的机器上跑（CI 的 tooling 作业在 ARM 上）",
    );
}
