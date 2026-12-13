#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ALLOWLIST_PATH = "scripts/attachment-clipping-allowed.json";
export const SCOPES = ["apps/", "packages/", "clients/apple/Sources/", "clients/apple/scripts/"];
const SOURCE_FILE = /\.(?:ts|mts|mjs|js|swift|py)$/;
const SKIPPED_FILE = /(?:^|\/)(?:test|tests|Tests|fixtures)\/|\.test\.[^/]+$/;
export const CLIPPING = [
  /CHAT_ATTACHMENT_TEXT_CHARACTERS/g,
  /\btextCharacters\b/g,
  /MessageAttachments\.clip\(/g,
  /\bfunc clip\(_/g,
  /truncated=\\?"1\\?"/g,
];

export function inScope(file) {
  return (
    SCOPES.some((scope) => file.startsWith(scope)) &&
    SOURCE_FILE.test(file) &&
    !SKIPPED_FILE.test(file) &&
    file !== "scripts/check-attachment-clipping.mjs"
  );
}

export function clippingSites(text) {
  return CLIPPING.reduce((total, pattern) => total + [...text.matchAll(pattern)].length, 0);
}

export function check(files, readSource, allowlist) {
  const problems = [];
  const found = new Map();
  for (const file of files.filter(inScope)) {
    const count = clippingSites(readSource(file));
    if (count > 0) found.set(file, count);
  }
  for (const [file, count] of found) {
    const allowed = allowlist[file] ?? 0;
    if (count > allowed)
      problems.push(`ATTACHMENT_CLIPPING ${file} allowed=${allowed} found=${count}`);
  }
  for (const [file, allowed] of Object.entries(allowlist)) {
    const count = found.get(file) ?? 0;
    if (count < allowed)
      problems.push(
        `ATTACHMENT_CLIPPING_ALLOWLIST_SHRINK ${file} allowed=${allowed} found=${count}`,
      );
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
      `ATTACHMENT_CLIPPING_HELP 附件不许按字符数截断后交给模型（I-261213-bbux：2.5 MB 的文件被悄悄截到 26 万字，模型只读到一半）。文件原样分块上传、放进电脑由模型按需读（ADR 0332）。${ALLOWLIST_PATH} 里是还没删的旧写法，只许减少：删掉了就把数字改小或删掉那一行\n`,
    );
    process.exit(1);
  }
  process.stdout.write("ATTACHMENT_CLIPPING passed\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
