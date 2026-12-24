#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ALLOWLIST_PATH = "scripts/test-clock-limits-allowed.json";
const TEST_FILE = /\.test\.(?:ts|mts|mjs)$/;
const OWN_TEST = "test/tooling/test-clock-limits.test.mjs";
const CLOCK = String.raw`(?:Date|performance)\.now\(\)`;
const AT_MOST = String.raw`\.\s*toBeLessThan(?:OrEqual)?\(`;
const MEASURED_IN_PLACE = new RegExp(
  String.raw`expect(?:\.soft)?\(\s*${CLOCK}\s*-[^;]*?\)\s*${AT_MOST}`,
  "g",
);
const MEASURED_BEFORE = new RegExp(String.raw`\bconst (\w+)(?:: \w+)? =\s*${CLOCK}\s*-`, "g");
const FAKE_TIMERS = /\buseFakeTimers\(/;
const COUNTED_WAIT = /\bfor \(let (\w+) = 0;\s*\1 < [\w.]+ && /g;

export function countedWaits(text) {
  return FAKE_TIMERS.test(text) ? [...text.matchAll(COUNTED_WAIT)].length : 0;
}

export function clockLimits(text) {
  const names = new Set([...text.matchAll(MEASURED_BEFORE)].map((match) => match[1]));
  const named = [...names].reduce(
    (total, name) =>
      total +
      [
        ...text.matchAll(
          new RegExp(String.raw`expect(?:\.soft)?\(\s*${name}\s*\)\s*${AT_MOST}`, "g"),
        ),
      ].length,
    0,
  );
  return [...text.matchAll(MEASURED_IN_PLACE)].length + named;
}

export function check(files, readSource, allowlist) {
  const found = new Map(
    files
      .filter((file) => TEST_FILE.test(file) && file !== OWN_TEST)
      .map((file) => [file, clockLimits(readSource(file))]),
  );
  const problems = files
    .filter((file) => TEST_FILE.test(file) && file !== OWN_TEST)
    .map((file) => [file, countedWaits(readSource(file))])
    .filter(([, count]) => count > 0)
    .map(([file, count]) => `TEST_COUNTED_WAIT ${file} found=${count}`);
  for (const [file, count] of found) {
    const allowed = allowlist[file] ?? 0;
    if (count > allowed)
      problems.push(`TEST_CLOCK_LIMIT ${file} allowed=${allowed} found=${count}`);
  }
  for (const [file, allowed] of Object.entries(allowlist)) {
    const count = found.get(file) ?? 0;
    if (count < allowed)
      problems.push(`TEST_CLOCK_LIMIT_ALLOWLIST_SHRINK ${file} allowed=${allowed} found=${count}`);
  }
  return problems;
}

function main() {
  const files = execFileSync("git", ["ls-files", "*.test.ts", "*.test.mts", "*.test.mjs"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
  const allowlist = JSON.parse(readFileSync(path.join(root, ALLOWLIST_PATH), "utf8"));
  const problems = check(files, (file) => readFileSync(path.join(root, file), "utf8"), allowlist);
  if (problems.length > 0) {
    process.stderr.write(`${problems.join("\n")}\n`);
    process.stderr.write(
      `TEST_CLOCK_LIMIT_HELP 测试不许断言“某一步在几秒内做完”：机器一忙就误红，会把别人的 PR 踢出合并队列。要证明“没有干等”，就把那个等待设得比测试自己的时限还长，真的干等时测试自己会超时失败；或者核对只有没干等才会出现的结果。${ALLOWLIST_PATH} 里是还没改的旧写法，只许减少：改掉了就把数字改小或删掉那一行\nTEST_COUNTED_WAIT_HELP 假时钟的测试不许用“最多转 N 圈”等一件真的读写文件的事：假时钟一瞬间就转完，机器忙时文件还没写好就误红（I-261222-pt1s）。写成一直等到条件成立，等不到由测试自己的时限拦下\n`,
    );
    process.exit(1);
  }
  process.stdout.write("TEST_CLOCK_LIMITS passed\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
