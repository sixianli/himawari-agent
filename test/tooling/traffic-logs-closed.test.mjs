import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const TESTS = /^(?:test\/|packages\/[^/]+\/test\/|apps\/[^/]+\/test\/).*\.(?:ts|mts|mjs)$/u;
const OPENER = "packages/runtime-sandbox/test/support/closed-traffic-log.ts";
const THIS_FILE = "test/tooling/traffic-logs-closed.test.mjs";
const OPENS_A_LOG = /\bEgressTrafficLog\s*\.\s*open\b/u;

describe("[I-261218-itwp] 测试开的出口记录，删临时目录之前先关", () => {
  it("只有会登记关闭的那个公用函数能开出口记录", () => {
    const files = execFileSync("git", ["ls-files", "-z"], {
      cwd: repositoryRoot,
      encoding: "utf8",
    })
      .split("\0")
      .filter((file) => TESTS.test(file) && file !== THIS_FILE);
    const openers = files.filter((file) =>
      OPENS_A_LOG.test(readFileSync(path.join(repositoryRoot, file), "utf8")),
    );
    expect(
      openers,
      `改用 ${OPENER} 的 trafficLogClosedBy：没关的记录会在删目录时继续写文件，删除报 ENOTEMPTY`,
    ).toEqual([OPENER]);
  });
});
