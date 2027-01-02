import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ALLOWLIST_PATH,
  check,
  checkedFiles,
  clockLimits,
  turnCountWaits,
} from "../../scripts/check-test-clock-limits.mjs";

const PAGE = "test/integration/browser-page-controls.test.ts";
const RED_IN_THE_MERGE_QUEUE = [
  "      const started = Date.now();",
  '      await expect(fill(text, /^combobox Where$/u, "Kyoto")).rejects.toMatchObject({',
  '        code: "BROWSER_ACTION_FAILED",',
  "      });",
  "      expect(Date.now() - started).toBeLessThan(2_000);",
].join("\n");

const STARTUP = "apps/agent-service/test/service-orchestration.unit.test.ts";
const RED_ON_A_BUSY_MACHINE = [
  "    const until = async (reached: () => boolean) => {",
  "      for (let turn = 0; turn < 100 && !reached(); turn += 1) {",
  "        await vi.advanceTimersByTimeAsync(50);",
  "        await lstat(runtime);",
  "      }",
  "      expect(reached()).toBe(true);",
  "    };",
].join("\n");
const RED_THE_FIRST_TIME = [
  "          for (let step = 0; step < 20; step += 1) {",
  "            await vi.advanceTimersByTimeAsync(50);",
  "            await lstat(runtime);",
  "          }",
].join("\n");

function run(sources, allowlist = {}) {
  return check(Object.keys(sources), (file) => sources[file], allowlist);
}

