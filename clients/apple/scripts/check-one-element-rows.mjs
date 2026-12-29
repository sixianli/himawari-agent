import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { maskSource } from "../../../scripts/ci/apple-ui-tests.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const CLOSING = { "(": ")", "{": "}" };
const LEAVES_PIECES =
  /\.accessibilityElement\(\s*children:\s*\.ignore\s*\)|\.accessibilityElement\(\s*\)/u;
const EXACT_FINGER_SIZE =
  /XCTAssertGreaterThanOrEqual\((?:[^,()]|\([^()]*\))+,\s*44\b|\.(?:width|height)\s*>=\s*44\b/gu;

function swiftFiles(directory, found = []) {
  for (const name of readdirSync(directory)) {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) swiftFiles(full, found);
    else if (name.endsWith(".swift")) found.push(full);
  }
  return found;
}

function closing(source, open) {
  let depth = 0;
  for (let at = open; at < source.length; at += 1) {
    if (source[at] === source[open]) depth += 1;
    else if (source[at] === CLOSING[source[open]]) {
      depth -= 1;
      if (depth === 0) return at + 1;
    }
  }
  return source.length;
}

function modifiersAfter(source, from) {
  let at = from;
  for (;;) {
    const next = /^\s*(?:\.\w+|\w+\s*:)?\s*(?=[({])|^\s*\.\w+/u.exec(source.slice(at));
    if (!next) return source.slice(from, at);
    at += next[0].length;
    if (source[at] === "(" || source[at] === "{") at = closing(source, at);
  }
}

const lineOf = (source, at) => source.slice(0, at).split("\n").length;

export function findRowsReadTwice(source, file) {
  const masked = maskSource(source);
  return [...masked.matchAll(/\bLabeledContent\s*(?=[({])/gu)]
    .filter((match) =>
      LEAVES_PIECES.test(modifiersAfter(masked, match.index + "LabeledContent".length)),
    )
    .map((match) => `LABELED_ROW_READ_TWICE ${file}:${lineOf(masked, match.index)}`);
}

export function findExactFingerSizes(source, file) {
  const masked = maskSource(source);
  return [...masked.matchAll(EXACT_FINGER_SIZE)].map(
    (match) => `FINGER_SIZE_COMPARED_EXACTLY ${file}:${lineOf(masked, match.index)}`,
  );
}

export function checkOneElementRows(root = repositoryRoot) {
  const check = (directory, find) =>
    swiftFiles(path.join(root, directory)).flatMap((file) =>
      find(readFileSync(file, "utf8"), path.relative(root, file).split(path.sep).join("/")),
    );
  return [
    ...check("clients/apple/Sources", findRowsReadTwice),
    ...check("clients/apple/App/UITests", findExactFingerSizes),
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkOneElementRows();
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error(
      "LABELED_ROW_READ_TWICE：LabeledContent 上写 .accessibilityElement(children: .ignore)，系统仍会留下里面的值，读屏列表里同一个值出现两次；要整行只有一个读屏元素，用 HStack 自己排。",
    );
    console.error(
      "FINGER_SIZE_COMPARED_EXACTLY：系统报的高度会是 43.99999999999994，直接和 44 比会误红；用 DemoApp.isFingerSized。",
    );
    process.exit(1);
  }
}
