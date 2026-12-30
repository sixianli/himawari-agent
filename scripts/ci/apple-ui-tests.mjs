import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { APPLE_ROOT } from "./apple-audit-scenes.mjs";
import { createStateStore } from "./main-iphone-state.mjs";

export const UI_TESTS_DIR = "clients/apple/App/UITests/";
export const UI_TEST_TARGET = "HimawariUITests";
export const AUDIT_CLASS = "AccessibilityAuditTests";
export const END_TO_END_CLASS = "EndToEndTests";
export const OWN_STEP_CLASSES = [AUDIT_CLASS, END_TO_END_CLASS];
const TEST_FILE = /^clients\/apple\/App\/UITests\/(\w+Tests)\.swift$/u;

export function maskSource(text, { strings = true } = {}) {
  let out = "";
  let at = 0;
  const blank = (piece) => piece.replace(/[^\n]/gu, " ");
  while (at < text.length) {
    if (text.startsWith("//", at)) {
      const end = text.indexOf("\n", at);
      const stop = end === -1 ? text.length : end;
      out += blank(text.slice(at, stop));
      at = stop;
    } else if (text.startsWith("/*", at)) {
      const end = text.indexOf("*/", at + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += blank(text.slice(at, stop));
      at = stop;
    } else if (text.startsWith('"""', at)) {
      const end = text.indexOf('"""', at + 3);
      const stop = end === -1 ? text.length : end + 3;
      out += strings ? `"${blank(text.slice(at + 1, stop - 1))}"` : text.slice(at, stop);
      at = stop;
    } else if (text[at] === '"') {
      let end = at + 1;
      while (end < text.length && text[end] !== '"' && text[end] !== "\n")
        end += text[end] === "\\" ? 2 : 1;
      out += strings ? `"${blank(text.slice(at + 1, end))}"` : text.slice(at, end + 1);
      at = end + 1;
    } else {
      out += text[at];
      at += 1;
    }
  }
  return out.slice(0, text.length);
}

function closingBrace(masked, open) {
  let depth = 0;
  for (let at = open; at < masked.length; at += 1) {
    if (masked[at] === "{") depth += 1;
    else if (masked[at] === "}") {
      depth -= 1;
      if (depth === 0) return at;
    }
  }
  return masked.length - 1;
}

export function functionsOf(text) {
  const masked = maskSource(text);
  const code = maskSource(text, { strings: false });
  const functions = new Map();
  for (const match of masked.matchAll(/\bfunc[ \t]+(\w+)[^{]*\{/gu)) {
    const open = match.index + match[0].length - 1;
    const close = closingBrace(masked, open);
    functions.set(match[1], {
      body: code.slice(open, close + 1),
      masked: masked.slice(open, close + 1),
    });
  }
  return functions;
}

export function featureUiTests(files, read) {
  return files
    .map((file) => [file, TEST_FILE.exec(file)?.[1]])
    .filter(([, className]) => className && !OWN_STEP_CLASSES.includes(className))
    .flatMap(([file, className]) =>
      [...functionsOf(read(file)).keys()]
        .filter((name) => name.startsWith("test"))
        .map((name) => ({ id: `${UI_TEST_TARGET}/${className}/${name}` })),
    );
}

const MEMBER =
  /\b(?:func[ \t]+(\w+)[^{}]*\{|var[ \t]+(\w+)[ \t]*:[^={}\n]*\{|(?:let|var)[ \t]+(\w+)[^={}\n]*=[^\n]*)/gu;
const RUN_AROUND_EVERY_TEST = ["setUp", "setUpWithError", "tearDown", "tearDownWithError"];

export function membersOf(text) {
  const masked = maskSource(text);
  const code = maskSource(text, { strings: false });
  const members = new Map();
  for (let at = 0; at < masked.length; ) {
    MEMBER.lastIndex = at;
    const match = MEMBER.exec(masked);
    if (!match) break;
    const name = match[1] ?? match[2] ?? match[3];
    const stop = match[3]
      ? match.index + match[0].length
      : closingBrace(masked, match.index + match[0].length - 1) + 1;
    const own = members.get(name);
    const piece = code.slice(match.index, stop).replace(/\s+/gu, " ");
    members.set(name, {
      code: own ? `${own.code}\n${piece}` : piece,
      words: new Set([
        ...(own?.words ?? []),
        ...(masked.slice(match.index, stop).match(/[A-Za-z_]\w*/gu) ?? []),
      ]),
    });
    at = stop;
  }
  return members;
}

export function everythingRunBy(name, members) {
  const used = new Set();
  const queue = [name, ...RUN_AROUND_EVERY_TEST.filter((each) => members.has(each))];
  while (queue.length > 0) {
    const next = queue.pop();
    if (used.has(next)) continue;
    used.add(next);
    for (const word of members.get(next).words)
      if (!used.has(word) && !word.startsWith("test") && members.has(word)) queue.push(word);
  }
  return [...used]
    .sort()
    .map((each) => members.get(each).code)
    .join("\n");
}

const UNIT_PREFIX = (className) => (className === END_TO_END_CLASS ? "e2e:" : "ui:");

export function changedTests({ changed, files, read, before }) {
  const touched = changed.filter(
    (file) => file.startsWith(UI_TESTS_DIR) && file.endsWith(".swift"),
  );
  if (touched.length === 0) return [];
  const testFiles = files.filter((file) => {
    const className = TEST_FILE.exec(file)?.[1];
    return className && className !== AUDIT_CLASS;
  });
  const supportFiles = [...new Set([...files, ...touched])].filter(
    (file) => file.startsWith(UI_TESTS_DIR) && file.endsWith(".swift") && !TEST_FILE.test(file),
  );
  const supportChanged = touched.some((file) => supportFiles.includes(file));
  const shared = (source) => supportFiles.flatMap((file) => [...membersOf(source(file) ?? "")]);
  const sharedNow = shared(read);
  const sharedBefore = supportChanged ? shared(before) : sharedNow;
  const found = [];
  for (const file of testFiles) {
    if (!supportChanged && !touched.includes(file)) continue;
    const className = TEST_FILE.exec(file)[1];
    const own = membersOf(read(file));
    const now = new Map([...sharedNow, ...own]);
    const then = new Map([...sharedBefore, ...membersOf(before(file) ?? "")]);
    for (const name of [...own.keys()].filter((each) => each.startsWith("test"))) {
      const unit = `${UNIT_PREFIX(className)}${UI_TEST_TARGET}/${className}/${name}`;
      if (!then.has(name)) found.push({ unit, why: "new" });
      else if (then.get(name).code !== now.get(name).code) found.push({ unit, why: "changed" });
      else if (everythingRunBy(name, then) !== everythingRunBy(name, now))
        found.push({ unit, why: "helper" });
    }
  }
  const order = ["new", "changed", "helper"];
  return found.sort((a, b) => order.indexOf(a.why) - order.indexOf(b.why));
}

export const UI_TEST_MAP = "clients/apple/ui-test-map.json";

export function guardingTests({ changed, map }) {
  const units = (map.beforeMerge ?? [])
    .filter((guard) => guard.changed.some((file) => changed.includes(file)))
    .flatMap((guard) => guard.tests.map((test) => `ui:${test}`));
  return [...new Set(units)].map((unit) => ({ unit, why: "guard" }));
}

export const PULL_REQUEST_TEST_SECONDS = 8 * 60;
export const SECONDS_WHEN_NEVER_MEASURED = { ui: 30, e2e: 70 };
export const BACKEND_START_SECONDS = 120;

export function fitInTime(tests, seconds = {}, limit = PULL_REQUEST_TEST_SECONDS) {
  const run = [];
  const left = [];
  let used = 0;
  for (const test of tests) {
    const kind = test.unit.startsWith("e2e:") ? "e2e" : "ui";
    const startsBackend = kind === "e2e" && !run.some((each) => each.unit.startsWith("e2e:"));
    const cost =
      (seconds[test.unit] ?? SECONDS_WHEN_NEVER_MEASURED[kind]) +
      (startsBackend ? BACKEND_START_SECONDS : 0);
    if (run.length > 0 && used + cost > limit) left.push(test);
    else {
      run.push(test);
      used += cost;
    }
  }
  return { run, left, seconds: used };
}

function git(root, args) {
  return String(execFileSync("git", args, { cwd: root, maxBuffer: 64 * 1024 * 1024 }));
}

const RUNS_THE_TESTS = [
  /^\.github\/workflows\/apple\.yml$/u,
  /^scripts\/ci\/(?:apple-ui-tests|iphone-suite)\.mjs$/u,
  /^clients\/apple\/scripts\/(?:ready-simulator|suite-build|suite-machine)\.sh$/u,
];

export function smokeTest({ changed, files, read }, seconds = {}) {
  if (!changed.some((file) => RUNS_THE_TESTS.some((pattern) => pattern.test(file)))) return [];
  const units = featureUiTests(files, read).map((test) => `ui:${test.id}`);
  const shortest = units
    .filter((unit) => seconds[unit] > 0)
    .sort((a, b) => seconds[a] - seconds[b] || a.localeCompare(b))[0];
  return [shortest ?? units[0]].filter(Boolean).map((unit) => ({ unit, why: "smoke" }));
}

const DRAWS_THE_MAC_WINDOWS = [
  /^\.github\/workflows\/apple\.yml$/u,
  /^clients\/apple\/Sources\/HimawariMacUI\//u,
  /^clients\/apple\/Sources\/[^/]+\/(?:.+\/)?Mac\//u,
  /^clients\/apple\/Sources\/HimawariDesign\/Generated\//u,
  /^clients\/apple\/App\/macOS\//u,
  /^clients\/apple\/scripts\/mac-ui-review\.sh$/u,
];

export function touchesTheMacWindows(changed) {
  return changed.some((file) => DRAWS_THE_MAC_WINDOWS.some((pattern) => pattern.test(file)));
}

function measuredSeconds(root) {
  try {
    return createStateStore({ cwd: root }).load().state.seconds;
  } catch (error) {
    process.stderr.write(`UI_TESTS_SECONDS_UNREADABLE ${error.message}\n`);
    return {};
  }
}

export function pullRequestTests(root, base, head, seconds = measuredSeconds(root)) {
  const files = git(root, ["ls-files", "-z", "--", APPLE_ROOT]).split("\0").filter(Boolean);
  const changed = git(root, ["diff", "--name-only", "--no-renames", "-z", base, head])
    .split("\0")
    .filter(Boolean);
  const read = (file) => {
    try {
      return readFileSync(path.join(root, file), "utf8");
    } catch {
      return "";
    }
  };
  const before = (file) => {
    try {
      return git(root, ["show", `${base}:${file}`]);
    } catch {
      return "";
    }
  };
  const guards = guardingTests({ changed, map: JSON.parse(read(UI_TEST_MAP) || "{}") });
  const guarded = new Set(guards.map((test) => test.unit));
  const own = [
    ...guards,
    ...changedTests({ changed, files, read, before }).filter((test) => !guarded.has(test.unit)),
  ];
  const chosen = own.length > 0 ? own : smokeTest({ changed, files, read }, seconds);
  return { ...fitInTime(chosen, seconds), macWindows: touchesTheMacWindows(changed) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [base, head] = process.argv.slice(2);
  if (!base || !head) {
    process.stderr.write("usage: apple-ui-tests.mjs <base> <head>\n");
    process.exit(64);
  }
  const { run, left, seconds, macWindows } = pullRequestTests(process.cwd(), base, head);
  process.stdout.write(
    `units=${JSON.stringify(run.map((test) => test.unit))}\nmac_windows=${macWindows}\n`,
  );
  process.stderr.write(
    `UI_TESTS_CHOSEN ${run.length} left=${left.length} seconds=${Math.round(seconds)}\n`,
  );
  for (const test of run) process.stderr.write(`UI_TEST_RUN ${test.why} ${test.unit}\n`);
  for (const test of left) process.stderr.write(`UI_TEST_LEFT_FOR_MAIN ${test.why} ${test.unit}\n`);
}
