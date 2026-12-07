import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const DIRECTIVE =
  /^(?:#!|\/\/\/\s*<reference|\/\/\s*@ts-|\/\*\s*@ts-|.*\b(?:biome-ignore|eslint-disable|eslint-enable|@ts-expect-error|@ts-ignore|@ts-nocheck|@ts-check|noqa|type:\s*ignore|pragma|shellcheck|swiftlint:|swift-format-ignore|swift-tools-version|istanbul ignore|c8 ignore|v8 ignore|prettier-ignore|@vitest-environment|@jsx|SPDX-License-Identifier|Copyright|@license|@preserve|sourceMappingURL)\b|^\/\/\s*(?:ruleid|todoruleid|ok):)/i;

const SCRIPT_KIND = {
  ".ts": ts.ScriptKind.TS,
  ".mts": ts.ScriptKind.TS,
  ".cts": ts.ScriptKind.TS,
  ".tsx": ts.ScriptKind.TSX,
  ".js": ts.ScriptKind.JS,
  ".mjs": ts.ScriptKind.JS,
  ".cjs": ts.ScriptKind.JS,
  ".jsx": ts.ScriptKind.JSX,
};

export function languageOf(path) {
  const match = /\.[A-Za-z0-9]+$/.exec(path);
  const ext = match ? match[0].toLowerCase() : "";
  if (ext in SCRIPT_KIND) return { family: "script", ext };
  if (ext === ".swift") return { family: "swift", ext };
  if (ext === ".py") return { family: "hash", ext };
  if (ext === ".sh" || ext === ".bash") return { family: "hash", ext };
  return null;
}

function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}

function lineOf(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

const LITERAL_KINDS = new Set([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.JsxText,
]);

function scriptComments(text, ext) {
  const source = ts.createSourceFile(
    `file${ext}`,
    text,
    ts.ScriptTarget.Latest,
    false,
    SCRIPT_KIND[ext],
  );
  const seen = new Map();
  const collect = (ranges) => {
    for (const range of ranges ?? []) seen.set(range.pos, { start: range.pos, end: range.end });
  };
  const literals = [];
  const visit = (node) => {
    if (LITERAL_KINDS.has(node.kind)) literals.push([node.getStart(source), node.end]);
    collect(ts.getLeadingCommentRanges(text, node.pos));
    collect(ts.getTrailingCommentRanges(text, node.end));
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);
  return [...seen.values()]
    .filter(({ start }) => !literals.some(([from, to]) => start > from && start < to))
    .sort((a, b) => a.start - b.start);
}

function swiftComments(text) {
  const found = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "#" && /^#+"/.test(text.slice(i, i + 8))) {
      const hashes = /^#+/.exec(text.slice(i))[0];
      const open = i + hashes.length;
      const close = (text.startsWith('"""', open) ? '"""' : '"') + hashes;
      const end = text.indexOf(close, open + 1);
      i = end < 0 ? text.length : end + close.length;
    } else if (c === '"') {
      if (text.startsWith('"""', i)) {
        const end = text.indexOf('"""', i + 3);
        i = end < 0 ? text.length : end + 3;
      } else {
        i += 1;
        while (i < text.length && text[i] !== '"' && text[i] !== "\n")
          i += text[i] === "\\" ? 2 : 1;
        i += 1;
      }
    } else if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      found.push({ start: i, end: end < 0 ? text.length : end });
      i = end < 0 ? text.length : end;
    } else if (c === "/" && text[i + 1] === "*") {
      let depth = 1;
      let j = i + 2;
      while (j < text.length && depth > 0) {
        if (text.startsWith("/*", j)) {
          depth += 1;
          j += 2;
        } else if (text.startsWith("*/", j)) {
          depth -= 1;
          j += 2;
        } else j += 1;
      }
      found.push({ start: i, end: j });
      i = j;
    } else i += 1;
  }
  return found;
}

function hashComments(text, ext) {
  const found = [];
  let i = 0;
  let quote = null;
  let triple = null;
  while (i < text.length) {
    const c = text[i];
    if (triple) {
      if (text.startsWith(triple, i)) {
        i += 3;
        triple = null;
      } else i += text[i] === "\\" ? 2 : 1;
      continue;
    }
    if (quote) {
      if (c === "\\" && quote !== "'") i += 2;
      else if (c === "\\" && ext === ".py") i += 2;
      else {
        if (c === quote) quote = null;
        else if (c === "\n" && ext === ".py") quote = null;
        i += 1;
      }
      continue;
    }
    if (ext === ".py" && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
      triple = text.slice(i, i + 3);
      i += 3;
    } else if (c === '"' || c === "'") {
      if (ext !== ".py" && c === "'" && /[A-Za-z0-9]/.test(text[i - 1] ?? "")) {
        i += 1;
        continue;
      }
      quote = c;
      i += 1;
    } else if (c === "#") {
      const before = text[i - 1];
      const startsToken = i === 0 || /[\s;|&()]/.test(before);
      if (ext !== ".py" && (!startsToken || text[i + 1] === "{" || text[i - 1] === "$")) {
        i += 1;
        continue;
      }
      const end = text.indexOf("\n", i);
      found.push({ start: i, end: end < 0 ? text.length : end });
      i = end < 0 ? text.length : end;
    } else i += 1;
  }
  return found;
}

export function findComments(path, text = readFileSync(path, "utf8")) {
  const language = languageOf(path);
  if (!language) return [];
  const ranges =
    language.family === "script"
      ? scriptComments(text, language.ext)
      : language.family === "swift"
        ? swiftComments(text)
        : hashComments(text, language.ext);
  const starts = lineStarts(text);
  return ranges
    .map(({ start, end }) => ({
      start,
      end,
      line: lineOf(starts, start),
      endLine: lineOf(starts, Math.max(start, end - 1)),
      text: text.slice(start, end),
    }))
    .filter((comment) => !DIRECTIVE.test(comment.text.trim()))
    .filter((comment) => !(comment.line === 1 && comment.text.startsWith("#!")));
}

export const FROZEN_COPIES = [
  "scripts/delivery-mode/packet-template/",
  "test/qualification/evidence/",
];

export function scannedFiles(root) {
  return execFileSync("git", ["ls-files", "-z"], { cwd: root })
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .filter((file) => languageOf(file) !== null)
    .filter((file) => !FROZEN_COPIES.some((prefix) => file.startsWith(prefix)));
}

export function commentsIn(root, files = scannedFiles(root)) {
  const found = [];
  for (const file of files) {
    const absolute = path.join(root, file);
    let size;
    try {
      size = statSync(absolute).size;
    } catch {
      continue;
    }
    if (size > 2_000_000) continue;
    for (const comment of findComments(file, readFileSync(absolute, "utf8"))) {
      found.push({ file, line: comment.line, text: comment.text });
    }
  }
  return found;
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const found = commentsIn(root);
  for (const { file, line, text } of found) {
    console.error(`CODE_COMMENT ${file}:${line} ${text.split("\n")[0].slice(0, 120)}`);
  }
  if (found.length > 0) {
    console.error(
      `CODE_COMMENTS_FOUND ${found.length}: delete them; say intent with names, structure and tests, and put reasons in the commit message or an ADR. Tool directives (biome-ignore, @ts-expect-error, noqa, shebang, swift-tools-version, semgrep ruleid) are allowed.`,
    );
    return 1;
  }
  console.log("CODE_COMMENTS_NONE");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
