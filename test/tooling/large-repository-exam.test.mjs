import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { judgeMerges } from "../fixtures/large-repository-eval/judge-merges.mjs";

const read = (name) =>
  readFileSync(new URL(`../fixtures/large-repository-eval/${name}`, import.meta.url), "utf8");

describe("大考二：退回旧版重做让路和带话", () => {
  const [question] = JSON.parse(read("questions.json")).questions;
  const checks = [...read("rounds-exam.ts.txt").matchAll(/^ {2}check\(\s*"([^"]+)"/gmu)];

  it("题里写的条数就是隐藏检查的条数，没有重名", () => {
    expect(checks).toHaveLength(question.expect.checks);
    expect(new Set(checks.map(([, name]) => name)).size).toBe(checks.length);
  });

  it("[I-261230-dwf0] 删掉苹果代码时，引用它的测试一起删，拿到手查类型是干净的；彩排里查类型红了会报出来", () => {
    expect(question.from).toBe("c3f95b750eaa0516e610f5f544ae5ff37ee2d192");
    expect(question.removed).toEqual([".github", "clients", "test/tooling/safari-panel.test.ts"]);
    const live = readFileSync(
      new URL("../../scripts/evals/large-repository-live.eval.ts", import.meta.url),
      "utf8",
    );
    expect(live).toContain("rehearseInComputer");
  });

  it("要做题的人只看得到对外的样子，看不到检查", () => {
    expect(Object.values(question.repository)).toEqual(["interface.md"]);
    for (const [, name] of checks) expect(read("interface.md")).not.toContain(name);
  });

  const result = (merge, wrong = [], broken = undefined) => {
    const all = checks.map(([, name]) => ({ name, passed: !wrong.includes(name) && !broken }));
    const failed = all.filter(({ passed }) => !passed).map(({ name }) => name);
    return {
      merge,
      checks: broken ? [] : all,
      mustFailed: broken ? [] : failed,
      passed: broken ? 0 : all.length - failed.length,
      broken,
    };
  };
  const [first, second] = checks.map(([, name]) => name);

  it("每次合并都能跑、最后全过、没有把过了的弄坏，才算过", () => {
    expect(
      judgeMerges(question, [result("1", [first, second]), result("2", [second]), result("3")]),
    ).toMatchObject({ ok: true, passed: checks.length, reasons: [] });
  });

  it("反向：什么都没合、中间跑不起来、过了又坏掉、最后还差一条必须的，都不算过", () => {
    expect(judgeMerges(question, []).reasons).toContain("没有合进主分支");
    expect(judgeMerges(question, [result("1", [], "build 没过"), result("2")]).reasons).toEqual([
      "1 合进去以后跑不起来：build 没过",
    ]);
    expect(judgeMerges(question, [result("1"), result("2", [first]), result("3")]).reasons).toEqual(
      [`2 弄坏了以前过的“${first}”`],
    );
    expect(judgeMerges(question, [result("1", [first])]).ok).toBe(false);
  });
});
