import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALLOWLIST_PATH, check, clockLimits } from "../../scripts/check-test-clock-limits.mjs";

const PAGE = "test/integration/browser-page-controls.test.ts";
const RED_IN_THE_MERGE_QUEUE = [
  "      const started = Date.now();",
  '      await expect(fill(text, /^combobox Where$/u, "Kyoto")).rejects.toMatchObject({',
  '        code: "BROWSER_ACTION_FAILED",',
  "      });",
  "      expect(Date.now() - started).toBeLessThan(2_000);",
].join("\n");

function run(sources, allowlist = {}) {
  return check(Object.keys(sources), (file) => sources[file], allowlist);
}

const STANDBY = "apps/agent-service/test/service-orchestration.unit.test.ts";
const RED_WHEN_THE_DISK_WAS_SLOW = [
  "  vi.useFakeTimers();",
  "      for (let turn = 0; turn < 100 && !reached(); turn += 1) {",
  "        await vi.advanceTimersByTimeAsync(50);",
  "        await lstat(runtime);",
  "      }",
  "      expect(reached()).toBe(true);",
].join("\n");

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

  it("名单里的旧写法只许减少", () => {
    expect(run({ [PAGE]: RED_IN_THE_MERGE_QUEUE }, { [PAGE]: 1 })).toEqual([]);
    expect(run({ [PAGE]: "" }, { [PAGE]: 1 })).toEqual([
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

  it("[I-261222-pt1s] 拦下假时钟里数圈等文件、机器一忙就误红的那条写法", () => {
    expect(run({ [STANDBY]: RED_WHEN_THE_DISK_WAS_SLOW })).toEqual([
      `TEST_COUNTED_WAIT ${STANDBY} found=1`,
    ]);
  });

  it("[I-261222-pt1s] 反向：等条件成立、固定做几遍、没用假时钟的数圈都不算", () => {
    expect(
      run({
        [STANDBY]:
          "vi.useFakeTimers();\nwhile (!reached()) await lstat(runtime);\nfor (let round = 0; round < 3; round += 1) {}",
        [PAGE]: "for (let attempt = 0; attempt < 50 && !ready; attempt++) {}",
      }),
    ).toEqual([]);
  });

  it("仓库现状通过检查", () => {
    const files = execFileSync("git", ["ls-files", "*.test.ts", "*.test.mts", "*.test.mjs"], {
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
    expect(files.length).toBeGreaterThan(0);
    const allowlist = JSON.parse(readFileSync(ALLOWLIST_PATH, "utf8"));
    expect(check(files, (file) => readFileSync(file, "utf8"), allowlist)).toEqual([]);
  });
});
