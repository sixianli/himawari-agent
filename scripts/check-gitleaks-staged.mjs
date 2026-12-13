import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureGitleaks } from "./check-gitleaks.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const exceptionPath = "ci/security-exceptions.json";

export function stagedScanArguments(root, reportPath) {
  return [
    "git",
    "--pre-commit",
    "--staged",
    "--config",
    join(root, "ci/rules/gitleaks.toml"),
    "--ignore-gitleaks-allow",
    "--no-banner",
    "--no-color",
    "--redact=0",
    "--report-format",
    "json",
    "--report-path",
    reportPath,
    root,
  ];
}

const identity = (id, path, digest) => JSON.stringify([id, path, digest]);

export function committedExceptions(root, run = spawnSync) {
  const revisions = ["HEAD"];
  if (run("git", ["rev-parse", "-q", "--verify", "MERGE_HEAD"], { cwd: root }).status === 0) {
    revisions.push("MERGE_HEAD");
  }
  const reviewed = new Set();
  for (const revision of revisions) {
    const shown = run("git", ["show", `${revision}:${exceptionPath}`], {
      cwd: root,
      encoding: "utf8",
    });
    if (shown.status !== 0) continue;
    for (const entry of JSON.parse(shown.stdout).exceptions ?? []) {
      if (entry.kind === "synthetic-secret" && /^[a-f0-9]{64}$/.test(entry.digest ?? "")) {
        reviewed.add(identity(entry.id, entry.path, entry.digest));
      }
    }
  }
  return reviewed;
}

export function stagedScan({ executable, root = repositoryRoot, run = spawnSync }) {
  const scratch = mkdtempSync(join(tmpdir(), "himawari-gitleaks-staged-"));
  try {
    const reportPath = join(scratch, "report.json");
    const result = run(executable, stagedScanArguments(root, reportPath), {
      cwd: root,
      encoding: "utf8",
    });
    if (result.status === 0) return { status: "passed", output: "" };
    if (result.status !== 1 || !existsSync(reportPath)) {
      return { status: "failed", output: result.stderr ?? "" };
    }
    const reviewed = committedExceptions(root, run);
    const blocking = JSON.parse(readFileSync(reportPath, "utf8")).filter(
      (finding) =>
        !reviewed.has(
          identity(
            finding.RuleID,
            finding.File,
            createHash("sha256").update(finding.Secret).digest("hex"),
          ),
        ),
    );
    if (blocking.length === 0) return { status: "passed", output: "" };
    return {
      status: "failed",
      output: blocking
        .map(
          (finding) =>
            `GITLEAKS_STAGED_FINDING ${finding.RuleID} ${finding.File}:${finding.StartLine}\n`,
        )
        .join(""),
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function main() {
  const executable = await ensureGitleaks();
  const result = stagedScan({ executable });
  if (result.status === "passed") return 0;
  process.stderr.write(result.output);
  process.stderr.write(
    "GITLEAKS_STAGED_FAILED 暂存的改动里有 gitleaks 会拦的内容，提交进历史后改不掉，CI 的 security 和 main 上的 Main confirmation 都会红。已提交的 ci/security-exceptions.json 里登记过的同一规则、同一文件、同一个值会放行；误报：在 ci/rules/gitleaks.toml 按路径加窄的白名单；真密钥：从暂存里删掉并作废它。\n",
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
