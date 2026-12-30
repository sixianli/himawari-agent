import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { CORE_AREAS_FILE, readAreas } from "./check-pr-safety.mjs";
import { integrationWorkerLimits, testWorkerCount } from "./ci/test-concurrency.mjs";
import { pullRequestBase } from "./pull-request-base.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const NOT_PRODUCT = /(?:^|\/)(?:test|tests|__[^/]*__|fixtures)\//;
export const REFACTOR_TRAILER = /^Core-refactor-only:[ \t]+(\S+)[ \t]+(\S.*)$/gm;

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

function gitMaybe(root, args) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  return result.status === 0 ? result.stdout : null;
}

export function isTestFile(file) {
  return TEST.test(file);
}

export function isCoreSource(file, areas) {
  return (
    SOURCE.test(file) &&
    !file.endsWith(".d.ts") &&
    !isTestFile(file) &&
    !NOT_PRODUCT.test(file) &&
    areas.some((area) => (area.paths ?? []).some((prefix) => file.startsWith(prefix)))
  );
}

export function codeShape(text, fileName) {
  const output = ts.transpileModule(text, {
    fileName,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ESNext,
      removeComments: true,
      jsx: ts.JsxEmit.Preserve,
    },
  }).outputText;
  const source = ts.createSourceFile("shape.js", output, ts.ScriptTarget.ESNext, false);
  const parts = [];
  const visit = (node) => {
    parts.push(node.kind);
    if (
      ts.isIdentifier(node) ||
      ts.isPrivateIdentifier(node) ||
      ts.isLiteralExpression(node) ||
      ts.isTemplateLiteralToken(node)
    )
      parts.push(JSON.stringify(node.text));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return parts.join(" ");
}

export function sameCode(before, after, fileName) {
  return codeShape(before, fileName) === codeShape(after, fileName);
}

export function declaredRefactors(messages) {
  const declared = new Map();
  for (const message of messages)
    for (const match of message.matchAll(REFACTOR_TRAILER)) declared.set(match[1], match[2].trim());
  return declared;
}

export function pullBase(root, eventPath) {
  if (eventPath && existsSync(eventPath)) {
    const pull = JSON.parse(readFileSync(eventPath, "utf8")).pull_request;
    if (!pull) return { skip: "not a pull request" };
    const base = pull.base?.sha;
    if (!/^[0-9a-f]{40}$/.test(base ?? ""))
      return { error: "CORE_CHANGE_TESTS_EVENT_BASE_MISSING" };
    const compared = pullRequestBase(root, { baseSha: base, headSha: pull.head?.sha });
    if (compared === null) return { error: `CORE_CHANGE_TESTS_BASE_UNREACHABLE ${base}` };
    return { base: compared };
  }
  const mergeBase = gitMaybe(root, ["merge-base", "origin/main", "HEAD"]);
  if (mergeBase === null) return { skip: "no origin/main to compare with" };
  return { base: mergeBase.trim() };
}

export function changedEntries(root, base) {
  return git(root, ["diff", "--name-status", "--find-renames", `${base}...HEAD`])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status, ...paths] = line.split("\t");
      return { status: status[0], file: paths.at(-1), previous: paths[0] };
    });
}

function baseText(root, base, entry) {
  if (entry.status === "A") return null;
  return gitMaybe(root, ["show", `${base}:${entry.previous}`]);
}

const OUTCOME_WEIGHT = { failed: 3, passed: 2 };

export function testOutcomes(report, root, { asked = [], exitCode = 0 } = {}) {
  if (exitCode !== 0 && report?.testResults?.length === 0)
    return new Map(asked.map((file) => [`${file}::*`, "failed"]));
  const outcomes = new Map();
  const record = (key, status) => {
    const earlier = outcomes.get(key);
    if (earlier === undefined || (OUTCOME_WEIGHT[status] ?? 1) > (OUTCOME_WEIGHT[earlier] ?? 1))
      outcomes.set(key, status);
  };
  for (const file of report?.testResults ?? []) {
    const relative = path.relative(root, file.name);
    const assertions = file.assertionResults ?? [];
    if (assertions.length === 0 && file.status === "failed") record(`${relative}::*`, "failed");
    for (const assertion of assertions)
      record(`${relative}::${assertion.fullName}`, assertion.status);
  }
  return outcomes;
}

