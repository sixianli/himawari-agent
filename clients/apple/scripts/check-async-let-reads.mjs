import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { codeOnly } from "./check-swift-names.mjs";

const appleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STRUCT = /\bstruct\s+(\w+)([^{]*)\{/gu;
const CARRIES_A_CLOSURE = /^\s*(?:\w+(?:\(set\))?\s+)*(?:let|var)\s+\w+\s*:\s*([^={]*->[^={]*)/u;
const PROPERTY = /\b(?:let|var)\s+(\w+)\s*:\s*(\w+)\??/gu;
const READ_ON_THE_SIDE =
  /\basync\s+let\s+\w+(?:\s*:\s*[^=\n]+)?\s*=\s*(?:try[?!]?\s+)?(?:await\s+)?(?:self\.)?(\w+)\??\.(\w+)\??\./gu;

function swiftFiles(directory, found = []) {
  for (const name of readdirSync(directory)) {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) swiftFiles(full, found);
    else if (name.endsWith(".swift")) found.push(full);
  }
  return found;
}

function ownLines(code, open) {
  const lines = [""];
  let depth = 0;
  for (let index = open; index < code.length; index += 1) {
    const at = code[index];
    if (at === "}") depth -= 1;
    if (depth === 0 && index > open) break;
    if (at === "\n") lines.push("");
    else if (depth === 1 || at === "{") lines[lines.length - 1] += at;
    if (at === "{") depth += 1;
  }
  return lines;
}

export function structsThatStayPut(sources) {
  const found = new Set();
  for (const code of sources.map(codeOnly))
    for (const match of code.matchAll(STRUCT)) {
      if (/\bSendable\b/u.test(match[2])) continue;
      const held = ownLines(code, match.index + match[0].length - 1).some((line) => {
        const type = CARRIES_A_CLOSURE.exec(line)?.[1];
        return type !== undefined && !/@Sendable|@MainActor/u.test(type);
      });
      if (held) found.add(match[1]);
    }
  return found;
}

export function findReadsOnTheSide(source, stayPut) {
  const code = codeOnly(source);
  const held = new Set(
    [...code.matchAll(PROPERTY)].filter((match) => stayPut.has(match[2])).map((match) => match[1]),
  );
  return [...code.matchAll(READ_ON_THE_SIDE)]
    .filter((match) => held.has(match[1]))
    .map((match) => code.slice(0, match.index).split("\n").length);
}

export function checkAsyncLetReads(root = appleRoot) {
  const files = swiftFiles(path.join(root, "Sources")).map((file) => ({
    file: path.relative(root, file),
    source: readFileSync(file, "utf8"),
  }));
  const stayPut = structsThatStayPut(files.map(({ source }) => source));
  return files.flatMap(({ file, source }) =>
    findReadsOnTheSide(source, stayPut).map((line) => ({ file, line })),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = checkAsyncLetReads();
  for (const { file, line } of problems)
    process.stdout.write(`ASYNC_LET_READS_MAIN_ACTOR_STRUCT ${file}:${line}\n`);
  if (problems.length > 0) {
    process.stdout.write(
      "async let 右边直接读一个装着普通闭包的结构体，Mac 上编不过（non-Sendable type cannot exit main actor-isolated context）。把这次读写成同一个类型里的 async 方法，再 async let 调它。\n",
    );
    process.exitCode = 1;
  } else process.stdout.write("ASYNC_LET_READS_PASSED\n");
}
