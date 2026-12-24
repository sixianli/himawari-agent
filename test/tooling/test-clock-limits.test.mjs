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