function stoppedBeforeNamingTheFailure(outcomes) {
  const statuses = [...outcomes.values()];
  return statuses.includes("pending") && !statuses.includes("failed");
}

export function newlyFailing(before, after, files) {
  const ran = new Set(files);
  const caught = [];
  for (const [key, status] of before) {
    if (status !== "passed") continue;
    const file = fileOfKey(key);
    if (!ran.has(file)) continue;
    const now = after.get(key) ?? after.get(`${file}::*`) ?? "missing";
    if (now !== "passed" && now !== "skipped" && now !== "pending" && now !== "todo")
      caught.push(key);
  }
  return caught;
}

function workspacePackages(root) {
  const globs = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).workspaces ?? [];
  const packages = new Map();
  for (const glob of globs) {
    const parent = glob.replace(/\/\*$/, "");
    if (!existsSync(path.join(root, parent))) continue;
    for (const name of readdirSync(path.join(root, parent))) {
      const manifestPath = path.join(root, parent, name, "package.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (typeof manifest.name !== "string") continue;
      const exportsMap =
        typeof manifest.exports === "string" ? { ".": manifest.exports } : (manifest.exports ?? {});
      const entries = new Map();
      for (const [key, value] of Object.entries(exportsMap)) {
        const target =
          typeof value === "string" ? value : (value?.import ?? value?.default ?? value?.types);
        if (typeof target === "string")
          entries.set(key, path.posix.join(parent, name, target.replace(/^\.\//, "")));
      }
      packages.set(manifest.name, entries);
    }
  }
  return packages;
}

function existingFile(root, candidate) {
  const options = [
    candidate,
    candidate.replace(/\.([cm]?)js$/, ".$1ts"),
    candidate.replace(/\.js$/, ".tsx"),
    `${candidate}.ts`,
    `${candidate}.tsx`,
    `${candidate}.mjs`,
    `${candidate}.js`,
    `${candidate}/index.ts`,
    `${candidate}/index.mjs`,
    `${candidate}/index.js`,
  ];
  return options.find((option) => {
    const full = path.join(root, option);
    return existsSync(full) && statSync(full).isFile();
  });
}

export function importGraph(root) {
  const packages = workspacePackages(root);
  const imports = new Map();
  const direct = (file) => {
    if (imports.has(file)) return imports.get(file);
    const found = [];
    imports.set(file, found);
    let text;
    try {
      text = readFileSync(path.join(root, file), "utf8");
    } catch {
      return found;
    }
    for (const { fileName: specifier } of ts.preProcessFile(text, true, true).importedFiles) {
      let target;
      if (specifier.startsWith(".")) target = path.posix.join(path.posix.dirname(file), specifier);
      else {
        const parts = specifier.split("/");
        const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
        const entries = packages.get(name);
        if (!entries) continue;
        const subpath = `.${specifier.slice(name.length)}` || ".";
        target = entries.get(subpath === "." ? "." : subpath);
      }
      const resolved = target && existingFile(root, path.posix.normalize(target));
      if (resolved) found.push(resolved);
    }
    return found;
  };
  const closures = new Map();
  return (test) => {
    if (closures.has(test)) return closures.get(test);
    const steps = new Map([[test, 0]]);
    for (const [file, distance] of steps)
      for (const next of direct(file)) if (!steps.has(next)) steps.set(next, distance + 1);
    closures.set(test, steps);
    return steps;
  };
}

const INTEGRATION_TESTS = "test/integration/";

const packageOf = (file) => file.split("/").slice(0, 2).join("/");

const isSlow = (test) => test.startsWith(INTEGRATION_TESTS);

const wordsOf = (file) =>
  new Set(
    path.posix
      .basename(file)
      .replace(/\..*$/, "")
      .split(/[-_]/)
      .map((word) => word.replace(/s$/, "")),
  );

export function sharedWords(tests, changed) {
  const wanted = wordsOf(changed);
  const words = new Map(tests.map((test) => [test, wordsOf(test)]));
  const usedBy = (word) => tests.filter((test) => words.get(test).has(word)).length;
  return new Map(
    tests.map((test) => [
      test,
      [...words.get(test)]
        .filter((word) => wanted.has(word))
        .reduce((sum, word) => sum + 1 / usedBy(word), 0),
    ]),
  );
}

export function likelihood(tests, changed, { caughtBefore, distanceOf, sizeOf }) {
  const words = sharedWords(tests, changed);
  return (test) => [
    -words.get(test),
    -(caughtBefore.get(test) ?? 0),
    isSlow(test) ? 1 : 0,
    packageOf(test) === packageOf(changed) ? 0 : 1,
    distanceOf(test) ?? Number.POSITIVE_INFINITY,
    sizeOf(test),
  ];
}

const byRank = (one, other) => {
  const position = one.rank.findIndex((value, index) => value !== other.rank[index]);
  if (position < 0) return one.file < other.file ? -1 : 1;
  return one.rank[position] - other.rank[position];
};

export function likeliestFirst(files, rankOf, { alone = isSlow } = {}) {
  const ordered = files
    .map((file) => ({ file, rank: rankOf(file) }))
    .sort(byRank)
    .map(({ file }) => file);
  const runs = [];
  let batch = [];
  let count = 1;
  const flush = () => {
    if (batch.length > 0) runs.push(batch);
    batch = [];
  };
  for (const file of ordered) {
    if (alone(file)) {
      flush();
      runs.push([file]);
      continue;
    }
    batch.push(file);
    if (batch.length < count) continue;
    flush();
    count *= 2;
  }
  flush();
  return runs;
}

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&");
const anyOf = (patterns) => `^(?:${patterns.join("|")})$`;

export const namePattern = (names) => anyOf(names.map(escaped));

const CASE = new Set(["it", "test"]);
const SUITE = new Set(["describe", "suite"]);
const FILLED_IN = /%[sdifjoOc#$%]|\$[\w.#]+/u;

function calledFrom(call) {
  let { expression } = call;
  const through = [];
  for (;;) {
    if (ts.isPropertyAccessExpression(expression)) {
      through.push(expression.name.text);
      expression = expression.expression;
    } else if (ts.isCallExpression(expression)) expression = expression.expression;
    else if (ts.isTaggedTemplateExpression(expression)) expression = expression.tag;
    else break;
  }
  return {
    name: ts.isIdentifier(expression) ? expression.text : "",
    perRow: through.includes("each") || through.includes("for"),
  };
}

function titlePattern(title, perRow) {
  const fixed = (text) =>
    (perRow ? text.split(new RegExp(FILLED_IN, "gu")) : [text]).map(escaped).join(".*");
  if (ts.isStringLiteralLike(title)) return fixed(title.text);
  if (ts.isTemplateExpression(title))
    return [title.head, ...title.templateSpans.map(({ literal }) => literal)]
      .map(({ text }) => fixed(text))
      .join(".*");
  return ".*";
}

export function casesAt(text, fileName, lines) {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.ESNext, true);
  const lineOf = (position) => source.getLineAndCharacterOfPosition(position).line + 1;
  const touched = (node) => {
    const [first, last] = [lineOf(node.getStart(source)), lineOf(node.end)];
    return lines.some(([from, to]) => from <= last && to >= first);
  };
  const found = [];
  const visit = (node, suites) => {
    if (ts.isCallExpression(node)) {
      const { name, perRow } = calledFrom(node);
      const body = node.arguments.length > 1 && node.arguments[0];
      if (body && CASE.has(name)) {
        if (touched(node)) found.push([...suites, titlePattern(body, perRow)].join(" "));
        return;
      }
      if (body && SUITE.has(name)) {
        const inside = [...suites, titlePattern(body, perRow)];
        for (const argument of node.arguments.slice(1)) visit(argument, inside);
        return;
      }
    }
    ts.forEachChild(node, (child) => visit(child, suites));
  };
  visit(source, []);
  return found;
}

export function changedLines(diff) {
  return [...diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gmu)].map(([, start, count]) => {
    const from = Number(start);
    const length = count === undefined ? 1 : Number(count);
    return length === 0 ? [from, from + 1] : [from, from + length - 1];
  });
}

const fileOfKey = (key) => key.slice(0, key.indexOf("::"));
const nameOfKey = (key) => key.slice(key.indexOf("::") + 2);

function whyNotUndone(change, declared) {
  if (declared.has(change.file))
    return `CORE_CHANGE_DECLARED_REFACTOR ${change.file} ${declared.get(change.file)}`;
  if (change.before !== null && sameCode(change.before, change.after, change.file))
    return `CORE_CHANGE_SAME_CODE ${change.file}`;
  return null;
}

export async function judgeCoreChanges({
  changes,
  tests,
  declared,
  runTests,
  swap,
  lanes = [undefined],
  reaches = () => true,
  groups = (files) => [files],
  changedCases = () => [],
  isNew = () => false,
  slow = isSlow,
  tell = () => {},
}) {
  const verdicts = changes.map(() => ({ errors: [], notices: [] }));
  const report = () => ({
    errors: [...new Set(verdicts.flatMap(({ errors }) => errors))],
    notices: verdicts.flatMap(({ notices }) => notices),
  });
  const pending = [];
  for (const [position, change] of changes.entries()) {
    const excuse = whyNotUndone(change, declared);
    if (excuse) verdicts[position].notices.push(excuse);
    else pending.push({ change, verdict: verdicts[position] });
  }
  if (pending.length === 0) return report();
  if (tests.length === 0) {
    for (const { change, verdict } of pending)
      verdict.errors.push(`CORE_CHANGE_UNTESTED ${change.file} tests=none`);
    return report();
  }
  const wholeFiles = new Map();
  const caseBaselines = new Map();
  const caughtBefore = new Map();
  const casesOf = (files) => files.flatMap((file) => changedCases(file));
  const baselineOf = async (files, lane, { casesOnly = false } = {}) => {
    const baselines = casesOnly ? caseBaselines : wholeFiles;
    const missing = files.filter((file) => !baselines.has(file));
    if (missing.length > 0) {
      const outcomes = runTests(missing, {
        lane,
        ...(casesOnly ? { cases: casesOf(missing) } : {}),
      });
      for (const file of missing)
        baselines.set(
          file,
          Promise.resolve(outcomes).then(
            (all) => new Map([...all].filter(([key]) => fileOfKey(key) === file)),
          ),
        );
    }
    const known = await Promise.all(files.map((file) => baselines.get(file)));
    return new Map(known.flatMap((outcomes) => [...outcomes]));
  };
  const usefulAmong = async (files, lane) => {
    const baseline = await baselineOf(files, lane);
    return files.filter(
      (file) =>
        baseline.get(`${file}::*`) !== "failed" &&
        [...baseline].some(([key, status]) => fileOfKey(key) === file && status === "passed"),
    );
  };
  const passedBefore = async (failures, lane, options) => {
    const unloaded = failures.filter((key) => key.endsWith("::*")).map(fileOfKey);
    const named = failures.filter((key) => !key.endsWith("::*"));
    const known = named.filter((key) => wholeFiles.has(fileOfKey(key)));
    const unknown = named.filter((key) => !wholeFiles.has(fileOfKey(key)));
    const baseline = await baselineOf([...new Set(known.map(fileOfKey))], lane);
    const caught = known.filter((key) => baseline.get(key) === "passed");
    if (unknown.length > 0) {
      const files = [...new Set(unknown.map(fileOfKey))];
      const outcomes = await runTests(files, { only: unknown.map(nameOfKey), lane });
      caught.push(...unknown.filter((key) => outcomes.get(key) === "passed"));
    }
    if (caught.length > 0 || unloaded.length === 0) return caught;
    return [...(await baselineOf(unloaded, lane, options))]
      .filter(([, status]) => status === "passed")
      .map(([key]) => key);
  };
  const undoneRun = async (change, group, lane, { casesOnly = false } = {}) => {
    const options = { lane, ...(casesOnly ? { cases: casesOf(group) } : {}) };
    const outcomes = await swap(
      change,
      async () => {
        const stopped = await runTests(group, { stopAtFirstFailure: true, ...options });
        return stoppedBeforeNamingTheFailure(stopped) ? runTests(group, options) : stopped;
      },
      lane,
    );
    const failures = [...outcomes]
      .filter(([key, status]) => status === "failed" && group.includes(fileOfKey(key)))
      .map(([key]) => key);
    const caught = failures.length > 0 ? await passedBefore(failures, lane, { casesOnly }) : [];
    return { outcomes, caught };
  };
  const caughtBy = async (change, candidates, lane) => {
    const reverted = new Map();
    const casesIn = (files) => {
      const withCases = files.filter((file) => changedCases(file).length > 0);
      return withCases.length > 0
        ? groups(withCases, change, caughtBefore, { casesOnly: true }).map((group) => ({
            group,
            casesOnly: true,
          }))
        : [];
    };
    const wholeIn = (files) =>
      files.length > 0
        ? groups(files, change, caughtBefore).map((group) => ({ group, casesOnly: false }))
        : [];
    const quick = candidates.filter((file) => !slow(file));
    const slower = candidates.filter((file) => slow(file));
    const [likeliest = [], ...otherCases] = casesIn(slower).map((step) => [step]);
    const quickSteps = [
      casesIn(quick),
      wholeIn(quick.filter((file) => isNew(file))),
      wholeIn(quick.filter((file) => !isNew(file))),
    ].flat();
    const slowSteps = [
      likeliest,
      wholeIn(slower.filter((file) => isNew(file))),
      otherCases.flat(),
      wholeIn(slower.filter((file) => !isNew(file))),
    ].flat();
    for (const [index, { group, casesOnly }] of [...quickSteps, ...slowSteps].entries()) {
      if (index === quickSteps.length)
        tell(
          `CORE_CHANGE_NOT_CAUGHT_YET ${change.file} no quick test notices it is undone, trying the slow ones`,
        );
      const { outcomes, caught } = await undoneRun(change, group, lane, { casesOnly });
      if (caught.length > 0) return { caught, useful: true };
      if (!casesOnly) for (const [key, status] of outcomes) reverted.set(key, status);
    }
    const useful = await usefulAmong(candidates, lane);
    return {
      caught: newlyFailing(await baselineOf(candidates, lane), reverted, useful),
      useful: useful.length > 0,
    };
  };
  const judge = async ({ change, verdict }, lane) => {
    const related = tests.filter((test) => reaches(test, change.file));
    const others = tests.filter((test) => !related.includes(test));
    let found =
      related.length > 0 ? await caughtBy(change, related, lane) : { caught: [], useful: false };
    if (!found.useful && others.length > 0) found = await caughtBy(change, others, lane);
    const { caught, useful } = found;
    if (!useful) verdict.errors.push(`CORE_CHANGE_TESTS_NONE_PASS tests=${tests.join(",")}`);
    else if (caught.length === 0)
      verdict.errors.push(
        `CORE_CHANGE_UNTESTED ${change.file} ${change.before === null ? "removed" : "reverted"}, yet every test this PR changed still passes`,
      );
    else {
      for (const file of new Set(caught.map(fileOfKey)))
        caughtBefore.set(file, (caughtBefore.get(file) ?? 0) + 1);
      verdict.notices.push(
        `CORE_CHANGE_CAUGHT ${change.file} by ${caught.slice(0, 3).join(" | ")}${caught.length > 3 ? ` (+${caught.length - 3})` : ""}`,
      );
    }
  };
  const waiting = pending.values();
  await Promise.all(
    lanes.map(async (lane) => {
      for (const next of waiting) await judge(next, lane);
    }),
  );
  return report();
}

function run(executable, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, options);
    child.on("error", reject);
    child.on("close", resolve);
  });
}