describe("测试不许断言某一步在几秒内做完", () => {
  it("拦下在合并队列里误红、把别人的 PR 踢出去的那条写法", () => {
    expect(run({ [PAGE]: RED_IN_THE_MERGE_QUEUE })).toEqual([
      `TEST_CLOCK_LIMIT ${PAGE} allowed=0 found=1`,
    ]);
  });

  it("先算好再比、换行写、用 performance.now 的也拦", () => {
    expect(
      clockLimits("const took = performance.now() - started;\nexpect(took).toBeLessThan(900);"),
    ).toBe(1);
    expect(
      clockLimits("expect(\n  performance.now() - started,\n).toBeLessThanOrEqual(LIMIT_MS);"),
    ).toBe(1);
  });

  it("[I-261222-fy6b] 真机器上数每秒几次、要求至少多少的也拦：候选机器只跑出 14 张和 11.5 张，把 1624 踢出队列两次", () => {
    const red = "      expect(perSecond).toBeGreaterThan(15);";
    expect(run({ "test/integration/browser-picture.test.ts": red })).toEqual([
      "TEST_CLOCK_LIMIT test/integration/browser-picture.test.ts allowed=0 found=1",
    ]);
    expect(run({ "test/tooling/browser-picture.test.mjs": red })).toEqual([]);
  });

  it("[I-261222-fy6b] 苹果的 Swift 单元测试也拦：PR 1774 没碰定位，却因为共享 Mac 慢了 5.15 秒红在 5 秒上", () => {
    const file = "clients/apple/Tests/HimawariCoreTests/LocationReadingTests.swift";
    const red = [
      "        #expect(result == reading(4000))",
      "        #expect(took < .seconds(5))",
    ].join("\n");
    expect(run({ [file]: red })).toEqual([`TEST_CLOCK_LIMIT ${file} allowed=0 found=1`]);
    expect(run({ [file]: "        #expect(Date().timeIntervalSince(started) < 20)" })).toHaveLength(
      1,
    );
    expect(
      run({ [file]: "        #expect(clock.now - started <= .milliseconds(80))" }),
    ).toHaveLength(1);
    expect(
      run({
        [file]: [
          "        #expect(took >= .milliseconds(100))",
          "        while Date().timeIntervalSince(started) < 8 { }",
          "        #expect(rows.count < 5)",
          "        #expect(patience.limit == .seconds(8))",
        ].join("\n"),
      }),
    ).toEqual([]);
  });

  it("[I-261222-fy6b] 传给产品代码的极短等待也拦：PR 1564 只给道别留 0.2 秒，Mac 忙时单条测试跑了 2.8 秒，计时先到", () => {
    const file = "clients/apple/Tests/HimawariCoreTests/VoiceCallLineTests.swift";
    const red =
      "    init(_ plan: [Result<Bool, Error>] = [], patience: VoiceCallPatience = VoiceCallPatience(longestPauseSeconds: 0.01, goodbyeSeconds: 0.2)) {";
    expect(run({ [file]: red })).toEqual([`TEST_CLOCK_LIMIT ${file} allowed=0 found=1`]);
    expect(
      run({ [file]: "    let quick = LocationPatience(limit: .milliseconds(150))" }),
    ).toHaveLength(1);
    expect(
      run({
        [file]: [
          "    let longerThanTheTest = LocationPatience(limit: .seconds(3600))",
          "        let rig = Rig(pause: { _ in for await _ in goodbye {} })",
          "        let line = VoiceCallLine(patience: VoiceCallPatience(giveUpSeconds: 120))",
        ].join("\n"),
      }),
    ).toEqual([]);
  });

  it("[I-261222-fy6b] Swift 测试等一件事时自己限几秒或转多少圈的也拦：PR 1930 没碰语音，却红在这里的 5 秒上", () => {
    const file = "clients/apple/Tests/HimawariCoreTests/VoiceCallLineTests.swift";
    const reds = [
      "    let deadline = Date().addingTimeInterval(5)\n    while await !what() {\n        if Date() > deadline { throw Hung() }\n    }",
      "        while !met(), clock.now < until { try? await Task.sleep(for: .milliseconds(20)) }",
      "        while ContinuousClock.now < deadline {",
      "        for _ in 0 ..< 400 where !met() { try? await Task.sleep(for: .milliseconds(5)) }",
    ];
    for (const red of reds)
      expect(run({ [file]: red })).toEqual([`TEST_CLOCK_LIMIT ${file} allowed=0 found=1`]);
    expect(
      run({
        [file]: [
          "        for await _ in news where await met() { return }",
          "@Suite(.timeLimit(.minutes(5))) struct VoiceCallLineTests {",
          "        for _ in 0 ..< 50 { transcript.take(sound(0.02), rate: Self.rate) }",
          "        now: @escaping @Sendable () -> Date = { Date() },",
        ].join("\n"),
      }),
    ).toEqual([]);
  });

  it("[I-261222-fy6b] 秒表藏在帮手函数里的也拦：把 1927 踢出队列的就是这样写的", () => {
    const red = [
      "async function dragSlider(name: string) {",
      "  const lastMoveAt = Date.now();",
      "  return (places.at(-1)?.at ?? 0) - lastMoveAt;",
      "}",
      'expect(await dragSlider("deep")).toBeLessThan(250);',
    ].join("\n");
    expect(run({ [PAGE]: red })).toEqual([`TEST_CLOCK_LIMIT ${PAGE} allowed=0 found=1`]);
    expect(
      run({
        [PAGE]: "const since = () => Date.now() - started;\nexpect(since()).toBeLessThan(900);",
      }),
    ).toEqual([`TEST_CLOCK_LIMIT ${PAGE} allowed=0 found=1`]);
  });

  it("[I-261222-fy6b] 反向：帮手函数不看钟，或者看钟的帮手没拿去比上限，都不算", () => {
    const counted = [
      "async function dragSlider(name: string) {",
      "  return places.length;",
      "}",
      "const since = () => Date.now() - started;",
      'expect(await dragSlider("slider")).toBeLessThan(15);',
      "expect(since()).toBeGreaterThan(0);",
    ].join("\n");
    expect(run({ [PAGE]: counted })).toEqual([]);
  });

  it("名单里的旧写法只许减少", () => {
    expect(run({ [PAGE]: RED_IN_THE_MERGE_QUEUE }, { [PAGE]: { count: 1 } })).toEqual([]);
    expect(run({ [PAGE]: "" }, { [PAGE]: { count: 1 } })).toEqual([
      `TEST_CLOCK_LIMIT_ALLOWLIST_SHRINK ${PAGE} allowed=1 found=0`,
    ]);
  });

  it("反向：至少等了多久、和时间无关的大小比较、不是测试的文件都不算", () => {
    expect(
      run({
        [PAGE]:
          "expect(Date.now() - started).toBeGreaterThan(500);\nexpect(rows.length).toBeLessThan(10);",
        "test/fixtures/browser-tool-harness.ts": RED_IN_THE_MERGE_QUEUE,
      }),
    ).toEqual([]);
  });

  it("[I-261226-bo93] 拿定时器自己的时长当下限的也拦：500 不大于 500，把 1873 踢出队列", () => {
    const file = "apps/execution-worker/test/service-main.unit.test.ts";
    const red =
      "    expect(outcome).toBe(1);\n    expect(Date.now() - started).toBeGreaterThan(TIMING.waitMs * 5);";
    expect(run({ [file]: red })).toEqual([`TEST_EXACT_WAIT ${file}:2`]);
    expect(
      run({ [file]: "    expect(Date.now() - started).toBeGreaterThan(700);\n    done(TIMING);" }),
    ).toEqual([]);
  });

  it("[I-261222-pt1s] 拦下两次误红的写法：假时钟转够圈数就不再等真实的文件", () => {
    expect(run({ [STARTUP]: RED_ON_A_BUSY_MACHINE })).toEqual([
      `TEST_TURN_COUNT_WAIT ${STARTUP}:2`,
    ]);
    expect(run({ [STARTUP]: RED_THE_FIRST_TIME })).toEqual([`TEST_TURN_COUNT_WAIT ${STARTUP}:1`]);
  });

  it("[I-261222-pt1s] 反向：按真实时间等、只让出几圈不看条件也不读文件、普通计数循环都不算", () => {
    expect(
      turnCountWaits(
        [
          "while (!reached() && realNow() < deadline) await vi.advanceTimersByTimeAsync(50);",
          "for (let turn = 0; turn < 20; turn++) await new Promise((r) => setImmediate(r));",
          "for (let tries = 0; tries < 50 && !ready; tries += 1) await delay(100);",
          "for (let index = 0; index < rows.length; index += 1) await readFile(rows[index]);",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("[I-261231-90px] 先放一件事在旁边跑、睡固定时间就去做下一步的也拦：把 2123 踢出队列的原样写法", () => {
    const file = "test/integration/device-actions.test.ts";
    const red = [
      "    const device = await connectDevice(h, client);",
      '    const again = act("run-1", where);',
      "    await new Promise((resolve) => setTimeout(resolve, 100));",
      '    await devicePost(h, client, "actions/result", answered());',
    ].join("\n");
    expect(run({ [file]: red })).toEqual([`TEST_GUESSED_HEAD_START ${file}:2`]);
  });

  it("[I-261231-90px] 反向：等到信号再做、先等完再睡、睡完只核对还没发生的都不算", () => {
    const file = "test/integration/device-actions.test.ts";
    const sleep = "    await new Promise((resolve) => setTimeout(resolve, 100));";
    const fine = [
      '    const again = act("run-1", where);',
      "    await nudges.next();",
      '    await devicePost(h, client, "actions/result", answered());',
      '    const done = await act("run-1", where);',
      sleep,
      "    await device.close();",
      "    const handled = worker.handle(claim);",
      sleep,
      "    expect(rows()).toEqual([]);",
    ].join("\n");
    expect(run({ [file]: fine })).toEqual([]);
  });

  it("[I-261224-hrhi] 手指点完滑完、睡固定时间就交还浏览器的也拦：把 2143 和 2302 踢出队列的原样写法", () => {
    const file = "test/integration/browser-picture.test.ts";
    const red = [
      "        await touching();",
      "        await new Promise((resolve) => setTimeout(resolve, 300));",
      '        await becomes("view");',
      '      live.send({ type: "press", phase: "up", x: to, y: 0.4 });',
      "      await pause(1_000);",
      '      live.send({ type: "control", mode: "view" });',
    ].join("\n");
    expect(run({ [file]: red })).toEqual([
      `TEST_GUESSED_LANDING ${file}:1`,
      `TEST_GUESSED_LANDING ${file}:4`,
    ]);
  });

  it("[I-261224-hrhi] 反向：等网页说收到了才交还、没碰网页只是拿着一会儿再交还的都不算", () => {
    const file = "test/integration/browser-live.test.ts";
    const fine = [
      '      await visited("/let-go", () => live.send({ type: "press", phase: "up", x: 1, y }));',
      '      live.send({ type: "control", mode: "view" });',
      '      const waiting = act({ action: "hand_back" });',
      "      await pause(1_600);",
      '      live.send({ type: "control", mode: "view" });',
    ].join("\n");
    expect(run({ [file]: fine }).filter((line) => line.includes("LANDING"))).toEqual([]);
  });

  it("仓库现状通过检查", () => {
    const files = checkedFiles();
    expect(files.some((file) => file.endsWith(".test.ts"))).toBe(true);
    expect(files.some((file) => file.endsWith(".swift"))).toBe(true);
    const allowlist = JSON.parse(readFileSync(ALLOWLIST_PATH, "utf8"));
    expect(check(files, (file) => readFileSync(file, "utf8"), allowlist)).toEqual([]);
  });
});
