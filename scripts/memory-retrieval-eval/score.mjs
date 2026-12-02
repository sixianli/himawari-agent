import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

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
    "integration",
    "test/integration/memory-retrieval-eval/gate.test.ts",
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
let printed = 0;
for (const name of ["main", "holdout", "long-mail"]) {
  const file = path.join(output, `${name}.json`);
  if (!existsSync(file)) continue;
  process.stdout.write(readFileSync(file, "utf8"));
  printed += 1;
}
rmSync(output, { recursive: true, force: true });
if (printed === 0) {
  console.error("MEMORY_SCORE_NO_RESULT：评测没有产出成绩，看上面 vitest 的输出");
  process.exit(result.status || 1);
}
process.exit(result.status ?? 1);