function vitestRunner(workers) {
  return async (tests, { stopAtFirstFailure = false, only, cases, lane }) => {
    const pattern = only ? namePattern(only) : cases && anyOf(cases);
    const directory = mkdtempSync(path.join(os.tmpdir(), "core-change-tests-"));
    const output = path.join(directory, "report.json");
    const started = performance.now();
    try {
      const exitCode = await run(
        process.execPath,
        [
          path.join(lane, "node_modules/vitest/vitest.mjs"),
          "run",
          "--config",
          "vitest.workspace.ts",
          "--experimental.fsModuleCache",
          `--experimental.fsModuleCachePath=${lane}-translated`,
          "--reporter=json",
          `--outputFile=${output}`,
          "--passWithNoTests",
          ...(stopAtFirstFailure ? ["--bail=1"] : []),
          ...(pattern ? [`--testNamePattern=${pattern}`] : []),
          ...tests,
        ],
        {
          cwd: lane,
          stdio: ["ignore", "ignore", "ignore"],
          env: { ...process.env, VITEST_MAX_WORKERS: String(workers) },
        },
      );
      if (!existsSync(output)) throw new Error("CORE_CHANGE_TESTS_REPORT_MISSING");
      return testOutcomes(JSON.parse(readFileSync(output, "utf8")), lane, {
        asked: tests,
        exitCode,
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
      process.stdout.write(
        `CORE_CHANGE_TESTS_RAN ${((performance.now() - started) / 1000).toFixed(1)}s copy=${path.basename(lane)} ${only ? "confirm" : stopAtFirstFailure ? "undone" : "baseline"}${cases ? "-changed-cases" : ""} ${tests.join(" ")}\n`,
      );
    }
  };
}

async function swapInCopy(change, runChanged, lane) {
  const target = path.join(lane, change.file);
  const current = readFileSync(target);
  const { mode } = statSync(target);
  try {
    if (change.before === null) rmSync(target);
    else writeFileSync(target, change.before);
    return await runChanged();
  } finally {
    writeFileSync(target, current);
    chmodSync(target, mode);
  }
}

function linkTree(from, to) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) linkTree(source, target);
    else if (entry.isSymbolicLink()) symlinkSync(readlinkSync(source), target);
    else
      try {
        linkSync(source, target);
      } catch (error) {
        if (error.code !== "EXDEV" && error.code !== "EPERM") throw error;
        copyFileSync(source, target);
      }
  }
}

