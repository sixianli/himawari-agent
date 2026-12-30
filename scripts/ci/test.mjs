import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { digestFile } from "./artifact-files.mjs";
import { resolvePolicySource, validateVitestProjects } from "./check-policy.mjs";
import { outputPath, verifyContext } from "./context.mjs";
import { parseArguments, repositoryRoot } from "./contracts.mjs";
import { execute, slowestCases, sumCounts, vitestCounts } from "./execute.mjs";
import {
  oomKillCount,
  readKernelLog,
  signalsReaching,
  signalTraceSummary,
  startSignalTrace,
  traceError,
} from "./kernel-evidence.mjs";
import { testWorkerCount } from "./test-concurrency.mjs";
import { filesNeedingThePackage, packagingShare, shardFiles } from "./test-shards.mjs";
import { verifyArtifact } from "./verify-artifact.mjs";
import {
  forkExits,
  unhandledErrorsReporter,
  workerDeathEvidence,
  workerExits,
} from "./vitest-exit-summary.mjs";

export const parseVitestReport = vitestCounts;

export async function runTests({
  root = repositoryRoot,
  artifact,
  output,
  context,
  projects: selection,
  shard,
  durations,
  remainingBudgetMs,
} = {}) {
  const started = performance.now();
  verifyContext(context, { root });
  const destination = outputPath(output, root);
  await mkdir(path.dirname(destination), { recursive: true });
  await mkdir(destination, { recursive: false });
  const policy = resolvePolicySource({ root, base: context.baseSha }).policy;
  const check = policy.checks.find((entry) => entry.id === "tests");
  const budgetMs = Math.min(check.timeoutMinutes * 60_000, remainingBudgetMs ?? Infinity);
  if (!Number.isFinite(budgetMs) || budgetMs <= 0) throw new Error("CI_TEST_CHECK_TIMEOUT");
  const config = await import(pathToFileURL(path.join(root, "vitest.workspace.ts")).href);
  validateVitestProjects(policy, config.default);
  if (!selection?.length || selection.some((id) => !check.projects.includes(id)))
    throw new Error("CI_TEST_PROJECT_SELECTION_INVALID");
  if (selection.includes("integration") && packagingShare(shard) && !artifact)
    throw new Error("CI_ARTIFACT_REQUIRED");
  const verified = artifact && (await verifyArtifact({ archive: artifact, root, context }));
  const archive = artifact && path.join(destination, path.basename(artifact));
  if (artifact) {
    await copyFile(artifact, archive);
    if ((await digestFile(archive)) !== verified.sha256)
      throw new Error("CI_TEST_ARTIFACT_COPY_CHANGED");
  }
  const contextPath = path.join(destination, "context.json");
  await writeFile(contextPath, `${JSON.stringify(context)}\n`);
  const projects = [];
  const reports = [];
  const outcomes = [];
  const slowest = [];
  const listFiles = (args) => [
    ...new Set(
      execFileSync("git", ["ls-files", ...args, "-z"], { cwd: root, encoding: "utf8" })
        .split("\0")
        .filter(Boolean),
    ),
  ];
  const trackedFiles = listFiles(
    shard ? ["--cached"] : ["--cached", "--others", "--exclude-standard"],
  );
  if (
    shard !== undefined &&
    !(
      selection.length === 1 &&
      Number.isSafeInteger(shard?.count) &&
      Number.isSafeInteger(shard?.index) &&
      shard.count > 1 &&
      shard.index >= 1 &&
      shard.index <= shard.count
    )
  )
    throw new Error("CI_TEST_SHARD_INVALID");
  for (const id of selection) {
    const expected = policy.testProjects.find((project) => project.id === id);
    const candidates = trackedFiles
      .filter(
        (filename) =>
          expected.include.some((glob) => path.matchesGlob(filename, glob)) &&
          !expected.exclude.some((glob) => path.matchesGlob(filename, glob)),
      )
      .sort();
    const split = shard
      ? shardFiles(candidates, shard, durations, filesNeedingThePackage(root, candidates))
      : undefined;
    if (split)
      process.stdout.write(
        `${split.mode === "fallback" ? "CI_TEST_SHARD_FALLBACK" : "CI_TEST_SHARD_MEASURED"} ${id} share=${shard.index}/${shard.count} files=${split.files.length}/${candidates.length}\n`,
      );
    const selected = split?.files;
    if (selected?.length === 0) throw new Error(`CI_TEST_SHARD_EMPTY:${id}`);
    const remaining = budgetMs - (performance.now() - started);
    if (remaining <= 0) throw new Error(`CI_TEST_CHECK_TIMEOUT:${id}`);
    const json = path.join(destination, `${id}.json`);
    const junit = path.join(destination, `${id}.xml`);
    const log = path.join(destination, `${id}.log`);
    const exits = path.join(destination, `${id}-exits`);
    await mkdir(exits, { recursive: true });
    const oomBefore = oomKillCount();
    const signals = startSignalTrace(path.join(destination, `${id}-signals.log`));
    const outcome = await execute(
      process.execPath,
      [
        "--import",
        new URL("./vitest-fork-trace.mjs", import.meta.url).href,
        path.join(root, "node_modules/vitest/vitest.mjs"),
        "run",
        "--config",
        "vitest.workspace.ts",
        "--project",
        id,
        "--maxWorkers",
        String(testWorkerCount(expected)),
        "--retry",
        "0",
        "--reporter=json",
        "--reporter=junit",
        `--reporter=${unhandledErrorsReporter}`,
        `--outputFile.json=${json}`,
        `--outputFile.junit=${junit}`,
        ...(selected ?? []),
      ],
      {
        cwd: root,
        log,
        timeoutMs: remaining,
        env: {
          ...process.env,
          NODE_PATH: "",
          NODE_OPTIONS: "",
          ...(archive && {
            HIMAWARI_TEST_ARTIFACT: archive,
            HIMAWARI_TEST_CONTEXT: contextPath,
          }),
          ...(!packagingShare(shard) && { HIMAWARI_TEST_PACKAGE_ELSEWHERE: "1" }),
          HIMAWARI_VITEST_EXIT_TRACE: exits,
        },
      },
    );
    const traceState = await signals.stop();
    process.stdout.write(
      traceState === "stopped"
        ? `${signalTraceSummary(signals.read())}\n`
        : `CI_SIGNAL_TRACE ${traceState}\n`,
    );
    outcomes.push({ id, ...outcome });
    if (outcome.termination || outcome.error || outcome.signal)
      throw new Error(
        `CI_TEST_PROCESS_TERMINATED:${id}:${outcome.termination ?? outcome.error ?? outcome.signal}`,
      );
    const report = JSON.parse(await readFile(json, "utf8"));
    let counts;
    try {
      counts = parseVitestReport(report);
    } catch (error) {
      if (
        !error.message.startsWith("CI_TEST_WORKER_DIED:") &&
        !error.message.startsWith("CI_TEST_FILE_EMPTY:")
      )
        throw error;
      const dead = workerExits(exits, root);
      const parent = forkExits(exits);
      const died = dead
        .map(
          (entry) =>
            `${entry.file}=exit-${entry.exit}:pid-${entry.pid}:parent-saw-${parent.get(entry.pid) ?? "nothing"}`,
        )
        .join(",");
      const evidence = workerDeathEvidence(await readFile(log, "utf8").catch(() => ""));
      const oomAfter = oomKillCount();
      const kernel = readKernelLog();
      const signalLines = signalsReaching(
        signals.read(),
        dead.map((entry) => entry.pid),
      );
      throw new Error(
        [
          error.message,
          `workers=${died || "unrecorded"}`,
          `after=${Math.round(outcome.durationMs / 1000)}s`,
          `oom_kill=${oomBefore ?? "?"}->${oomAfter ?? "?"}`,
          `signals=${traceState === "stopped" ? signalLines.join(" ; ") || "none" : `trace-${traceState}`}`,
          ...(traceState === "stopped" && traceError(signals.read())
            ? [`trace_error=${traceError(signals.read())}`]
            : []),
          `kernel=${kernel === undefined ? "unreadable" : kernel.join(" ; ") || "none"}`,
          `log=${evidence || "none"}`,
        ].join(" "),
      );
    }
    if (outcome.exitCode === 0 && (counts.failed || counts.skipped))
      throw new Error(`CI_TEST_EXIT_CONTRADICTION:${id}`);
    const expectedFiles = selected ?? candidates;
    const actualFiles = report.testResults
      .map((file) => path.relative(root, file.name).split(path.sep).join("/"))
      .sort();
    if (JSON.stringify(expectedFiles) !== JSON.stringify(actualFiles))
      throw new Error(`CI_TEST_FILE_SET_MISMATCH:${id}`);
    for (const file of report.testResults) {
      const relative = path.relative(root, file.name).split(path.sep).join("/");
      if (
        !expected.include.some((glob) => path.matchesGlob(relative, glob)) ||
        expected.exclude.some((glob) => path.matchesGlob(relative, glob))
      )
        throw new Error(`CI_TEST_UNEXPECTED_FILE:${relative}`);
    }
    projects.push({ id, counts });
    slowest.push(...slowestCases(report).map((slow) => ({ project: id, ...slow })));
    reports.push(
      { path: json, kind: "json" },
      { path: junit, kind: "junit" },
      { path: log, kind: "diagnostic" },
    );
  }
  if (
    archive &&
    ((await digestFile(archive)) !== verified.sha256 ||
      (await digestFile(artifact)) !== verified.sha256)
  )
    throw new Error("CI_TEST_ARCHIVE_CHANGED");
  const counts = sumCounts(projects);
  const exitCode =
    outcomes.some((outcome) => outcome.exitCode !== 0) || counts.failed || counts.skipped ? 1 : 0;
  const summary = path.join(destination, "tests.json");
  await writeFile(
    summary,
    `${JSON.stringify({ status: exitCode ? "failed" : "passed", counts, projects, outcomes, archiveSha256: verified?.sha256 ?? null }, null, 2)}\n`,
  );
  reports.push({ path: summary, kind: "json" });
  return {
    counts,
    projects,
    slowestCases: slowest,
    reports,
    exitCode,
  };
}

export async function testMain(
  argv = process.argv.slice(2),
  { root = repositoryRoot, stdout = process.stdout, stderr = process.stderr } = {},
) {
  try {
    const args = parseArguments(argv, ["--artifact", "--output", "--context", "--projects"]);
    const result = await runTests({
      root,
      artifact: args["--artifact"],
      output: args["--output"],
      context: JSON.parse(await readFile(args["--context"], "utf8")),
      projects: args["--projects"]?.split(","),
    });
    stdout.write(`${JSON.stringify(result)}\n`);
    return result.exitCode;
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await testMain();
}
