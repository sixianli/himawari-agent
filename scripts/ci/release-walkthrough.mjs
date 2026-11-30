import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { existingInside, fileSha256, parseArguments, readJson } from "./contracts.mjs";

export const REQUIRED_SCENARIOS = Object.freeze([
  "accept-homepage",
  "accept-search-approval",
  "accept-search-toggle",
  "accept-news-search",
  "accept-long-answer",
  "accept-run-command",
  "accept-unrelated-no-memory",
  "accept-model-switch",
  "accept-conversation-search",
  "accept-reminders-page",
  "accept-files-page",
  "accept-slow-memory-search",
  "accept-file-writing-progress",
  "accept-progress-without-state",
  "accept-memory-page",
  "accept-memory-export",
  "accept-export-requires-login",
  "accept-phone-layout",
  "accept-phone-send",
  "accept-after-restart",
]);

export const ANSWER_MS_LIMITS = Object.freeze({
  "accept-unrelated-no-memory": 4000,
  "accept-run-command": 12000,
});

export function acceptanceProblems(record, artifactSha256) {
  const found = [];
  if (record?.schema !== "himawari-browser-acceptance.v1")
    found.push(`WALKTHROUGH_SCHEMA ${record?.schema}`);
  if (record?.artifactSha256 !== artifactSha256)
    found.push(
      `WALKTHROUGH_OTHER_ARTIFACT walked=${record?.artifactSha256} built=${artifactSha256}`,
    );
  const statuses = new Map();
  const timings = new Map();
  for (const result of Array.isArray(record?.results) ? record.results : []) {
    statuses.set(result.scenario, [...(statuses.get(result.scenario) ?? []), result.status]);
    timings.set(result.scenario, result.answerMs);
  }
  for (const scenario of REQUIRED_SCENARIOS)
    if (JSON.stringify(statuses.get(scenario)) !== JSON.stringify(["passed"]))
      found.push(
        `WALKTHROUGH_NOT_PASSED ${scenario} ${JSON.stringify(statuses.get(scenario) ?? null)}`,
      );
  for (const [scenario, limit] of Object.entries(ANSWER_MS_LIMITS)) {
    const answerMs = timings.get(scenario);
    if (typeof answerMs !== "number" || !Number.isFinite(answerMs))
      found.push(`WALKTHROUGH_UNTIMED ${scenario}`);
    else if (answerMs > limit)
      found.push(`WALKTHROUGH_TOO_SLOW ${scenario} answerMs=${answerMs} limit=${limit}`);
  }
  return found;
}

export function builtArtifact(buildDirectory) {
  const result = readJson(path.join(buildDirectory, "result.json"));
  if (result.checkId !== "build" || result.status !== "passed" || result.artifacts?.length !== 1)
    throw new Error("WALKTHROUGH_BUILD_NOT_PASSED");
  return existingInside(buildDirectory, result.artifacts[0].path);
}

function main(argv = process.argv.slice(2)) {
  const args = parseArguments(argv, ["--build", "--output", "--node"]);
  for (const key of ["--build", "--output", "--node"])
    if (!args[key]) throw new Error(`Missing argument: ${key}`);
  const build = path.resolve(args["--build"]);
  const output = path.resolve(args["--output"]);
  mkdirSync(output, { recursive: true });
  const artifact = builtArtifact(build);
  const report = path.join(output, "vitest.json");
  const run = spawnSync(
    args["--node"],
    [
      "node_modules/vitest/vitest.mjs",
      "run",
      "--config",
      "vitest.workspace.ts",
      "--project",
      "qualification-product-path",
      "test/integration/product-path-browser.test.ts",
      "-t",
      "release acceptance in a real browser",
      "--retry",
      "0",
      "--reporter=default",
      "--reporter=json",
      `--outputFile=${report}`,
    ],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        HIMAWARI_PRODUCT_PATH_E2E: "1",
        HIMAWARI_PRODUCT_PATH_BROWSER_CHANNEL: "chromium",
        HIMAWARI_PRODUCT_PATH_OUTPUT: path.join(output, "product-path"),
        HIMAWARI_TEST_ARTIFACT: artifact,
        HIMAWARI_TEST_CONTEXT: path.join(build, "context.json"),
      },
    },
  );
  const problems = [];
  if (run.status !== 0) problems.push(`WALKTHROUGH_VITEST_EXIT ${run.status ?? run.signal}`);
  if (!existsSync(report)) problems.push("WALKTHROUGH_NO_TEST_REPORT");
  else if (!(readJson(report).numPassedTests >= 1)) problems.push("WALKTHROUGH_NOTHING_RAN");
  const acceptance = path.join(output, "product-path", "browser-acceptance.json");
  if (!existsSync(acceptance)) problems.push("WALKTHROUGH_NO_ACCEPTANCE_RECORD");
  else problems.push(...acceptanceProblems(readJson(acceptance), fileSha256(artifact)));
  for (const problem of problems) process.stdout.write(`${problem}\n`);
  process.stdout.write(`RELEASE_WALKTHROUGH ${problems.length ? "failed" : "passed"}\n`);
  process.exitCode = problems.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main();
