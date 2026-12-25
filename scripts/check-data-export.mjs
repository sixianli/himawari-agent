import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  DATA_EXPORT_TESTS,
  failureLine,
  filesThatMigrateFromScratch,
} from "./data-export-tests.mjs";

const TAG = "[P1-6]";
const REQUIRED = 132;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const slow = filesThatMigrateFromScratch((file) => readFileSync(path.join(root, file), "utf8"));
for (const file of slow)
  console.error(
    `DATA_EXPORT_MIGRATES_PER_TEST ${file} 每条用例都从空库跑全部迁移，机器忙时会超过时限；改用 @himawari-agent/persistence-sqlite/test-support 的 copyMigratedDatabase`,
  );
if (slow.length > 0) process.exit(1);
const directory = mkdtempSync(path.join(tmpdir(), "himawari-data-export-"));
const report = path.join(directory, "report.json");
try {
  const run = spawnSync(
    process.execPath,
    [
      path.join(root, "node_modules", "vitest", "vitest.mjs"),
      "run",
      "--config",
      "vitest.workspace.ts",
      "--project",
      "integration",
      ...DATA_EXPORT_TESTS,
      "-t",
      "\\[P1-6\\]",
      "--reporter=json",
      `--outputFile=${report}`,
    ],
    { cwd: root, stdio: ["ignore", "ignore", "inherit"] },
  );
  if (run.error) console.error(`DATA_EXPORT_VITEST_NOT_STARTED ${run.error.message}`);
  const results = existsSync(report)
    ? JSON.parse(readFileSync(report, "utf8"))
    : { testResults: [] };
  const tagged = results.testResults.flatMap((file) =>
    file.assertionResults.filter((test) => test.fullName.includes(TAG)),
  );
  const passed = tagged.filter((test) => test.status === "passed");
  const failed = tagged.filter((test) => test.status === "failed");
  for (const test of failed) console.error(failureLine(test));
  if (passed.length < REQUIRED)
    console.error(
      `DATA_EXPORT_TESTS_MISSING 需要至少 ${REQUIRED} 条 ${TAG} 测试通过，实际 ${passed.length} 条`,
    );
  const ok = run.status === 0 && failed.length === 0 && passed.length >= REQUIRED;
  console.log(`DATA_EXPORT ${ok ? "passed" : "failed"} (${passed.length} 条通过)`);
  process.exitCode = ok ? 0 : 1;
} finally {
  rmSync(directory, { recursive: true, force: true });
}
