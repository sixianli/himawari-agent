import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { CORE_AREAS_FILE, readAreas } from "./check-pr-safety.mjs";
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

export function testOutcomes(report, root) {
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
    const seen = new Set([test]);
    const queue = [test];
    while (queue.length > 0)
      for (const next of direct(queue.pop()))
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
    closures.set(test, seen);
    return seen;
  };
}

const INTEGRATION_TESTS = "test/integration/";

export function quickestFirst(files, sizeOf) {
  const bySize = files
    .map((file) => ({ file, size: sizeOf(file) }))
    .sort((one, other) => one.size - other.size || (one.file < other.file ? -1 : 1))
    .map(({ file }) => file);
  const quick = bySize.filter((file) => !file.startsWith(INTEGRATION_TESTS));
  const batches = [];
  for (let start = 0, count = 1; start < quick.length; start += count, count *= 2)
    batches.push(quick.slice(start, start + count));
  const slow = bySize.filter((file) => file.startsWith(INTEGRATION_TESTS)).map((file) => [file]);
  return [...batches, ...slow];
}

export function namePattern(names) {
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&"));
  return `^(?:${escaped.join("|")})$`;
}

const fileOfKey = (key) => key.slice(0, key.indexOf("::"));
const nameOfKey = (key) => key.slice(key.indexOf("::") + 2);

export function judgeCoreChanges({
  changes,
  tests,
  declared,
  runTests,
  swap,
  reaches = () => true,
  groups = (files) => [files],
}) {
  const errors = [];
  const notices = [];
  const pending = [];
  for (const change of changes) {
    if (declared.has(change.file)) {
      notices.push(`CORE_CHANGE_DECLARED_REFACTOR ${change.file} ${declared.get(change.file)}`);
      continue;
    }
    if (change.before !== null && sameCode(change.before, change.after, change.file)) {
      notices.push(`CORE_CHANGE_SAME_CODE ${change.file}`);
      continue;
    }
    pending.push(change);
  }
  if (pending.length === 0) return { errors, notices };
  if (tests.length === 0) {
    for (const change of pending) errors.push(`CORE_CHANGE_UNTESTED ${change.file} tests=none`);
    return { errors, notices };
  }
  const baselines = new Map();
  const baselineOf = (files) => {
    const missing = files.filter((file) => !baselines.has(file));
    if (missing.length > 0) {
      const outcomes = runTests(missing);
      for (const file of missing)
        baselines.set(file, new Map([...outcomes].filter(([key]) => fileOfKey(key) === file)));
    }
    return new Map(files.flatMap((file) => [...baselines.get(file)]));
  };
  const usefulAmong = (files) => {
    const baseline = baselineOf(files);
    return files.filter(
      (file) =>
        baseline.get(`${file}::*`) !== "failed" &&
        [...baseline].some(([key, status]) => fileOfKey(key) === file && status === "passed"),
    );
  };
  const passedBefore = (failures) => {
    const unloaded = failures.filter((key) => key.endsWith("::*")).map(fileOfKey);
    const named = failures.filter((key) => !key.endsWith("::*"));
    const known = named.filter((key) => baselines.has(fileOfKey(key)));
    const unknown = named.filter((key) => !baselines.has(fileOfKey(key)));
    const caught = known.filter((key) => baselines.get(fileOfKey(key)).get(key) === "passed");
    if (unknown.length > 0) {
      const files = [...new Set(unknown.map(fileOfKey))];
      const outcomes = runTests(files, { only: unknown.map(nameOfKey) });
      caught.push(...unknown.filter((key) => outcomes.get(key) === "passed"));
    }
    if (caught.length > 0 || unloaded.length === 0) return caught;
    return [...baselineOf(unloaded)]
      .filter(([, status]) => status === "passed")
      .map(([key]) => key);
  };
  const caughtBy = (change, candidates) => {
    const reverted = new Map();
    for (const group of groups(candidates)) {
      const outcomes = swap(change, () => runTests(group, { stopAtFirstFailure: true }));
      const failures = [...outcomes]
        .filter(([key, status]) => status === "failed" && group.includes(fileOfKey(key)))
        .map(([key]) => key);
      if (failures.length > 0) {
        const caught = passedBefore(failures);
        if (caught.length > 0) return { caught, useful: true };
      }
      for (const [key, status] of outcomes) reverted.set(key, status);
    }
    const useful = usefulAmong(candidates);
    return {
      caught: newlyFailing(baselineOf(candidates), reverted, useful),
      useful: useful.length > 0,
    };
  };
  for (const change of pending) {
    const related = tests.filter((test) => reaches(test, change.file));
    const others = tests.filter((test) => !related.includes(test));
    let verdict = related.length > 0 ? caughtBy(change, related) : { caught: [], useful: false };
    if (!verdict.useful && others.length > 0) verdict = caughtBy(change, others);
    const { caught, useful } = verdict;
    if (!useful) {
      errors.push(`CORE_CHANGE_TESTS_NONE_PASS tests=${tests.join(",")}`);
      return { errors, notices };
    }
    if (caught.length === 0)
      errors.push(
        `CORE_CHANGE_UNTESTED ${change.file} ${change.before === null ? "removed" : "reverted"}, yet every test this PR changed still passes`,
      );
    else
      notices.push(
        `CORE_CHANGE_CAUGHT ${change.file} by ${caught.slice(0, 3).join(" | ")}${caught.length > 3 ? ` (+${caught.length - 3})` : ""}`,
      );
  }
  return { errors, notices };
}

function vitestRunner(root) {
  return (tests, { stopAtFirstFailure = false, only } = {}) => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "core-change-tests-"));
    const output = path.join(directory, "report.json");
    try {
      spawnSync(
        process.execPath,
        [
          path.join(root, "node_modules/vitest/vitest.mjs"),
          "run",
          "--config",
          "vitest.workspace.ts",
          "--reporter=json",
          `--outputFile=${output}`,
          "--passWithNoTests",
          ...(stopAtFirstFailure ? ["--bail=1"] : []),
          ...(only ? [`--testNamePattern=${namePattern(only)}`] : []),
          ...tests,
        ],
        { cwd: root, stdio: ["ignore", "ignore", "ignore"], env: process.env },
      );
      if (!existsSync(output)) throw new Error("CORE_CHANGE_TESTS_REPORT_MISSING");
      return testOutcomes(JSON.parse(readFileSync(output, "utf8")), root);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };
}

function swapInFile(root) {
  return (change, run) => {
    const target = path.join(root, change.file);
    const current = readFileSync(target);
    const { mode } = statSync(target);
    const restore = () => {
      writeFileSync(target, current);
      chmodSync(target, mode);
    };
    process.once("SIGINT", restore);
    process.once("SIGTERM", restore);
    try {
      if (change.before === null) rmSync(target);
      else writeFileSync(target, change.before);
      return run();
    } finally {
      restore();
      process.removeListener("SIGINT", restore);
      process.removeListener("SIGTERM", restore);
    }
  };
}

export function checkCoreChangeTests({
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
  const tests = entries.map((entry) => entry.file).filter(isTestFile);
  const messages = git(root, ["log", "--format=%B%x00", `${base}..HEAD`]).split("\0");
  const result = judgeCoreChanges({
    changes,
    tests,
    declared: declaredRefactors(messages),
    runTests: vitestRunner(root),
    reaches: (() => {
      const closure = importGraph(root);
      return (test, file) => closure(test).has(file);
    })(),
    swap: swapInFile(root),
    groups: (files) => quickestFirst(files, (file) => statSync(path.join(root, file)).size),
  });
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
  const { errors, notices } = checkCoreChangeTests({ base });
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
