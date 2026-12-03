import { describe, expect, it } from "vitest";
import { verdict, waitForAppleEndToEnd } from "../../scripts/ci/require-apple-e2e.mjs";

const run = (id, name, status, conclusion = null) => ({
  id,
  name,
  status,
  conclusion,
  app: { slug: "github-actions" },
});

describe("改了代码的 PR，ci/required 要等 apple/iphone 的端到端测试变绿", () => {
  it("apple/iphone 成功才算过，失败、取消、超时都拦下", () => {
    const changes = run(1, "apple/changes", "completed", "success");
    expect(verdict([changes, run(2, "apple/iphone", "completed", "success")]).ok).toBe(true);
    for (const conclusion of ["failure", "cancelled", "timed_out"])
      expect(verdict([changes, run(2, "apple/iphone", "completed", conclusion)])).toMatchObject({
        done: true,
        ok: false,
      });
  });
  it("apple/changes 成功判定碰不到 App 和后端、apple/iphone 因此跳过时，不再白等也不拦", () => {
    expect(
      verdict([
        run(1, "apple/changes", "completed", "success"),
        run(2, "apple/iphone", "completed", "skipped"),
      ]),
    ).toMatchObject({ done: true, ok: true });
    expect(
      verdict([
        run(1, "apple/changes", "completed", "skipped"),
        run(2, "apple/iphone", "completed", "skipped"),
      ]),
    ).toMatchObject({ done: true, ok: false });
  });
  it("还没跑完或还没开始时继续等", () => {
    expect(verdict([]).done).toBe(false);
    expect(verdict([run(1, "apple/changes", "in_progress")]).done).toBe(false);
    expect(
      verdict([run(1, "apple/changes", "completed", "success"), run(2, "apple/iphone", "queued")])
        .done,
    ).toBe(false);
  });
  it("apple/changes 本身失败时直接拦下", () => {
    expect(verdict([run(1, "apple/changes", "completed", "failure")])).toMatchObject({
      done: true,
      ok: false,
    });
  });
  it("重跑过时看最新那一次", () => {
    const changes = run(1, "apple/changes", "completed", "success");
    expect(
      verdict([
        changes,
        run(2, "apple/iphone", "completed", "failure"),
        run(5, "apple/iphone", "completed", "success"),
      ]).ok,
    ).toBe(true);
    expect(
      verdict([
        changes,
        run(5, "apple/iphone", "completed", "success"),
        run(7, "apple/iphone", "in_progress"),
      ]).done,
    ).toBe(false);
  });
  it("不认别的 App 发的同名检查", () => {
    const fake = { ...run(9, "apple/iphone", "completed", "success"), app: { slug: "other" } };
    expect(verdict([run(1, "apple/changes", "completed", "success"), fake]).done).toBe(false);
  });
  it("一直等到出结果，超时就失败", async () => {
    let clock = 0;
    const answers = [
      [],
      [run(1, "apple/changes", "completed", "success"), run(2, "apple/iphone", "in_progress")],
      [
        run(1, "apple/changes", "completed", "success"),
        run(2, "apple/iphone", "completed", "success"),
      ],
    ];
    let calls = 0;
    const result = await waitForAppleEndToEnd({
      repo: "o/r",
      sha: "a".repeat(40),
      fetchRuns: async () => answers[Math.min(calls++, answers.length - 1)],
      wait: async (ms) => {
        clock += ms;
      },
      now: () => clock,
      log: () => {},
    });
    expect(result.ok).toBe(true);
    expect(calls).toBe(3);
    clock = 0;
    const timedOut = await waitForAppleEndToEnd({
      repo: "o/r",
      sha: "a".repeat(40),
      fetchRuns: async () => [],
      wait: async (ms) => {
        clock += ms;
      },
      now: () => clock,
      limitMs: 5 * 60 * 1000,
      log: () => {},
    });
    expect(timedOut).toMatchObject({ ok: false, why: "timed out" });
  });
});

describe("ci/required 的超时够等 apple/iphone 跑完", () => {
  it("已接受的 15 分钟升级成 120 分钟，ci.yml 里有这一步", async () => {
    const { upgradeRequiredWaitsForApple, requiredWaitsForAppleMinutes } = await import(
      "../../scripts/ci/check-policy.mjs"
    );
    const accepted = { checks: [{ id: "required", timeoutMinutes: 15 }] };
    expect(upgradeRequiredWaitsForApple(accepted).checks[0].timeoutMinutes).toBe(
      requiredWaitsForAppleMinutes,
    );
    const current = { checks: [{ id: "required", timeoutMinutes: 120 }] };
    expect(upgradeRequiredWaitsForApple(current)).toBe(current);
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(".github/workflows/ci.yml", "utf8")).toContain(
      "node scripts/ci/require-apple-e2e.mjs",
    );
  });
});
