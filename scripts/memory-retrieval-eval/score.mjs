import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { questionFile, questionSha256, RESULT_SCHEMA } from "../evals/suites.mjs";

const options = new Map(
  process.argv.slice(2).map((argument) => {
    const [key, value = "1"] = argument.replace(/^--/u, "").split("=");
    return [key, value];
  }),
);
for (const key of options.keys())
  if (!["repo", "state-root"].includes(key)) {
    console.error(`MEMORY_SCORE_UNKNOWN_OPTION：不认识的参数 --${key}`);
    process.exit(2);
  }

const repo = path.resolve(options.get("repo") ?? ".");
const stateRoot = path.resolve(
  options.get("state-root") ?? path.join(repo, ".ci-output/embedding-state"),
);
const output = mkdtempSync(path.join(tmpdir(), "himawari-memory-score-"));
const result = spawnSync(
  "npx",
  [
    "vitest",
    "run",
    "--config",
    "vitest.workspace.ts",
    "--project",
    "tooling",
    "test/tooling/memory-retrieval-gate.test.ts",
  ],
  {
    cwd: repo,
    stdio: ["ignore", 2, 2],
    env: {
      ...process.env,
      HIMAWARI_MEMORY_GATE_STATE_ROOT: stateRoot,
      HIMAWARI_MEMORY_GATE_OUTPUT: output,
    },
  },
);
function datasetsBySha256() {
  const manifest = JSON.parse(
    readFileSync(path.join(repo, "evals/memory-retrieval/suite.json"), "utf8"),
  );
  const found = new Map();
  for (const source of manifest.questions) {
    const file = questionFile(source);
    const raw = readFileSync(path.join(repo, file));
    found.set(createHash("sha256").update(raw).digest("hex"), { file, dataset: JSON.parse(raw) });
  }
  return found;
}

function questionResults(round, datasets) {
  const found = datasets.get(round.datasetSha256);
  if (!found) {
    console.error(
      `MEMORY_SCORE_DATASET_UNKNOWN：${round.dataset} 的题文件不在 suite.json 的 questions 里`,
    );
    process.exit(2);
  }
  const queries = new Map(found.dataset.queries.map((query) => [query.id, query]));
  return round.questions.map((question) => ({
    id: `${found.file}#${question.id}`,
    sha256: questionSha256(queries.get(question.id)),
    ok: question.hit === null ? question.returned.length === 0 : question.hit,
  }));
}

let printed = 0;
const rounds = [];
for (const name of ["main", "holdout", "long-mail"]) {
  const file = path.join(output, `${name}.json`);
  if (!existsSync(file)) continue;
  const text = readFileSync(file, "utf8");
  process.stdout.write(text);
  rounds.push(JSON.parse(text));
  printed += 1;
}
if (process.env.EVAL_RESULT && rounds.length > 0) {
  const datasets = datasetsBySha256();
  const questions = rounds.flatMap((round) => questionResults(round, datasets));
  const relevant = rounds.flatMap((round) => round.questions.filter(({ hit }) => hit !== null));
  const hits = relevant.filter(({ hit }) => hit).length;
  writeFileSync(
    process.env.EVAL_RESULT,
    `${JSON.stringify({
      schema: RESULT_SCHEMA,
      metric: {
        name: "命中率",
        value: relevant.length === 0 ? 0 : Math.round((hits / relevant.length) * 10_000) / 10_000,
        higherIsBetter: true,
      },
      questions,
    })}\n`,
  );
}
rmSync(output, { recursive: true, force: true });
if (printed === 0) {
  console.error("MEMORY_SCORE_NO_RESULT：评测没有产出成绩，看上面 vitest 的输出");
  process.exit(result.status || 1);
}
process.exit(result.status ?? 1);