function installedDependencies(root) {
  return git(root, [
    "ls-files",
    "-z",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
    "--",
    ":(glob)**/node_modules",
  ])
    .split("\0")
    .map((entry) => entry.replace(/\/$/, ""))
    .filter((entry) => path.basename(entry) === "node_modules");
}

export function openCopies(root, count) {
  const parent = realpathSync(mkdtempSync(path.join(os.tmpdir(), "core-change-copies-")));
  const quiet = ["-c", "core.hooksPath=/dev/null"];
  const remove = () => {
    rmSync(parent, { recursive: true, force: true });
    gitMaybe(root, ["worktree", "prune"]);
  };
  const interrupted = () => process.exit(130);
  process.once("exit", remove);
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  const close = () => {
    process.removeListener("exit", remove);
    process.removeListener("SIGINT", interrupted);
    process.removeListener("SIGTERM", interrupted);
    remove();
  };
  try {
    const dependencies = installedDependencies(root);
    const edited = git(root, ["diff", "--name-only", "-z", "HEAD"]).split("\0").filter(Boolean);
    const added = git(root, ["ls-files", "-z", "--others", "--exclude-standard"])
      .split("\0")
      .filter((file) => file && !dependencies.includes(file));
    const copies = Array.from({ length: count }, (_, index) => {
      const copy = path.join(parent, String(index + 1));
      git(root, [...quiet, "worktree", "add", "--quiet", "--detach", copy, "HEAD"]);
      for (const file of [...edited, ...added]) {
        const target = path.join(copy, file);
        rmSync(target, { recursive: true, force: true });
        if (!existsSync(path.join(root, file))) continue;
        mkdirSync(path.dirname(target), { recursive: true });
        copyFileSync(path.join(root, file), target);
      }
      for (const directory of dependencies) {
        const source = realpathSync(path.join(root, directory));
        if (source === path.join(realpathSync(root), directory))
          linkTree(source, path.join(copy, directory));
        else symlinkSync(source, path.join(copy, directory));
      }
      return copy;
    });
    return { copies, close };
  } catch (error) {
    close();
    throw error;
  }
}

