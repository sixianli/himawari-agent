#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ALLOWLIST_PATH = "scripts/whole-file-reads-allowed.json";
export const SCOPES = [
  "packages/persistence-sqlite/src/",
  "apps/admin-cli/src/",
  "scripts/delivery-mode/packet-template/maintenance/",
  "scripts/delivery-mode/packet-template/s0-db/",
  "scripts/delivery-mode/packet-template/systemd/",
  "scripts/delivery-mode/rollback-remote.py",
  "scripts/delivery-mode/release-cleanup-remote.py",
  "scripts/operations/",
  "scripts/disk-hygiene/",
];
const SCRIPT_FILE = /\.(?:ts|mts|mjs|js|py)$/;
const SKIPPED_FILE =
  /(?:^|\/)(?:test_[^/]*\.py|verify-[^/]*fixtures[^/]*|[^/]*\.test\.[^/]*)$|\/fixtures\//;
const NODE_CALL = /\b(readFileSync|readFile)\s*\(/g;
const PYTHON_CALL = /\.(read_bytes|read)\(\s*\)/g;

export function inScope(file) {
  return (
    SCOPES.some((scope) => file.startsWith(scope)) &&
    SCRIPT_FILE.test(file) &&
    !SKIPPED_FILE.test(file)
  );
}

function closingParenthesis(text, open) {
  let depth = 0;
  let quote = null;
  for (let index = open; index < text.length; index += 1) {
    const character = text[index];
    if (quote) {
      if (character === "\\") index += 1;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") quote = character;
    else if (character === "(" || character === "[" || character === "{") depth += 1;
    else if (character === ")" || character === "]" || character === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function topLevelArguments(inside) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let index = 0; index < inside.length; index += 1) {
    const character = inside[index];
    if (quote) {
      if (character === "\\") index += 1;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") quote = character;
    else if ("([{".includes(character)) depth += 1;
    else if (")]}".includes(character)) depth -= 1;
    else if (character === "," && depth === 0) {
      parts.push(inside.slice(start, index).trim());
      start = index + 1;
    }
  }
  const last = inside.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

function readsText(options) {
  return (
    /utf-?8|encoding\s*:\s*["'`](?!null)/i.test(options) && !/encoding\s*:\s*null/.test(options)
  );
}

export function wholeFileReads(file, text) {
  const found = [];
  const line = (offset) => text.slice(0, offset).split("\n").length;
  if (file.endsWith(".py")) {
    for (const match of text.matchAll(PYTHON_CALL)) {
      const lineStart = text.lastIndexOf("\n", match.index) + 1;
      const lineEnd = text.indexOf("\n", match.index);
      const source = text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd);
      if (
        match[1] === "read" &&
        !/\b(open|fdopen|extractfile|Path)\b|stream|source|handle/.test(source)
      )
        continue;
      found.push({ file, line: line(match.index), call: source.trim() });
    }
    return found;
  }
  for (const match of text.matchAll(NODE_CALL)) {
    const open = match.index + match[0].length - 1;
    const close = closingParenthesis(text, open);
    if (close === -1) continue;
    const call = text.slice(match.index, close + 1);
    const parts = topLevelArguments(text.slice(open + 1, close));
    const precededByMember = text[match.index - 1] === ".";
    if (precededByMember && match[1] === "readFile") {
      if (parts.length === 0 || (parts.length === 1 && !readsText(parts[0])))
        found.push({ file, line: line(match.index), call });
      continue;
    }
    if (parts.length === 1 || (parts.length >= 2 && !readsText(parts[1])))
      found.push({ file, line: line(match.index), call });
  }
  return found;
}

export function check(files, readSource, allowlist) {
  const problems = [];
  const seen = new Map();
  for (const file of files.filter(inScope)) {
    for (const read of wholeFileReads(file, readSource(file))) {
      const allowed = (allowlist[file] ?? []).find((entry) => entry.call === read.call);
      if (!allowed) {
        problems.push(`WHOLE_FILE_READ ${read.file}:${read.line} ${read.call}`);
        continue;
      }
      const key = `${file}\u0000${allowed.call}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  }
  for (const [file, entries] of Object.entries(allowlist)) {
    for (const entry of entries) {
      const expected = entry.count ?? 1;
      const found = seen.get(`${file}\u0000${entry.call}`) ?? 0;
      if (typeof entry.reason !== "string" || entry.reason.trim().length < 4)
        problems.push(`WHOLE_FILE_READ_ALLOWLIST_REASON_MISSING ${file} ${entry.call}`);
      if (found === 0) problems.push(`WHOLE_FILE_READ_ALLOWLIST_STALE ${file} ${entry.call}`);
      else if (found !== expected)
        problems.push(
          `WHOLE_FILE_READ_ALLOWLIST_COUNT ${file} ${entry.call} allowed=${expected} found=${found}`,
        );
    }
  }
  return problems;
}

function main() {
  const files = execFileSync("git", ["ls-files", ...SCOPES], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  const allowlist = JSON.parse(readFileSync(path.join(root, ALLOWLIST_PATH), "utf8"));
  const problems = check(files, (file) => readFileSync(path.join(root, file), "utf8"), allowlist);
  if (problems.length > 0) {
    process.stderr.write(`${problems.join("\n")}\n`);
    process.stderr.write(
      `WHOLE_FILE_READ_HELP 数据库、快照、备份这类会长大的文件要分块读（Node 一次读不了超过 2 GiB 的文件，I-261211-ba0u）。确实只读小文件（配置、清单、unit）时，把这次调用原样写进 ${ALLOWLIST_PATH}，并写明为什么它不会变大\n`,
    );
    process.exit(1);
  }
  process.stdout.write("WHOLE_FILE_READS passed\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
