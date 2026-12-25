import { describe, expect, it } from "vitest";
import { runRuleExamples } from "../src/rules/rule-book.js";
import { parseRuleRef, type RuleBookVersion, ruleRef } from "../src/rules/rule-ref.js";
import { ownerRuleRecord } from "../src/rules/rule-types.js";
import { describeRuleVersion } from "../src/rules/rule-version.js";

const NIGHT = [{ days: [0, 1, 2, 3, 4, 5, 6], start: "23:00", end: "07:00" }];

function quietHours(periods: readonly unknown[], summary = "每天 23:00 到 07:00 不推送") {
  return { type: "push_quiet_hours", summary, params: { periods } };
}

function stored(
  ruleId: string,
  revision: number,
  parameters: Record<string, unknown>,
  status: RuleBookVersion["status"] = "active",
): RuleBookVersion {
  return {
    ruleId,
    revision,
    parameters,
    status,
    source: "settings:notifications",
    changedAt: "2026-11-10T01:00:00.000Z",
  };
}

describe("[P2-7] decision records point at a rule version", () => {
  it("[P2-7] writes a rule id with its revision and reads both back, and keeps a bare id as the current version", () => {
    expect(ruleRef("owner:night", 1)).toBe("owner:night@1");
    expect(parseRuleRef("owner:night@1")).toEqual({ ruleId: "owner:night", revision: 1 });
    expect(parseRuleRef("quiet_hours@0")).toEqual({ ruleId: "quiet_hours", revision: 0 });
    expect(parseRuleRef("owner:night")).toEqual({ ruleId: "owner:night", revision: null });
    expect(parseRuleRef("a@b@x")).toEqual({ ruleId: "a@b@x", revision: null });
    expect(parseRuleRef("@3")).toEqual({ ruleId: "@3", revision: null });
    expect(parseRuleRef("x@01")).toEqual({ ruleId: "x@01", revision: null });
    expect(parseRuleRef(ruleRef("x".repeat(240), 12))).toEqual({
      ruleId: "x".repeat(240),
      revision: 12,
    });
    expect(() => ruleRef("x".repeat(241), 12)).toThrow(RangeError);
  });

  it("[HR-4] rebuilds quiet hours from the stored version: wording, periods, source and passing examples", () => {
    const view = describeRuleVersion(
      parseRuleRef("owner:night@2"),
      stored("owner:night", 2, quietHours(NIGHT)),
    );
    expect(view).toMatchObject({
      kind: "push_quiet_hours",
      revision: 2,
      current: false,
      origin: "owner_setting",
      source: "settings:notifications",
      status: "active",
      changedAt: "2026-11-10T01:00:00.000Z",
      wording: { summary: "每天 23:00 到 07:00 不推送", quietHours: NIGHT },
      tests: { state: "passed", failedAt: null },
    });
    expect(view.tests.total).toBeGreaterThan(1);
    expect(
      describeRuleVersion(parseRuleRef("owner:night"), stored("owner:night", 2, quietHours(NIGHT))),
    ).toMatchObject({ current: true, revision: 2 });
  });

  it("[P2-7] reports a failing example by its number when the generated expression is wrong", () => {
    const rule = ownerRuleRecord({
      ruleId: "owner:night",
      revision: 2,
      status: "active",
      source: "settings:notifications",
      parameters: quietHours([{ days: [1], start: "23:00", end: "07:00" }]),
    });
    expect(runRuleExamples({ ...rule, expression: "false" })).toEqual({
      total: rule.examples.length,
      failedAt: rule.examples.findIndex(({ hit }) => hit) + 1,
    });
    expect(runRuleExamples({ ...rule, expression: "true" }).failedAt).not.toBeNull();
  });

  it("[P2-7] generates quiet-hour examples on both sides of each period, overnight included", () => {
    for (const periods of [
      [{ days: [1], start: "23:00", end: "07:00" }],
      [{ days: [0, 6], start: "12:00", end: "13:30" }],
      [
        { days: [2], start: "00:00", end: "06:00" },
        { days: [2], start: "22:00", end: "00:00" },
      ],
    ]) {
      const rule = ownerRuleRecord({
        ruleId: "owner:night",
        revision: 1,
        status: "active",
        source: "settings:notifications",
        parameters: quietHours(periods),
      });
      expect(runRuleExamples(rule).failedAt, JSON.stringify(periods)).toBeNull();
      expect(rule.examples.some(({ hit }) => hit)).toBe(true);
      expect(rule.examples.some(({ hit }) => !hit)).toBe(true);
    }
  });

  it.each([
    [
      "quiet hours whose periods cannot be read",
      stored("owner:night", 1, quietHours([{ days: [0], start: "25:00", end: "07:00" }])),
    ],
    ["a missing version", undefined],
    [
      "a rule type that no longer exists",
      stored("owner:bank", 1, {
        type: "mail_must_notify",
        summary: "银行的邮件一律提醒",
        params: { senderDomains: ["bank.example"] },
      }),
    ],
    ["an old settings row", stored("quiet_hours", 1, { periods: NIGHT })],
  ])("[P2-7] REVERSE: says %s cannot be checked and shows no wording", (_name, version) => {
    const view = describeRuleVersion(
      { ruleId: version?.ruleId ?? "owner:night", revision: version?.revision ?? 4 },
      version,
    );
    expect(view.wording).toBeNull();
    expect(view.origin).toBeNull();
    expect(view.tests.state).toBe("unavailable");
  });
});
