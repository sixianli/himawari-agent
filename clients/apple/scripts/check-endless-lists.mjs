import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { maskSource } from "../../../scripts/ci/apple-ui-tests.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const LOADER = "EndOfListLoader";
const LOADER_FILE = `Sources/HimawariDesign/${LOADER}.swift`;
const PAGE = /\b(?:GroupedPage|List|LazyVStack|LazyVGrid)\b\s*(?:\([^{}]*\))?\s*$/u;
const HOMEMADE =
  /\.onAppear\s*\{\s*(\w+)\s*=\s*true\s*\}\s*\.onDisappear\s*\{\s*\1\s*=\s*false\s*\}/gu;

function swiftFiles(directory, found = []) {
  for (const name of readdirSync(directory)) {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) swiftFiles(full, found);
    else if (name.endsWith(".swift")) found.push(full);
  }
  return found;
}

function matching(source, openIndex) {
  const open = source[openIndex];
  const close = open === "{" ? "}" : ")";
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    if (source[index] === open) depth += 1;
    else if (source[index] === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return source.length;
}

function enclosingBrace(source, from) {
  let depth = 0;
  for (let index = from - 1; index >= 0; index -= 1) {
    if (source[index] === "}") depth += 1;
    else if (source[index] === "{") {
      if (depth === 0) return index;
      depth -= 1;
    }
  }
  return -1;
}

function rowsAfter(source, from, end) {
  let rest = source.slice(from, end);
  for (;;) {
    rest = rest.trimStart();
    const belongsAbove = /^(?:(?:header|footer)\s*:|else\b[^{]*|\.\w+)/u.exec(rest)?.[0];
    if (!belongsAbove) return rest;
    let cursor = belongsAbove.length;
    for (;;) {
      const next = cursor + /^\s*/u.exec(rest.slice(cursor))[0].length;
      if (rest[next] !== "(" && rest[next] !== "{") break;
      cursor = matching(rest, next) + 1;
    }
    rest = rest.slice(cursor);
  }
}

export function findRowsBelowEndlessLists(source, file) {
  const masked = maskSource(source);
  const lineOf = (index) => source.slice(0, index).split("\n").length;
  const problems = [...masked.matchAll(HOMEMADE)].map(
    (match) => `ENDLESS_LIST_WITHOUT_LOADER ${file}:${lineOf(match.index)}`,
  );
  for (const match of masked.matchAll(new RegExp(`\\b${LOADER}\\b\\s*\\(`, "gu"))) {
    const at = `${file}:${lineOf(match.index)}`;
    let after = matching(masked, match.index + match[0].length - 1) + 1;
    const trailing = /^\s*\{/u.exec(masked.slice(after));
    if (trailing) after = matching(masked, after + trailing[0].length - 1) + 1;
    let open = enclosingBrace(masked, match.index);
    for (;;) {
      if (open < 0) {
        problems.push(`ENDLESS_LIST_OUTSIDE_ITS_PAGE ${at}`);
        break;
      }
      const close = matching(masked, open);
      if (rowsAfter(masked, after, close) !== "") {
        problems.push(`ROWS_BELOW_ENDLESS_LIST ${at}`);
        break;
      }
      if (PAGE.test(masked.slice(0, open))) break;
      after = close + 1;
      open = enclosingBrace(masked, open);
    }
  }
  return problems;
}

export function checkEndlessLists(root = repositoryRoot) {
  return swiftFiles(path.join(root, "clients/apple/Sources"))
    .filter((file) => !file.split(path.sep).join("/").endsWith(LOADER_FILE))
    .flatMap((file) =>
      findRowsBelowEndlessLists(
        readFileSync(file, "utf8"),
        path.relative(root, file).split(path.sep).join("/"),
      ),
    );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkEndlessLists();
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error(
      `滑到底会接着读的列表，下面不许再放别的内容，不然要滑完全部才看得到（I-261225-xap2）。只在主页面列最近几条，加一行点进单独一页；那一页里用 ${LOADER}，直接写在 GroupedPage 或 List 里，放最后。`,
    );
    process.exit(1);
  }
}
