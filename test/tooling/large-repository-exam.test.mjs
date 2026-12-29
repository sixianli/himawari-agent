import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name) =>
  readFileSync(new URL(`../fixtures/large-repository-eval/${name}`, import.meta.url), "utf8");

describe("大考二：退回旧版重做让路和带话", () => {
  const [question] = JSON.parse(read("questions.json")).questions;
  const checks = [...read("rounds-exam.ts.txt").matchAll(/^ {2}check\(\s*"([^"]+)"/gmu)];

  it("题里写的条数就是隐藏检查的条数，没有重名", () => {
    expect(checks).toHaveLength(question.expect.checks);
    expect(new Set(checks.map(([, name]) => name)).size).toBe(checks.length);
  });

  it("要做题的人只看得到对外的样子，看不到检查", () => {
    expect(Object.values(question.repository)).toEqual(["interface.md"]);
    for (const [, name] of checks) expect(read("interface.md")).not.toContain(name);
  });
});
