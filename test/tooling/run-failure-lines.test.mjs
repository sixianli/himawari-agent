import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  commandSecondsLine,
  failureLines,
  slowestCaseLines,
  slowestStepsLine,
} from "../../scripts/ci/run.mjs";

const result = (status) => ({ checkId: "tests", matrixKey: "integration-1", status });

describe("commandSecondsLine", () => {
  it("says how long each command took, so a job near its time limit shows which one to move", () => {
    expect(
      commandSecondsLine({
        commands: [
          { name: "check", durationMs: 241_400 },
          { name: "core-change-tests", durationMs: 466_000 },
        ],
      }),
    ).toEqual(["CI_COMMAND_SECONDS check=241s core-change-tests=466s"]);
  });

  it("REVERSE: prints nothing for a job that ran no command", () => {
    expect(commandSecondsLine({ commands: [] })).toEqual([]);
    expect(commandSecondsLine(null)).toEqual([]);
  });
});

describe("检查没通过时把原因打进作业日志", () => {
  it("infrastructure_failed 时列出出错的命令和失败原因，不用再去翻已过期的缓存", () => {
    expect(
      failureLines(result("infrastructure_failed"), {
        commands: [
          { name: "install", exitCode: 0 },
          { name: "vitest-integration", exitCode: 143, termination: "timeout" },
          { name: "probe", exitCode: 127, error: "ENOENT" },
        ],
        failures: ["CI_COMMAND_FAILED:vitest-integration", "CI_TEMP_CLEANUP_FAILED:EBUSY"],
      }),
    ).toEqual([
      "CI_CHECK_STATUS tests/integration-1 infrastructure_failed",
      "CI_CHECK_COMMAND vitest-integration exit=143 termination=timeout",
      "CI_CHECK_COMMAND probe exit=127 error=ENOENT",
      "CI_CHECK_FAILURE CI_COMMAND_FAILED:vitest-integration",
      "CI_CHECK_FAILURE CI_TEMP_CLEANUP_FAILED:EBUSY",
    ]);
  });

  it("通过时什么都不打，读不到详情时至少打出状态", () => {
    expect(failureLines(result("passed"), { commands: [], failures: ["x"] })).toEqual([]);
    expect(failureLines(result("failed"), null)).toEqual([
      "CI_CHECK_STATUS tests/integration-1 failed",
    ]);
  });
});

describe("the slowest steps of the shared checks", () => {
  it("are printed from the command log even when everything passed, and nothing is printed for other jobs", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "himawari-slowest-"));
    try {
      expect(slowestStepsLine(directory)).toEqual([]);
      writeFileSync(
        path.join(directory, "check.log"),
        "[lint] CHECK_SLOWEST is not this line\nCHECK_ALL_PASSED 79 steps\nCHECK_SLOWEST steps=4 workers=1 check:rule-registry=99s\n",
      );
      expect(slowestStepsLine(directory)).toEqual([
        "CHECK_SLOWEST steps=4 workers=1 check:rule-registry=99s",
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("每次都打出最慢的几条用例，离单条时限还有多远一眼看得到", () => {
  it("一行一条，写明测试项目、用时、文件和用例名", () => {
    expect(
      slowestCaseLines({
        slowestCases: [
          { project: "unit", milliseconds: 4312, file: "a.unit.test.ts", title: "upgrades" },
        ],
      }),
    ).toEqual(["CI_TEST_SLOWEST unit 4312ms a.unit.test.ts::upgrades"]);
  });

  it("没跑测试的检查和读不到详情时什么都不打", () => {
    expect(slowestCaseLines({ slowestCases: [] })).toEqual([]);
    expect(slowestCaseLines(null)).toEqual([]);
  });
});
