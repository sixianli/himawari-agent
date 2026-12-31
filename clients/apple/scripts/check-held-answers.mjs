import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { codeOnly } from "./check-swift-names.mjs";

const appleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FUNCTION = /\bfunc\s+`?\w+`?/gu;
const WAITS = /\bwith(?:Checked|Unsafe)(?:Throwing)?Continuation\s*\{/gu;
const LOCKED = /\.withLock\s*(?:\(\s*)?\{/gu;

function swiftFiles(directory, found = []) {
  for (const name of readdirSync(directory)) {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) swiftFiles(full, found);
    else if (name.endsWith(".swift")) found.push(full);
  }
  return found;
}

function closing(code, open) {
  let depth = 0;
  for (let index = open; index < code.length; index += 1) {
    if (code[index] === "{") depth += 1;
    else if (code[index] === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return code.length;
}

function blocks(code, pattern, from, to) {
  return [...code.slice(from, to).matchAll(pattern)].map((match) => {
    const open = from + match.index + match[0].length - 1;
    return { start: from + match.index, open, end: closing(code, open) };
  });
}

export function findAnswersHeldTooLate(source) {
  const code = codeOnly(source);
  const lines = new Set();
  for (const match of code.matchAll(FUNCTION)) {
    const open = code.indexOf("{", match.index);
    if (open < 0) continue;
    const end = closing(code, open);
    for (const wait of blocks(code, WAITS, open, end)) {
      const lockedBefore = blocks(code, LOCKED, open, wait.start).length > 0;
      const [held] = blocks(code, LOCKED, wait.open, wait.end);
      if (!lockedBefore || !held) continue;
      if (/\bif\b|\bguard\b/u.test(code.slice(held.open, held.end))) continue;
      lines.add(code.slice(0, wait.start).split("\n").length);
    }
  }
  return [...lines];
}

export function checkHeldAnswers(root = appleRoot) {
  return swiftFiles(path.join(root, "Tests")).flatMap((file) =>
    findAnswersHeldTooLate(readFileSync(file, "utf8")).map((line) => ({
      file: path.relative(root, file),
      line,
    })),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = checkHeldAnswers();
  for (const { file, line } of problems)
    process.stdout.write(`HELD_ANSWER_TOO_LATE ${file}:${line}\n`);
  if (problems.length > 0) {
    process.stdout.write(
      "替身先在锁里记下“被调用了”，之后才另外上锁存下等着放行的那一头；测试在中间放行，信号就丢了，会永远等。把记下和存下放进同一次上锁。\n",
    );
    process.exitCode = 1;
  } else process.stdout.write("HELD_ANSWERS_PASSED\n");
}
