import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureGitleaks } from "./check-gitleaks.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function stagedScanArguments(root) {
  return [
    "git",
    "--pre-commit",
    "--staged",
    "--config",
    join(root, "ci/rules/gitleaks.toml"),
    "--ignore-gitleaks-allow",
    "--no-banner",
    "--no-color",
    "--redact",
    root,
  ];
}

export function stagedScan({ executable, root = repositoryRoot, run = spawnSync }) {
  const result = run(executable, stagedScanArguments(root), { cwd: root, encoding: "utf8" });
  if (result.status === 0) return { status: "passed", output: "" };
  return { status: "failed", output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

async function main() {
  const executable = await ensureGitleaks();
  const result = stagedScan({ executable });
  if (result.status === "passed") return 0;
  process.stderr.write(result.output);
  process.stderr.write(
    "GITLEAKS_STAGED_FAILED 暂存的改动里有 gitleaks 会拦的内容，提交进历史后改不掉，CI 的 security 和 main 上的 Main confirmation 都会红。误报：在 ci/rules/gitleaks.toml 按路径加窄的白名单；真密钥：从暂存里删掉并作废它。\n",
  );
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`GITLEAKS_STAGED_ERROR ${error.message}\n`);
      process.exitCode = 2;
    },
  );
}
