import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { build } from "./build.mjs";
import { resolvePolicySource } from "./check-policy.mjs";
import { runSecurityChecks } from "./check-security.mjs";
import { createContext, outputPath, verifyContext } from "./context.mjs";
import {
  contextIdentity,
  existingInside,
  fileSha256,
  identityDiffers,
  parseArguments,
  readJson,
  repositoryRoot,
  validateRecord,
} from "./contracts.mjs";
import { prepareCoverageComparison, retainComparisonEvidence } from "./coverage-comparison.mjs";
import { coverageProjects, strategyDigest, validateCoveragePolicy } from "./coverage-model.mjs";
import { execute, sumCounts, vitestCounts } from "./execute.mjs";
import { startHostLoad } from "./host-load.mjs";
import { isolatedEnvironment, verifyInstalledTools } from "./install-tools.mjs";
import { signalTraceVariable } from "./kernel-evidence.mjs";
import { artifactPlatformKey, hostArch, hostOs } from "./platforms.mjs";
import { observeResources } from "./resources.mjs";
import { redactText } from "./security-redaction.mjs";
import { runTests } from "./test.mjs";
import { testWorkerCount } from "./test-concurrency.mjs";
import { planTestScope, zeroCounts } from "./test-scope.mjs";
import { readDurations } from "./test-shards.mjs";
import { cacheEnvironment } from "./verified-download.mjs";
import { verifyArtifact } from "./verify-artifact.mjs";
import { unhandledErrorsReporter } from "./vitest-exit-summary.mjs";

export const passedThroughEnvironment = [
  "HIMAWARI_TEST_TEMP_ROOT",
  signalTraceVariable,
  "GITHUB_ACTIONS",
  "GITHUB_EVENT_NAME",
  "GITHUB_EVENT_PATH",
  "GITHUB_SHA",
  "GITHUB_REPOSITORY",
  "GITHUB_RUN_ID",
  "GITHUB_RUN_ATTEMPT",
];

