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

const WAITED_EXACTLY = new RegExp(
  String.raw`expect(?:\.soft)?\(\s*${CLOCK}\s*-[^;]*?\)\s*\.\s*toBeGreaterThan(?:OrEqual)?\([^;]*?[A-Za-z][^;]*?\);`,
  "g",
);

export function exactWaits(text) {
  return [...text.matchAll(WAITED_EXACTLY)].map(
    (match) => text.slice(0, match.index).split("\n").length,
  );
}

const REAL_MACHINE = "test/integration/";
const FAST_ENOUGH =
  /expect(?:\.soft)?\(\s*(?:perSecond|\w+PerSecond)\s*\)\s*\.\s*toBeGreaterThan(?:OrEqual)?\(/g;

export function speedLimits(file, text) {
  return file.startsWith(REAL_MACHINE) ? [...text.matchAll(FAST_ENOUGH)].length : 0;
}

const DECLARED = /\bfunction (\w+)\(|\bconst (\w+) = (?:async )?\([^)]*\)[^=\n]*=>/g;
const READS_THE_CLOCK = new RegExp(CLOCK);

function helpersWithAClock(text) {
  return [...text.matchAll(DECLARED)]
    .filter((declared) => {
      const start = text.slice(declared.index).search(declared[1] ? /\{\n/ : /=>/);
      const from = declared.index + start + (declared[1] ? 0 : 2);
      const body = text.slice(from).match(/^\s*/)[0].length + from;
      return start >= 0 && READS_THE_CLOCK.test(loopBody(text, body));
    })
    .map((declared) => declared[1] ?? declared[2]);
}

function measuredByAHelper(text) {
  return helpersWithAClock(text).reduce(
    (total, name) =>
      total +
      [
        ...text.matchAll(
          new RegExp(
            String.raw`expect(?:\.soft)?\(\s*(?:await\s+)?${name}\([^;]*?\)\s*\)\s*${AT_MOST}`,
            "g",
          ),
        ),
      ].length,
    0,
  );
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
  return [...text.matchAll(MEASURED_IN_PLACE)].length + named + measuredByAHelper(text);
}

const SWIFT_TESTS = "clients/apple/Tests/";
const SWIFT_AT_MOST =
  /#(?:expect|require)\([^\n]*?(?:<=?\s*(?:Duration)?\.(?:seconds|milliseconds)\(|\btimeIntervalSince(?:Now)?\b[^\n]*?\s<=?\s)/gu;
const SWIFT_SHORT_PATIENCE =
  /\b\w*Patience\([^()]*?(?:Seconds: 0?\.\d|\.milliseconds\(|\.seconds\(0?\.\d)/gu;

const SWIFT_CLOCK = String.raw`(?:\bDate\(\)|\b\w*[cC]lock\.now\b)`;
const SWIFT_WAIT_WITH_A_DEADLINE = new RegExp(
  String.raw`^[^\n#]*(?:${SWIFT_CLOCK} [<>]=? |[<>]=? ${SWIFT_CLOCK}|\bfor _ in 0 ?\.\.[.<] ?[\d_]+ where !)`,
  "gmu",
);

export function swiftClockLimits(text) {
  return [SWIFT_AT_MOST, SWIFT_SHORT_PATIENCE, SWIFT_WAIT_WITH_A_DEADLINE].reduce(
    (total, shape) => total + [...text.matchAll(shape)].length,
    0,
  );
}

const COUNTED_LOOP =
  /for \(let (\w+) = 0; \1 < [\w.]+( && [^;]*)?; (?:\1 \+= 1|\1\+\+|\+\+\1)\)\s*/g;
const TURN = /advanceTimers|setImmediate|Promise\.resolve\(\)/;
const FILE_READ = /await (?:\w+\()?(?:lstat|stat|access|readFile)\(/;

function loopBody(text, start) {
  if (text[start] !== "{") return text.slice(start, text.indexOf(";", start) + 1);
  let depth = 0;
  for (let end = start; end < text.length; end += 1) {
    if (text[end] === "{") depth += 1;
    if (text[end] === "}") depth -= 1;
    if (depth === 0) return text.slice(start, end + 1);
  }
  return text.slice(start);
}

export function turnCountWaits(text) {
  return [...text.matchAll(COUNTED_LOOP)]
    .filter((loop) => {
      const body = loopBody(text, loop.index + loop[0].length);
      return TURN.test(body) && (loop[2] !== undefined || FILE_READ.test(body));
    })
    .map((loop) => text.slice(0, loop.index).split("\n").length);
}

const STARTED_THEN_SLEPT =
  /^[ \t]*const \w+ = (?!await\b)[\w.]+\([^;=]*?\);\n\s*await new Promise(?:<\w+>)?\(\((\w+)\) => setTimeout\(\1, [\d_]+\)\);\n\s*await /gmu;

export function guessedHeadStarts(text) {
  return [...text.matchAll(STARTED_THEN_SLEPT)].map(
    (match) => text.slice(0, match.index).split("\n").length,
  );
}

const TOUCHED_THEN_SLEPT_THEN_GAVE_BACK =
  /(?:type: "(?:press|tap)"|\btouching\()[^;]*;\n\s*await (?:pause\([\d_]+\)|new Promise(?:<\w+>)?\(\((\w+)\) => setTimeout\(\1, [\d_]+\)\));\n\s*(?:await becomes\("view"\)|\w+(?:\.\w+)*\.send\(\{ type: "control", mode: "view")/gu;

export function guessedLanding(text) {
  return [...text.matchAll(TOUCHED_THEN_SLEPT_THEN_GAVE_BACK)].map(
    (match) => text.slice(0, match.index).split("\n").length,
  );
}

export function check(files, readSource, allowlist) {
  const sources = files
    .filter((file) => TEST_FILE.test(file) && file !== OWN_TEST)
    .map((file) => [file, readSource(file)]);
  const swift = files.filter((file) => file.startsWith(SWIFT_TESTS) && file.endsWith(".swift"));
  const found = new Map([
    ...sources.map(([file, text]) => [file, clockLimits(text) + speedLimits(file, text)]),
    ...swift.map((file) => [file, swiftClockLimits(readSource(file))]),
  ]);
  const problems = sources.flatMap(([file, text]) =>
    turnCountWaits(text).map((line) => `TEST_TURN_COUNT_WAIT ${file}:${line}`),
  );
  for (const [file, text] of sources)
    problems.push(...exactWaits(text).map((line) => `TEST_EXACT_WAIT ${file}:${line}`));
  for (const [file, text] of sources)
    problems.push(
      ...guessedHeadStarts(text).map((line) => `TEST_GUESSED_HEAD_START ${file}:${line}`),
    );
  for (const [file, text] of sources)
    problems.push(...guessedLanding(text).map((line) => `TEST_GUESSED_LANDING ${file}:${line}`));
  for (const [file, count] of found) {
    const allowed = allowlist[file]?.count ?? 0;
    if (count > allowed)
      problems.push(`TEST_CLOCK_LIMIT ${file} allowed=${allowed} found=${count}`);
  }
  for (const [file, { count: allowed }] of Object.entries(allowlist)) {
    const count = found.get(file) ?? 0;
    if (count < allowed)
      problems.push(`TEST_CLOCK_LIMIT_ALLOWLIST_SHRINK ${file} allowed=${allowed} found=${count}`);
  }
  return problems;
}

export function checkedFiles() {
  return execFileSync(
    "git",
    ["ls-files", "*.test.ts", "*.test.mts", "*.test.mjs", `${SWIFT_TESTS}*.swift`],
    { cwd: root, encoding: "utf8" },
  )
    .split("\n")
    .filter(Boolean);
}

function main() {
  const files = checkedFiles();
  const allowlist = JSON.parse(readFileSync(path.join(root, ALLOWLIST_PATH), "utf8"));
  const problems = check(files, (file) => readFileSync(path.join(root, file), "utf8"), allowlist);
  if (problems.length > 0) {
    process.stderr.write(`${problems.join("\n")}\n`);
    if (problems.some((problem) => problem.startsWith("TEST_TURN_COUNT_WAIT")))
      process.stderr.write(
        "TEST_TURN_COUNT_WAIT_HELP 测试不许用“转够多少圈”来等真实的读写：假时钟一圈只要几十微秒，机器一忙，圈数用完时程序的文件还没写好，就误红。改成按真实时间等，写法见 apps/agent-service/test/service-orchestration.unit.test.ts 的 advanceUntil\n",
      );
    if (problems.some((problem) => problem.startsWith("TEST_EXACT_WAIT")))
      process.stderr.write(
        "TEST_EXACT_WAIT_HELP 测试不许用时钟断言“等了至少这么久”，又拿定时器自己的时长当下限：定时器和时钟各自取整，差不到 1 毫秒就误红（500 不大于 500）。改成核对先后，写法见 apps/execution-worker/test/service-main.unit.test.ts 的 gaveUpWhileStandingBy\n",
      );
    if (problems.some((problem) => problem.startsWith("TEST_GUESSED_HEAD_START")))
      process.stderr.write(
        "TEST_GUESSED_HEAD_START_HELP 测试先放一件事在旁边跑，再睡固定的时间，就当它已经走到位了去做下一步：机器一忙它还没走到，次序就反了，误红。改成等它真的走到那一步的信号，写法见 test/integration/device-actions.test.ts 的 asking again joins the read\n",
      );
    if (problems.some((problem) => problem.startsWith("TEST_GUESSED_LANDING")))
      process.stderr.write(
        "TEST_GUESSED_LANDING_HELP 测试用手指点或滑了浏览器，再睡固定的时间，就当网页已经收到，马上交还：机器一忙网页还没收到，浏览器程序会为了交还放弃这一下，误红。改成等网页说自己收到了才交还，写法见 test/integration/browser-picture.test.ts 的 visited\n",
      );
    if (problems.some((problem) => problem.startsWith("TEST_CLOCK_LIMIT")))
      process.stderr.write(
        `TEST_CLOCK_LIMIT_HELP 测试不许断言“某一步在几秒内做完”或“每秒至少几次”：机器一忙就误红，会把别人的 PR 踢出合并队列。要证明“没有干等”，就把那个等待设得比测试自己的时限还长，真的干等时测试自己会超时失败（Swift 写 @Test(.timeLimit(.minutes(1)))，照 LocationReadingTests.swift）；Swift 测试传给产品代码的耐心（…Patience）也不许短于一秒：机器一忙它先到，结果就变了，改成由测试控制那次等待，照 VoiceCallLineTests.swift 的 endingTellsTheServerAndWaitsForItsGoodbye；或者核对只有没干等才会出现的结果；Swift 测试等一件事发生，也不许自己限几秒或转多少圈（Date() > deadline、for _ in 0 ..< 400 where !met()），改成那件事一发生就叫醒测试，照 VoiceCallLineTests.swift 的 Happenings；要证明“够快”，用假的时钟单独测。${ALLOWLIST_PATH} 里是还没改的旧写法，只许减少：改掉了就把 count 改小或删掉那一条；到期日见 npm run check:exception-deadlines\n`,
      );
    process.exit(1);
  }
  process.stdout.write("TEST_CLOCK_LIMITS passed\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
