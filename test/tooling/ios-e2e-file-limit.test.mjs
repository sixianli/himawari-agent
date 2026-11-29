import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const script = readFileSync(path.join(repositoryRoot, "clients/apple/scripts/e2e.sh"), "utf8");

function fileLimitBeforeBackend(source) {
  const lines = source.split("\n");
  const raised = lines.findIndex((line) => /^ulimit -n \d+/u.test(line.trim()));
  const started = lines.findIndex((line) => line.includes("test/ios-e2e/vitest.config.ts"));
  const value = raised < 0 ? 0 : Number(lines[raised].trim().split(/\s+/u)[2]);
  return { raised: raised >= 0 && raised < started, value };
}

describe("iPhone 端到端测试的测试服务器能同时开很多连接", () => {
  it("找出没有在启动测试服务器之前调高文件数上限的写法", () => {
    const start =
      "    node node_modules/vitest/vitest.mjs run --config test/ios-e2e/vitest.config.ts";
    expect(fileLimitBeforeBackend(["(", start, ")"].join("\n")).raised).toBe(false);
    expect(fileLimitBeforeBackend([start, "ulimit -n 65536"].join("\n")).raised).toBe(false);
    expect(fileLimitBeforeBackend(["ulimit -n 65536", start].join("\n"))).toEqual({
      raised: true,
      value: 65536,
    });
  });

  it("e2e.sh 在启动测试服务器之前把文件数上限调到至少 4096", () => {
    const found = fileLimitBeforeBackend(script);
    expect(found.raised).toBe(true);
    expect(found.value).toBeGreaterThanOrEqual(4096);
  });
});
