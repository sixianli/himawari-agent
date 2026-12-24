import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { findInRepository, SCANNED_DIRECTORIES } from "./check-expensive-models.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OWN_FILES = new Set(["scripts/check-no-vercel.mjs", "test/tooling/no-vercel.test.mjs"]);
const RECORDED_RESULTS = /^evals\/[^/]+\/.+\.jsonl?$/u;
export const VERCEL_PATTERNS = Object.freeze([
  /\bvercel\.(?:sh|com|ai)\b/giu,
  /\bvercel[-_]ai[-_]gateway/giu,
  /\bAI_GATEWAY_(?:API_KEY|BASE_URL|URL)\b/gu,
  /@ai-sdk\/gateway\b/gu,
]);

export function findVercel({ root = repositoryRoot } = {}) {
  return findInRepository({
    root,
    directories: [...SCANNED_DIRECTORIES, ".github"],
    patterns: VERCEL_PATTERNS,
    skip: (file) => OWN_FILES.has(file) || RECORDED_RESULTS.test(file),
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { files, findings } = findVercel();
  for (const { file, line, found } of findings)
    process.stderr.write(`VERCEL_FORBIDDEN ${file}:${line} ${found}\n`);
  if (findings.length > 0)
    process.stderr.write(
      "模型调用不再经过 Vercel（ADR 0403，Andy 2026-12-23）。判断走公用件 JudgmentPort，配置写在 runPolicy.judgments；考试走 EVAL_BASE_URL、EVAL_API_KEY、EVAL_MODEL。\n",
    );
  process.stdout.write(
    `NO_VERCEL ${findings.length === 0 ? "passed" : "failed"} files=${files} findings=${findings.length}\n`,
  );
  process.exitCode = findings.length === 0 ? 0 : 1;
}
