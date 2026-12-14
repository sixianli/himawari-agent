import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  ALL_SCENES_FILES,
  APPLE_ROOT,
  AUDIT_NEUTRAL,
  BASELINE,
  DEMO_SCENES,
  demoSceneNames,
  sceneFileSets,
} from "./apple-audit-scenes.mjs";

export const UI_TESTS_DIR = "clients/apple/App/UITests/";
export const UI_TEST_TARGET = "HimawariUITests";
export const OWN_STEP_CLASSES = ["AccessibilityAuditTests", "EndToEndTests"];
const TEST_FILE = /^clients\/apple\/App\/UITests\/(\w+Tests)\.swift$/u;
const SCENE_LITERAL = /"([A-Za-z0-9][A-Za-z0-9-]*)"/gu;
const SOURCE_CASES = /SourceText\.cases\(of:\s*"(\w+)",\s*in:\s*"([^"]+)"\)/gu;

export function enumCases(source, name) {
  const start = source.indexOf(`enum ${name}: String`);
  if (start === -1) return [];
  const rest = source.slice(start);
  const body = rest.slice(0, rest.indexOf("}") === -1 ? rest.length : rest.indexOf("}"));
  return [...body.matchAll(/case [a-zA-Z]+ = "([^"]+)"/gu)].map((match) => match[1]);
}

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

export function testScenes(className, text, sceneNames, read = () => "") {
  const functions = functionsOf(text);
  const tests = [];
  for (const [name, own] of functions) {
    if (!name.startsWith("test")) continue;
    let body = own.body;
    let masked = own.masked;
    const used = new Set([name]);
    let grown = true;
    while (grown) {
      grown = false;
      for (const [helper, found] of functions) {
        if (used.has(helper) || helper.startsWith("test")) continue;
        if (new RegExp(`\\b${helper}\\(`, "u").test(masked)) {
          used.add(helper);
          body += `\n${found.body}`;
          masked += `\n${found.masked}`;
          grown = true;
        }
      }
    }
    const listed = [...body.matchAll(SOURCE_CASES)].flatMap(([, name, file]) =>
      enumCases(read(`${APPLE_ROOT}${file}`), name),
    );
    const literal = [...body.matchAll(SCENE_LITERAL)].map((match) => match[1]);
    const scenes = new Set([...listed, ...literal].filter((scene) => sceneNames.has(scene)));
    tests.push({
      id: `${UI_TEST_TARGET}/${className}/${name}`,
      scenes: scenes.size ? scenes : null,
    });
  }
  return tests;
}

export function featureUiTests(files, read) {
  const sceneNames = new Set(demoSceneNames(read(DEMO_SCENES)));
  return files
    .map((file) => [file, TEST_FILE.exec(file)?.[1]])
    .filter(([, className]) => className && !OWN_STEP_CLASSES.includes(className))
    .flatMap(([file, className]) => testScenes(className, read(file), sceneNames, read));
}

export function selectUiTests({ changed, files, read }) {
  const tests = featureUiTests(files, read);
  const every = { run: tests, skip: [], reason: "" };
  const touched = changed.filter((file) => file.startsWith(APPLE_ROOT));
  if (touched.some((file) => ALL_SCENES_FILES.some((rule) => rule.test(file))))
    return { ...every, reason: "all:project" };
  const testFiles = touched.filter((file) => file.startsWith(UI_TESTS_DIR));
  const support = testFiles.find((file) => file.endsWith(".swift") && !TEST_FILE.test(file));
  if (support) return { ...every, reason: `all:${support}` };
  const changedClasses = new Set(
    testFiles.map((file) => TEST_FILE.exec(file)?.[1]).filter(Boolean),
  );
  const sources = touched.filter(
    (file) => file !== BASELINE && !AUDIT_NEUTRAL.some((rule) => rule.test(file)),
  );
  const unindexed = sources.find((file) => !file.endsWith(".swift"));
  if (unindexed) return { ...every, reason: `all:${unindexed}` };
  const reachedScenes = new Set();
  if (sources.length > 0) {
    const sceneNames = demoSceneNames(read(DEMO_SCENES));
    for (const [scene, reached] of sceneFileSets(files, read, sceneNames))
      if (reached === null || sources.some((file) => reached.has(file))) reachedScenes.add(scene);
  }
  const picked = (test) =>
    changedClasses.has(test.id.split("/")[1]) ||
    (sources.length > 0 &&
      (test.scenes === null || [...test.scenes].some((scene) => reachedScenes.has(scene))));
  const run = tests.filter(picked);
  return {
    run,
    skip: tests.filter((test) => !picked(test)),
    reason: run.length === 0 ? "none" : run.length === tests.length ? "all:affected" : "affected",
  };
}

function git(root, args) {
  return String(execFileSync("git", args, { cwd: root, maxBuffer: 64 * 1024 * 1024 }));
}

export function uiTestSelection(root, base, head) {
  const files = git(root, ["ls-files", "-z", "--", APPLE_ROOT]).split("\0").filter(Boolean);
  const read = (file) => {
    try {
      return readFileSync(path.join(root, file), "utf8");
    } catch {
      return "";
    }
  };
  if (base === "--all") {
    const tests = featureUiTests(files, read);
    return { run: tests, skip: [], reason: "all:requested" };
  }
  const changed = git(root, ["diff", "--name-only", "-z", base, head]).split("\0").filter(Boolean);
  return selectUiTests({ changed, files, read });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [base, head] = process.argv.slice(2);
  if (!base || (base !== "--all" && !head)) {
    console.error("usage: apple-ui-tests.mjs <base> <head> | --all");
    process.exit(2);
  }
  const { run, skip, reason } = uiTestSelection(process.cwd(), base, head);
  console.log(`run=${run.length > 0}`);
  console.log(`skip=${skip.map((test) => `-skip-testing:${test.id}`).join(" ")}`);
  console.error(`UI_TESTS_SELECTED ${run.length}/${run.length + skip.length} reason=${reason}`);
  for (const test of run) console.error(`UI_TEST_RUN ${test.id}`);
}
