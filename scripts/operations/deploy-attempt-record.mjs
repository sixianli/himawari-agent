import { readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const DEPLOY_ATTEMPT_SCHEMA = "himawari-deploy-attempt.v1";
const COMMIT = "[0-9a-f]{40}";
const CODE = /^[A-Za-z0-9_-]{1,64}$/u;
const PRODUCTION_LEFT_AS_IT_WAS = new Set([
  "stopped-before-service-stop",
  "preflight-failed",
  "target-paths-left",
  "already-running",
  "invalid-on-failure",
  "inconsistent",
  "not-generated",
  "old-scripts",
  "invalid-from-step",
  "options-conflict",
]);

function last(log, pattern) {
  const found = [...log.matchAll(new RegExp(pattern, "gmu"))];
  return found.length ? found[found.length - 1] : undefined;
}

function code(value, fallback) {
  return typeof value === "string" && CODE.test(value) ? value : fallback;
}

function deployResult(log) {
  const line = last(log, "^DEPLOY_RESULT (\\{.*\\})$");
  if (!line) return undefined;
  try {
    const parsed = JSON.parse(line[1]);
    return typeof parsed.result === "string" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function failure(log) {
  const result = deployResult(log);
  if (result) {
    const step = code(result.stoppedAt, null) ?? code(result.result, "UNKNOWN");
    if (result.result === "recovered") return { reason: step, production: "restored" };
    if (PRODUCTION_LEFT_AS_IT_WAS.has(result.result))
      return { reason: step, production: "unchanged" };
    if (result.result === "passed" && last(log, "^CI_DEPLOY_NOT_READY"))
      return { reason: "NOT_READY", production: "unknown" };
    return { reason: step, production: "unknown" };
  }
  const refused = last(log, "^(?:CI_DEPLOY_REFUSED|DEPLOY_ENTRY_REFUSED) ([A-Z0-9_]+):");
  if (refused) return { reason: code(refused[1], "UNKNOWN"), production: "unchanged" };
  return { reason: "UNKNOWN", production: "unchanged" };
}

function outcome(run, log) {
  if (last(log, `^CI_DEPLOY_READY ${COMMIT}$`))
    return { outcome: "deployed", reason: null, production: "changed" };
  const skipped = last(log, "^CI_DEPLOY_SKIPPED ([a-z-]+)$");
  if (skipped)
    return { outcome: "skipped", reason: code(skipped[1], "UNKNOWN"), production: "unchanged" };
  if (run.conclusion === "failure" || run.conclusion === "timed_out")
    return { outcome: "failed", ...failure(log) };
  return { outcome: "skipped", reason: "not-attempted", production: "unchanged" };
}

export function attemptRecord({ run, log = "" }) {
  const text = log.replace(/\r/gu, "");
  const target =
    last(text, `^CI_DEPLOY_READY (${COMMIT})$`) ?? last(text, `^CI_DEPLOY_PREPARE (${COMMIT})$`);
  const running = last(text, `^CI_DEPLOY_RUNNING (${COMMIT})$`);
  return {
    schema: DEPLOY_ATTEMPT_SCHEMA,
    run: String(run.id),
    attempt: Number(run.run_attempt ?? 1),
    trigger: run.event === "workflow_dispatch" ? "manual" : "merge",
    startedAt: run.run_started_at,
    finishedAt: run.updated_at,
    conclusion: code(run.conclusion, "unknown"),
    commit: target ? target[1] : null,
    running: running ? running[1] : null,
    ...outcome(run, text),
  };
}

function main() {
  const [runFile, logFile] = process.argv.slice(2);
  if (!runFile)
    throw new Error("DEPLOY_ATTEMPT_USAGE node deploy-attempt-record.mjs <run.json> [deploy.log]");
  const run = JSON.parse(readFileSync(runFile, "utf8"));
  let log = "";
  if (logFile) {
    try {
      log = readFileSync(logFile, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  console.log(JSON.stringify(attemptRecord({ run, log })));
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