export function shareWorkers(changes, workers = ownWorkers()) {
  const lanes = Math.min(changes, workers);
  return { lanes, workersPerLane: Math.max(1, Math.floor(workers / Math.max(1, lanes))) };
}

function ownWorkers() {
  const given = Number(process.env.VITEST_MAX_WORKERS);
  return Number.isSafeInteger(given) && given > 0
    ? given
    : testWorkerCount({ fileParallelism: true, workerLimits: integrationWorkerLimits });
}

export async function checkCoreChangeTests({
  root = repositoryRoot,
  eventPath = process.env.GITHUB_EVENT_PATH ?? "",
  base: explicitBase,
} = {}) {
  const { areas, errors: areaErrors } = readAreas(root);
  if (areaErrors.length > 0) return { errors: areaErrors, notices: [] };
  const located = explicitBase ? { base: explicitBase } : pullBase(root, eventPath);
  if (located.error) return { errors: [located.error], notices: [] };
  if (located.skip) return { errors: [], notices: [`CORE_CHANGE_TESTS_SKIPPED ${located.skip}`] };
  const { base } = located;
  const entries = changedEntries(root, base).filter(
    (entry) => entry.status !== "D" && existsSync(path.join(root, entry.file)),
  );
  const changes = entries
    .filter((entry) => isCoreSource(entry.file, areas))
    .map((entry) => ({
      file: entry.file,
      before: baseText(root, base, entry),
      after: readFileSync(path.join(root, entry.file), "utf8"),
    }));
  if (changes.length === 0)
    return { errors: [], notices: [`CORE_CHANGE_TESTS_NOT_CORE base=${base.slice(0, 12)}`] };
  const changedTests = entries.filter((entry) => isTestFile(entry.file));
  const tests = changedTests.map((entry) => entry.file);
  const cases = new Map(
    changedTests
      .filter((entry) => entry.status !== "A")
      .map(({ file, previous }) => [
        file,
        casesAt(
          readFileSync(path.join(root, file), "utf8"),
          file,
          changedLines(
            git(root, ["diff", "--unified=0", "--find-renames", base, "--", previous, file]),
          ),
        ),
      ]),
  );
  const messages = git(root, ["log", "--format=%B%x00", `${base}..HEAD`]).split("\0");
  const closure = importGraph(root);
  const declared = declaredRefactors(messages);
  const undone = changes.filter((change) => !whyNotUndone(change, declared));
  const { lanes, workersPerLane } = shareWorkers(undone.length);
  const { copies, close } = openCopies(root, tests.length === 0 ? 0 : lanes);
  let result;
  try {
    result = await judgeCoreChanges({
      changes,
      tests,
      declared,
      lanes: copies,
      runTests: vitestRunner(workersPerLane),
      reaches: (test, file) => closure(test).has(file),
      swap: swapInCopy,
      tell: (line) => process.stdout.write(`${line}\n`),
      changedCases: (test) => cases.get(test) ?? [],
      isNew: (test) => !cases.has(test),
      groups: (files, change, caughtBefore, { casesOnly = false } = {}) =>
        likeliestFirst(
          files,
          likelihood(files, change.file, {
            caughtBefore,
            distanceOf: (test) => closure(test).get(change.file),
            sizeOf: (test) => statSync(path.join(root, test)).size,
          }),
          casesOnly ? { alone: () => false } : {},
        ),
    });
  } finally {
    close();
  }
  return {
    errors: result.errors,
    notices: [
      `CORE_CHANGE_TESTS base=${base.slice(0, 12)} core=${changes.length} tests=${tests.length}`,
      ...result.notices,
    ],
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const base = args[0] === "--base" ? args[1] : undefined;
  if (args.length > 0 && !(args.length === 2 && base)) {
    process.stderr.write(`CORE_CHANGE_TESTS_ARGUMENT_UNKNOWN ${args.join(" ")}\n`);
    process.exit(2);
  }
  const { errors, notices } = await checkCoreChangeTests({ base });
  for (const notice of notices) process.stdout.write(`${notice}\n`);
  for (const error of errors) process.stderr.write(`${error}\n`);
  if (errors.some((error) => error.startsWith("CORE_CHANGE_UNTESTED")))
    process.stderr.write(
      `CORE_CHANGE_TESTS_HELP each changed product file under ${CORE_AREAS_FILE} must make at least one test this PR adds or changes fail when that file's change is undone. A test that feeds hand-made values past the changed file does not count, because undoing the file leaves it green. Add a test that goes through the real entry and asserts the new behavior; for a change that keeps behavior, add a commit trailer "Core-refactor-only: <path> <why>". See .claude/rules/incident-gates.md\n`,
    );
  process.stdout.write(
    errors.length === 0
      ? "CORE_CHANGE_TESTS_PASSED\n"
      : `CORE_CHANGE_TESTS_FAILED ${errors.length}\n`,
  );
  process.exit(errors.length === 0 ? 0 : 1);
}
