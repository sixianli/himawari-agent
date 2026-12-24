import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";

const HISTORY = "evals/memory-retrieval/history.jsonl";

const options = new Map(
  process.argv.slice(2).map((argument) => {
    const [key, value = "1"] = argument.replace(/^--/u, "").split("=");
    return [key, value];
  }),
);
for (const key of options.keys())
  if (
    ![
      "thresholds",
      "no-record",
      "model",
      "state-root",
      "artifact",
      "dataset",
      "query-chunks",
    ].includes(key)
  ) {
    console.error(`MEMORY_EVAL_UNKNOWN_OPTION：不认识的参数 --${key}`);
    process.exit(2);
  }

const DATASETS = {
  main: "evals/memory-retrieval/dataset.json",
  holdout: "evals/memory-retrieval/holdout.json",
  "long-mail": "evals/memory-retrieval/long-mail.json",
};
const dataset = DATASETS[options.get("dataset") ?? "main"];
if (!dataset) {
  console.error("MEMORY_EVAL_DATASET_UNKNOWN：--dataset 只能是 main、holdout 或 long-mail");
  process.exit(2);
}
if (!options.get("state-root") || !options.get("artifact")) {
  console.error(
    "MEMORY_EVAL_LOCAL_ARTIFACT_REQUIRED：本机模型要给 --state-root=<含 models/ 的目录> 和 --artifact=<清单 SHA-256>，不联网、不花钱。",
  );
  process.exit(2);
}
const output = path.resolve(
  ".ci-output/memory-retrieval",
  new Date().toISOString().replace(/[:.]/gu, "-"),
);
const result = spawnSync(
  "npx",
  [
    "vitest",
    "run",
    "--config",
    "vitest.workspace.ts",
    "--project",
    "qualification-memory-retrieval-live",
    "test/integration/memory-retrieval-eval/live.test.ts",
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      HIMAWARI_MEMORY_EVAL_LIVE: "1",
      HIMAWARI_MEMORY_EVAL_OUTPUT: output,
      HIMAWARI_MEMORY_EVAL_DATASET: dataset,
      HIMAWARI_MEMORY_EVAL_DATASET_NAME: options.get("dataset") ?? "main",
      ...(options.has("model") ? { HIMAWARI_MEMORY_EVAL_MODEL: options.get("model") } : {}),
      HIMAWARI_MEMORY_EVAL_STATE_ROOT: path.resolve(options.get("state-root")),
      HIMAWARI_MEMORY_EVAL_ARTIFACT: options.get("artifact"),
      ...(options.has("query-chunks")
        ? { HIMAWARI_MEMORY_EVAL_QUERY_CHUNKS: options.get("query-chunks") }
        : {}),
      ...(options.has("thresholds")
        ? { HIMAWARI_MEMORY_EVAL_THRESHOLDS: options.get("thresholds") }
        : {}),
    },
  },
);
const roundFile = path.join(output, "round.json");
if (!existsSync(roundFile)) process.exit(result.status ?? 1);
const round = JSON.parse(readFileSync(roundFile, "utf8"));
const previous = existsSync(HISTORY)
  ? readFileSync(HISTORY, "utf8")
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line))
      .findLast(
        (entry) =>
          entry.embeddingIdentity === round.embeddingIdentity &&
          entry.datasetSha256 === round.datasetSha256 &&
          (entry.queryChunks ?? false) === round.queryChunks &&
          entry.runs.some(({ production }) => production),
      )
  : undefined;
const percent = (value) => `${Math.round(value * 1000) / 10}%`;
for (const run of round.runs) {
  const metrics = run.metrics;
  console.log(
    `门槛 ${run.minimumSimilarity}${run.production ? "（生产）" : ""}：相关问题命中 ${percent(metrics.hitRate)}（直接 ${percent(metrics.directHitRate)}，需要联想 ${percent(metrics.inferentialHitRate)}），召回 ${percent(metrics.recall)}，带上的里面相关的 ${percent(metrics.precision)}，无关问题带出记忆 ${percent(metrics.unrelatedLeakRate)}（共 ${metrics.unrelatedMemoriesBrought} 条）`,
  );
}
const baseline = previous?.runs.find(({ production }) => production)?.metrics;
const current = round.runs.find(({ production }) => production)?.metrics;
if (baseline && current)
  console.log(
    `与上一次生产门槛对比（${previous.commit}）：命中 ${percent(baseline.hitRate)} → ${percent(current.hitRate)}，无关带出 ${percent(baseline.unrelatedLeakRate)} → ${percent(current.unrelatedLeakRate)}`,
  );
if (!previous)
  console.log(`历史里没有同一模型身份（${round.embeddingIdentity}）、同一题库的记录，不做对比。`);
console.log(
  `模型 ${round.model}（${round.embeddingIdentity}），每次计算中位数 ${Math.round(round.latencyMs.median ?? 0)} 毫秒，加载 ${round.loadMs ?? "-"} 毫秒，进程内存 ${round.rssMb} MB。`,
);
console.log(`本机算向量 ${round.usage.requests} 次，不花钱。过程记录：${output}`);
if (!options.has("no-record")) {
  const { questions: _questions, ...summary } = round;
  appendFileSync(HISTORY, `${JSON.stringify(summary)}\n`);
}
process.exit(result.status ?? 1);