const json = (filename, value) =>
  writeFileSync(filename, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
const emptyCounts = () => ({ files: 0, executed: 0, passed: 0, failed: 0, skipped: 0 });

export function localBuildMember(check, key) {
  if (check.id !== "build" || key !== "linux-arm64") return undefined;
  const base = check.members.find((entry) => entry.os === "linux");
  return base && { ...base, key, arch: "arm64", runner: "local" };
}

export function selectCheck(policy, id, key, { local = false } = {}) {
  const check = policy.checks.find((entry) => entry.id === id && entry.id !== "required");
  if (!check) throw new Error(`CI_CHECK_UNSUPPORTED:${id}`);
  const member =
    check.members.find((entry) => entry.key === (key ?? "default")) ??
    (local ? localBuildMember(check, key) : undefined);
  if (!member) throw new Error(`CI_MATRIX_UNSUPPORTED:${id}/${key}`);
  return { check, member };
}

export function reportEntry(filename, kind, output) {
  const target = realpathSync(filename);
  const relative = path.relative(realpathSync(output), target);
  if (
    !relative ||
    relative.startsWith("..") ||
    path.isAbsolute(relative) ||
    !statSync(target).isFile()
  )
    throw new Error("CI_REPORT_OUTSIDE_CHECK_DIRECTORY");
  return {
    path: relative.split(path.sep).join("/"),
    kind,
    sha256: fileSha256(target),
    bytes: statSync(target).size,
  };
}

export const memberRunsOnHost = (member, platform = hostOs(), arch = hostArch()) =>
  member.os === platform && [member.arch, member.alternateArch].includes(arch);

export async function runCheck({
  root = repositoryRoot,
  checkId,
  matrixKey,
  output,
  toolsDirectory,
  context,
  artifact,
  baselineCandidate,
  coverage,
  comparison,
  durations,
  hosted = process.env.GITHUB_ACTIONS === "true",
  planScope = planTestScope,
}) {
  if (coverage !== undefined && (checkId !== "tests" || coverage !== "measure"))
    throw new Error("CI_COVERAGE_OPTION_INVALID");
  if (
    baselineCandidate !== undefined &&
    (checkId !== "tests" || baselineCandidate !== "initial-only")
  )
    throw new Error("CI_INITIAL_BASELINE_CANDIDATE_OPTION_INVALID");
  if (["build", "tests"].includes(checkId)) artifactPlatformKey();
  const directory = outputPath(output, root);
  const source = resolvePolicySource({ root, base: context.baseSha });
  if (!source.policy.events.includes(context.event)) throw new Error("CI_EVENT_UNSUPPORTED");
  const { check, member } = selectCheck(source.policy, checkId, matrixKey, {
    local: !hosted,
  });
  if (existsSync(directory)) throw new Error("CI_OUTPUT_ALREADY_EXISTS");
  if (artifact && (!existsSync(artifact) || !statSync(artifact).isFile()))
    throw new Error("CI_ARTIFACT_INVALID");
  if (checkId === "tests" && !artifact) throw new Error("CI_ARTIFACT_REQUIRED");
  mkdirSync(directory, { recursive: true });
  json(path.join(directory, "context.json"), context);
  const started = performance.now();
  const result = {
    schemaVersion: 1,
    checkId,
    matrixKey: member.key,
    ...contextIdentity(context),
    toolchain: {
      node: process.versions.node,
      npm: "unavailable",
      os: hostOs(),
      arch: hostArch(),
      abi: process.versions.modules,
      runnerImage: process.env.ImageVersion ?? "local",
    },
    status: "infrastructure_failed",
    exitCode: 1,
    durationMs: 0,
    retryCount: 0,
    counts: emptyCounts(),
    projects: [],
    reports: [],
    artifacts: [],
  };
  const details = {
    commands: [],
    failures: [],
    scope: hosted ? "hosted-policy-member" : "local-platform-evidence",
  };
  const files = [];
  let baselineCandidatePath;
  const comparisonDirectories = [];
  const temporaryDirectory = mkdtempSync(`${testTemporaryRoot()}/hci-`);
  const resourceObserver = await observeResources({ root, toolsDirectory, temporaryDirectory });
  try {
    if (hosted && !memberRunsOnHost(member)) throw new Error("CI_RUNNER_PLATFORM_MISMATCH");
    const installation = await verifyInstalledTools({ directory: toolsDirectory, root });
    const tools = installation.executables;
    const env = {
      ...isolatedEnvironment(
        path.join(directory, "environment"),
        path.join(toolsDirectory, "bin"),
        { temporaryDirectory },
      ),
      ...Object.fromEntries(
        passedThroughEnvironment
          .filter((key) => process.env[key] !== undefined)
          .map((key) => [key, process.env[key]]),
      ),
      ...cacheEnvironment(process.env),
      HIMAWARI_CI_PYTHON: tools.python,
      HIMAWARI_CI_NPM: tools.npmCli,
      PLAYWRIGHT_BROWSERS_PATH:
        process.env.PLAYWRIGHT_BROWSERS_PATH ?? path.join(root, ".ci-output", "browsers"),
    };
    const version = execFileSync(tools.node, [tools.npmCli, "--version"], {
      env,
      encoding: "utf8",
    }).trim();
    if (
      process.versions.node !== member.node ||
      installation.node !== member.node ||
      version !== readJson(path.join(root, "ci/toolchain-lock.json")).npm.version
    )
      throw new Error("CI_EXECUTING_TOOLCHAIN_MISMATCH");
    result.toolchain.npm = version;
    const command = async (name, executable, args, options = {}) => {
      const log = path.join(directory, `${name}.log`);
      const remaining = check.timeoutMinutes * 60_000 - (performance.now() - started);
      if (remaining <= 0) throw new Error("CI_CHECK_TIMEOUT");
      const outcome = await execute(executable, args, {
        cwd: options.cwd ?? root,
        env: options.env ?? env,
        log,
        timeoutMs: remaining,
      });
      files.push({ path: log, kind: "diagnostic" });
      details.commands.push({ name, ...outcome });
      if (outcome.exitCode !== 0) {
        result.status = outcome.error || outcome.termination ? "infrastructure_failed" : "failed";
        result.exitCode = outcome.exitCode;
        throw new Error(`CI_COMMAND_FAILED:${name}`);
      }
      return outcome;
    };
    const reportedTestCommand = async (name, args, scope, collect) => {
      let commandError;
      try {
        await command(name, tools.node, args);
      } catch (error) {
        commandError = error;
      }
      try {
        collect();
      } catch (error) {
        if (!commandError) throw error;
        details.failures.push(`CI_TEST_REPORT_INVALID:${scope}:${redactText(error.message)}`);
      }
      if (commandError) throw commandError;
    };
    const relatedScope = (projects) => {
      const plan = planScope({ root, context, projects });
      details.testScope = plan.reason;
      if (plan.related.size) result.relatedProjects = [...plan.related.keys()];
      return plan.related;
    };
    const vitest = async (projects, related = new Map()) => {
      for (const id of projects) {
        const selected = related.get(id);
        if (selected?.length === 0) {
          result.projects.push({ id, counts: zeroCounts() });
          result.counts = sumCounts(result.projects);
          continue;
        }
        const filename = path.join(directory, `${id}.json`);
        const junit = path.join(directory, `${id}.xml`);
        const args = [
          path.join(root, "node_modules/vitest/vitest.mjs"),
          "run",
          "--config",
          "vitest.workspace.ts",
          "--project",
          id,
          "--maxWorkers",
          String(testWorkerCount(source.policy.testProjects.find((project) => project.id === id))),
          "--reporter=json",
          "--reporter=junit",
          `--reporter=${unhandledErrorsReporter}`,
          `--outputFile.json=${filename}`,
          `--outputFile.junit=${junit}`,
          ...(selected ?? []),
        ];
        files.push({ path: filename, kind: "json" }, { path: junit, kind: "junit" });
        let counts;
        await reportedTestCommand(`vitest-${id}`, args, id, () => {
          counts = vitestCounts(readJson(filename));
          result.projects.push({ id, counts });
          result.counts = sumCounts(result.projects);
        });
        if (counts.failed || counts.skipped) throw new Error(`CI_TEST_INCOMPLETE:${id}`);
      }
      result.counts = sumCounts(result.projects);
    };
    if (checkId === "policy") {
      await command("policy", tools.node, [
        "scripts/ci/check-policy.mjs",
        "--base",
        context.baseSha,
        "--part",
        "workflows",
      ]);
      await command("toolchain", tools.node, ["scripts/ci/install-tools.mjs", "--check"]);
      if (check.projects.length) await vitest(check.projects);
      else result.counts = { files: 2, executed: 2, passed: 2, failed: 0, skipped: 0 };
    } else if (checkId === "tooling") {
      await command("policy-tests", tools.node, [
        "scripts/ci/check-policy.mjs",
        "--base",
        context.baseSha,
        "--part",
        "tests",
      ]);
      await vitest(check.projects, relatedScope(check.projects));
    } else if (checkId === "static") {
      await command("check", tools.node, [tools.npmCli, "run", "check"]);
      await command("actionlint", tools.actionlint, [
        "-shellcheck=",
        ".github/workflows/ci.yml",
        ".github/workflows/quality.yml",
        ".github/workflows/deploy-production.yml",
        ".github/workflows/merge-queue.yml",
        ".github/workflows/pr-closed.yml",
        ".github/workflows/apple.yml",
        ".github/workflows/ci-cache.yml",
        ".github/workflows/docs-drift.yml",
        ".github/workflows/real-sites.yml",
      ]);
      await command("diff", "git", ["diff", "--check"]);
      result.counts = { files: 3, executed: 3, passed: 3, failed: 0, skipped: 0 };
    } else if (checkId === "security") {
      const security = await runSecurityChecks({
        root,
        toolsDirectory,
        outputDirectory: path.join(directory, "security"),
        context,
      });
      files.push({ path: security.reportPath, kind: "json" });
      result.retryCount = security.retryCount;
      result.counts = {
        files: security.scannedCount,
        executed: security.checks.length,
        passed: security.checks.filter((entry) => entry.status === "passed").length,
        failed: security.checks.filter((entry) => entry.status !== "passed").length,
        skipped: 0,
      };
      for (const entry of security.checks)
        if (entry.status !== "passed") {
          process.stdout.write(
            redactText(
              `security scan ${entry.id}: ${entry.status}${/^[A-Z_]+$/.test(entry.error ?? "") ? ` ${entry.error}` : ""}\n`,
            ),
          );
          for (const finding of entry.blocking ?? [])
            process.stdout.write(
              redactText(
                `security finding ${entry.id} ${finding.id} ${finding.path}${finding.line ? `:${finding.line}` : ""}${finding.scope ? ` ${finding.scope}` : ""}${finding.commit ? ` ${finding.commit.slice(0, 12)}` : ""}\n`,
              ),
            );
        }
      if (security.status !== "passed") {
        result.status = security.status;
        throw new Error("CI_SECURITY_FAILED");
      }
    } else if (checkId === "tests") {
      await verifyArtifact({ archive: artifact, root, context, python: tools.python });
      const retained = path.join(directory, path.basename(artifact));
      copyFileSync(artifact, retained);
      if (fileSha256(retained) !== fileSha256(artifact))
        throw new Error("CI_TESTS_ARTIFACT_COPY_CHANGED");
      const entry = reportEntry(retained, "artifact", directory);
      files.push({ path: retained, kind: "artifact" });
      result.artifacts.push({
        role: "consumed",
        platform: artifactPlatformKey(),
        path: entry.path,
        sha256: entry.sha256,
      });
      env.HIMAWARI_TEST_ARTIFACT = retained;
      env.HIMAWARI_TEST_CONTEXT = path.join(directory, "context.json");
      const coverageDirectory = path.join(directory, "coverage");
      const filename = path.join(directory, "tests.json");
      const snapshot = path.join(directory, "source-snapshot.json");
      const coverageReport = path.join(directory, "coverage-check.json");
      const candidate =
        baselineCandidate === "initial-only" && source.initialization
          ? path.join(directory, "initial-coverage-baseline.json")
          : undefined;
      baselineCandidatePath = candidate;
      const measure = coverage === "measure" || candidate !== undefined;
      if (measure)
        files.push(
          { path: filename, kind: "json" },
          { path: snapshot, kind: "json" },
          { path: coverageReport, kind: "json" },
          { path: path.join(coverageDirectory, "coverage-final.json"), kind: "json" },
          { path: path.join(coverageDirectory, "lcov.info"), kind: "lcov" },
        );
      if (measure)
        await command("coverage-snapshot", tools.node, [
          "scripts/ci/check-coverage.mjs",
          "--mode",
          "snapshot",
          "--source-state",
          hosted ? "commit" : "working-tree",
          "--context",
          path.join(directory, "context.json"),
          "--output",
          snapshot,
        ]);
      const measuredProjects = measure ? coverageProjects : [];
      const plainProjects = (measure ? check.projects : (member.projects ?? check.projects)).filter(
        (id) => !measuredProjects.includes(id),
      );
      const related = measure ? new Map() : relatedScope(plainProjects);
      let measuredCounts;
      const collectCoverage = async () => {
        await reportedTestCommand(
          "coverage",
          [
            path.join(root, "node_modules/vitest/vitest.mjs"),
            "run",
            "--config",
            "vitest.workspace.ts",
            ...measuredProjects.flatMap((id) => ["--project", id]),
            "--maxWorkers",
            "2",
            "--coverage",
            "--coverage.reportsDirectory",
            coverageDirectory,
            "--reporter=json",
            `--reporter=${unhandledErrorsReporter}`,
            `--outputFile=${filename}`,
          ],
          "coverage",
          () => {
            const testReport = readJson(filename);
            measuredCounts = vitestCounts(testReport);
            for (const id of measuredProjects.filter((entry) => check.projects.includes(entry))) {
              const project = source.policy.testProjects.find((entry) => entry.id === id);
              const subset = testReport.testResults.filter((entry) => {
                const name = path.relative(root, entry.name).split(path.sep).join("/");
                return (
                  project.include.some((glob) => path.matchesGlob(name, glob)) &&
                  !project.exclude.some((glob) => path.matchesGlob(name, glob))
                );
              });
              if (!subset.length) throw new Error(`CI_COVERAGE_PROJECT_UNIDENTIFIED:${id}`);
              const success = subset.every((entry) =>
                entry.assertionResults.every((assertion) => assertion.status === "passed"),
              );
              result.projects.push({ id, counts: vitestCounts({ success, testResults: subset }) });
            }
            result.counts = sumCounts(result.projects);
          },
        );
        if (!measuredCounts || measuredCounts.failed || measuredCounts.skipped)
          throw new Error("CI_TEST_INCOMPLETE:coverage");
      };
      const compareCoverage = async () => {
        if (
          !comparison &&
          source.coverage &&
          strategyDigest(source.coverage) !==
            strategyDigest(readJson(path.join(root, "ci/coverage-policy.json")))
        ) {
          const prepared = await prepareCoverageComparison({
            root,
            context,
            policy: readJson(path.join(root, "ci/coverage-policy.json")),
            acceptedPolicy: source.coverage,
            tools,
            toolsDirectory,
            env,
            output: directory,
            command,
            own: (owned) => comparisonDirectories.push(owned),
          });
          comparison = prepared.filename;
          files.push({ path: comparison, kind: "json" });
        }
      };
      const runPlainProjects = async () => {
        const previous = process.env;
        process.env = env;
        let outcome;
        try {
          outcome = await runTests({
            root,
            artifact,
            output: path.join(directory, "tests"),
            context,
            projects: plainProjects,
            related,
            shard: measure ? undefined : member.shard,
            durations: measure ? undefined : readDurations(durations),
            remainingBudgetMs: check.timeoutMinutes * 60_000 - (performance.now() - started),
          });
        } finally {
          process.env = previous;
        }
        result.projects.push(...outcome.projects);
        result.counts = sumCounts(result.projects);
        for (const report of outcome.reports) if (report.kind !== "artifact") files.push(report);
        if (outcome.exitCode !== 0) {
          if (!details.commands.some((entry) => entry.exitCode !== 0)) {
            result.status = "failed";
            result.exitCode =
              Number.isInteger(outcome.exitCode) && outcome.exitCode > 0 ? outcome.exitCode : 1;
          }
          throw new Error(`CI_TEST_INCOMPLETE:${plainProjects.join(",")}`);
        }
      };
      const measured = [
        ...(measure ? await Promise.allSettled([collectCoverage(), compareCoverage()]) : []),
        ...(await Promise.allSettled([runPlainProjects()])),
      ];
      const failures = measured.filter((outcome) => outcome.status === "rejected");
      if (failures.length)
        throw new AggregateError(
          failures.map((outcome) => outcome.reason),
          measure ? "CI_COVERAGE_MEASUREMENT_FAILED" : "CI_TESTS_FAILED",
        );
      if (measure)
        await command("coverage-policy", tools.node, [
          "scripts/ci/check-coverage.mjs",
          ...(candidate ? ["--mode", "measure", "--baseline-output", candidate] : []),
          ...(comparison ? ["--comparison", comparison] : []),
          "--context",
          path.join(directory, "context.json"),
          "--snapshot",
          snapshot,
          "--tests",
          filename,
          "--report",
          path.join(coverageDirectory, "coverage-final.json"),
          "--lcov",
          path.join(coverageDirectory, "lcov.info"),
          "--output",
          coverageReport,
        ]);
      if (candidate) {
        const measured = validateCoveragePolicy(
          readJson(existingInside(directory, path.basename(candidate))),
        );
        if (!measured.baseline) throw new Error("CI_INITIAL_BASELINE_CANDIDATE_UNMEASURED");
      }
    } else if (checkId === "build") {
      const previous = process.env;
      process.env = env;
      try {
        const outcome = await build({
          root,
          output: path.join(directory, "build"),
          context,
          cleanupCoordinator: resourceObserver.withPausedSampling,
        });
        result.counts = outcome.counts;
        result.projects = outcome.projects ?? [];
        for (const report of outcome.reports) if (report.kind !== "artifact") files.push(report);
        const archive = outcome.archive ?? outcome.artifact?.path ?? artifact;
        const retained = path.join(directory, path.basename(archive));
        if (path.resolve(archive) !== retained) copyFileSync(archive, retained);
        const entry = reportEntry(retained, "artifact", directory);
        files.push({ path: retained, kind: "artifact" });
        result.artifacts.push({
          role: "produced",
          platform: artifactPlatformKey(),
          path: entry.path,
          sha256: entry.sha256,
        });
        if (outcome.exitCode !== 0) {
          result.status = "failed";
          result.exitCode =
            Number.isInteger(outcome.exitCode) && outcome.exitCode > 0 ? outcome.exitCode : 1;
          throw new Error(`CI_PIPELINE_FAILED:${checkId}:${result.exitCode}`);
        }
      } finally {
        process.env = previous;
      }
    }
    const memberProjects = member.projects ?? check.projects;
    const allRelatedEmpty =
      memberProjects.length > 0 &&
      memberProjects.every((id) => result.relatedProjects?.includes(id)) &&
      result.counts.files === 0;
    if (
      (!allRelatedEmpty && (result.counts.files < 1 || result.counts.executed < 1)) ||
      result.counts.failed ||
      result.counts.skipped
    )
      throw new Error("CI_INCOMPLETE_EXECUTION");
    result.status = "passed";
    result.exitCode = 0;
  } catch (error) {
    details.failures.push(redactText(error.message));
    if (error instanceof AggregateError)
      for (const cause of error.errors) details.failures.push(redactText(cause.message));
  }
  details.resources = await resourceObserver.stop();
  for (const owned of comparisonDirectories) {
    try {
      files.push(
        ...retainComparisonEvidence(path.join(owned, "source/.ci-output/comparison"), directory),
      );
      rmSync(owned, { recursive: true });
    } catch (error) {
      details.failures.push(`CI_COMPARISON_CLEANUP_FAILED:${error.code ?? error.message}`);
      result.status = "infrastructure_failed";
      result.exitCode = 1;
    }
  }
  try {
    rmSync(temporaryDirectory, { recursive: true });
  } catch (error) {
    details.failures.push(`CI_TEMP_CLEANUP_FAILED:${error.code}`);
    result.status = "infrastructure_failed";
    result.exitCode = 1;
  }
  const detailsPath = path.join(directory, "details.json");
  json(detailsPath, details);
  files.push({ path: detailsPath, kind: "json" });
  if (result.status === "passed" && baselineCandidatePath)
    files.push({ path: baselineCandidatePath, kind: "json" });
  for (const file of files)
    if (existsSync(file.path)) result.reports.push(reportEntry(file.path, file.kind, directory));
  result.durationMs = Math.round(performance.now() - started);
  validateRecord("CheckResult", result);
  json(path.join(directory, "result.json"), result);
  return result;
}

export function failureLines(result, details) {
  if (result.status === "passed") return [];
  const commands = (details?.commands ?? [])
    .filter((command) => command.exitCode !== 0)
    .map(
      (command) =>
        `CI_CHECK_COMMAND ${command.name} exit=${command.exitCode}${command.error ? ` error=${command.error}` : ""}${command.termination ? ` termination=${command.termination}` : ""}`,
    );
  const failures = (details?.failures ?? []).map((failure) => `CI_CHECK_FAILURE ${failure}`);
  return [
    `CI_CHECK_STATUS ${result.checkId}/${result.matrixKey} ${result.status}`,
    ...commands,
    ...failures,
  ].map((line) => redactText(line));
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArguments(argv, [
    "--check",
    "--matrix",
    "--base",
    "--context",
    "--output",
    "--tools",
    "--artifact",
    "--input",
    "--baseline-candidate",
    "--coverage",
    "--comparison",
  ]);
  for (const key of ["--check", "--output", "--tools"])
    if (!args[key]) throw new Error(`Missing argument: ${key}`);
  const context = args["--context"]
    ? verifyContext(readJson(args["--context"]))
    : createContext({ base: args["--base"] || undefined });
  let artifact = args["--artifact"] && path.resolve(args["--artifact"]);
  if (args["--input"]) {
    if (artifact) throw new Error("CI_ARTIFACT_INPUT_AMBIGUOUS");
    const producer = validateRecord("CheckResult", readJson(args["--input"]));
    const platform = artifactPlatformKey();
    if (
      producer.checkId !== "build" ||
      producer.matrixKey !== platform ||
      producer.status !== "passed" ||
      producer.artifacts.length !== 1
    )
      throw new Error("CI_ARTIFACT_PRODUCER_INVALID");
    for (const key of Object.keys(contextIdentity(context)))
      if (identityDiffers(producer, context, key))
        throw new Error(`CI_ARTIFACT_CONTEXT_MISMATCH:${key}`);
    artifact = existingInside(path.dirname(args["--input"]), producer.artifacts[0].path);
    if (fileSha256(artifact) !== producer.artifacts[0].sha256)
      throw new Error("CI_ARTIFACT_TRANSFER_DIGEST_MISMATCH");
  }
  const stopHostLoad = startHostLoad();
  let result;
  try {
    result = await runCheck({
      checkId: args["--check"],
      matrixKey: args["--matrix"],
      output: args["--output"],
      toolsDirectory: path.resolve(args["--tools"]),
      context,
      artifact,
      baselineCandidate: args["--baseline-candidate"],
      coverage: args["--coverage"],
      comparison: args["--comparison"] && path.resolve(args["--comparison"]),
      durations: process.env.CI_TEST_DURATIONS && path.resolve(process.env.CI_TEST_DURATIONS),
    });
  } finally {
    process.stdout.write(`${stopHostLoad()}\n`);
  }
  process.stdout.write(
    `${result.checkId}/${result.matrixKey}: ${result.status} (${result.counts.passed} passed, ${result.counts.failed} failed)\n`,
  );
  const detailsPath = path.join(outputPath(args["--output"]), "details.json");
  const details = existsSync(detailsPath) ? readJson(detailsPath) : null;
  for (const line of failureLines(result, details)) process.stdout.write(`${line}\n`);
  process.exitCode = result.exitCode;
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${redactText(error.message)}\n`);
    process.exitCode = 1;
  }
}
