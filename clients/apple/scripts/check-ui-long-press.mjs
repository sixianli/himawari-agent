import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "../App/UITests");
const helperFile = "DemoSceneSupport.swift";
const ownFlowFiles = new Set(["EndToEndTests.swift"]);

export function singleShotLongPresses(source) {
  return source
    .split("\n")
    .map((text, index) => ({ line: index + 1, text }))
    .filter(
      ({ text }) =>
        /\.press\(forDuration:/.test(text) && !/thenDragTo|thenHoldForDuration/.test(text),
    );
}

export function checkLongPresses(files) {
  const problems = [];
  for (const { name, source } of files) {
    if (name === helperFile || ownFlowFiles.has(name)) continue;
    for (const { line, text } of singleShotLongPresses(source)) {
      problems.push(`UI_LONG_PRESS_SINGLE_SHOT ${name}:${line} ${text.trim()}`);
    }
  }
  return problems;
}

export function readUiTestFiles(dir = root) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".swift"))
    .map((name) => ({ name, source: readFileSync(path.join(dir, name), "utf8") }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const problems = checkLongPresses(readUiTestFiles());
  for (const problem of problems) console.error(problem);
  process.exit(problems.length ? 1 : 0);
}
