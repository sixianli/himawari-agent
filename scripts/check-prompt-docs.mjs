import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const vitest = path.join(root, "node_modules", "vitest", "vitest.mjs");
if (!existsSync(vitest)) {
  console.error(
    `PROMPT_DOCS_CHECK_UNAVAILABLE 找不到 ${path.relative(root, vitest)}，先运行 npm ci`,
  );
  process.exit(1);
}
const result = spawnSync(
  process.execPath,
  [
    vitest,
    "run",
    "--config",
    "vitest.workspace.ts",
    "--project",
    "node-services",
    "apps/agent-service/test/prompt-docs.unit.test.ts",
  ],
  { cwd: root, stdio: "inherit", env: { ...process.env, PROMPT_DOCS_WRITE: "" } },
);
if (result.error) console.error(`PROMPT_DOCS_CHECK_UNAVAILABLE ${result.error.message}`);
process.exit(result.status ?? 1);
