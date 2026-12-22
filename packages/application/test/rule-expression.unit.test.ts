import { describe, expect, it } from "vitest";
import { RULE_FIELD_CATALOG, RULE_GATES, type RuleGate } from "../src/rules/field-catalog.js";
import {
  compileRuleExpression,
  RULE_EXPRESSION_MAX_LENGTH,
  RuleExpressionError,
} from "../src/rules/rule-expression.js";

const ACTION = {
  action_kind: "CREATE_OR_UPDATE",
  risk: "LOW",
  reversible: 1,
  disclosure: "same_owner",
  recipient_count: 0,
  run_source: "user_message",
  target_type: "owner-reminder",
  facts: ["context_external_content", "run_source_user_message"],
};
const TIME = {
  push_class: "run_result",
  local_minutes: 1400,
  local_weekday: 2,
  local_previous_weekday: 1,
};

function evaluates(gate: RuleGate, source: string, facts: object): boolean {
  return compileRuleExpression(gate, source).evaluate(facts as never);
}

function rejected(gate: RuleGate, source: string): string {
  try {
    compileRuleExpression(gate, source);
  } catch (error) {
    expect(error).toBeInstanceOf(RuleExpressionError);
    return (error as RuleExpressionError).reason;
  }
  throw new Error(`规则表达式本应被拒绝：${source}`);
}

describe("rule expression", () => {
  it("[HR-1] evaluates the operators and string functions the rule book relies on, as the CEL spec defines them", () => {
    expect(evaluates("push_delivery", "local_minutes >= 1380 || local_minutes < 420", TIME)).toBe(
      true,
    );
    expect(evaluates("push_delivery", "local_minutes >= 1380 && local_weekday == 3", TIME)).toBe(
      false,
    );
    expect(evaluates("push_delivery", "!(local_weekday in [0, 6])", TIME)).toBe(true);
    expect(evaluates("push_delivery", "local_weekday in [1, 2] ? true : false", TIME)).toBe(true);
    expect(evaluates("action", 'target_type.endsWith("-reminder")', ACTION)).toBe(true);
    expect(evaluates("action", 'target_type.startsWith("owner-")', ACTION)).toBe(true);
    expect(evaluates("action", 'action_kind.contains("UPDATE")', ACTION)).toBe(true);
    expect(
      evaluates("action", 'size(facts) == 2 && "context_external_content" in facts', ACTION),
    ).toBe(true);
    expect(evaluates("action", '["MEDIUM", "HIGH"].exists(d, risk == d)', ACTION)).toBe(false);
    expect(evaluates("action", "facts.all(w, size(w) > 2)", ACTION)).toBe(true);
    expect(evaluates("action", 'false && risk.endsWith("x")', ACTION)).toBe(false);
    expect(evaluates("action", 'true || risk.endsWith("x")', ACTION)).toBe(true);
  });

  it("[HR-1] refuses anything outside the whitelist even though CEL itself would run it", () => {
    const outsideWhitelist: readonly (readonly [RuleGate, string])[] = [
      ["action", 'risk.matches("(a+)+$")'],
      ["push_delivery", "int(local_minutes) > 1"],
      ["push_delivery", "double(local_minutes) > 1.0"],
      ["push_delivery", "string(local_minutes) == '1'"],
      ["push_delivery", 'bytes("a") == bytes("a")'],
      ["push_delivery", "dyn(local_minutes) == 1"],
      ["push_delivery", "type(local_minutes) == int"],
      ["push_delivery", "has({'a': 1}.a)"],
      ["push_delivery", "local_minutes * 2 > 1"],
      ["push_delivery", "local_minutes / 2 > 1"],
      ["push_delivery", "local_minutes % 2 == 0"],
      ["push_delivery", "{'a': 1}.a == 1"],
      ["push_delivery", "[1, 2][0] == 1"],
      ["action", '["x"].exists(v, risk.matches("a"))'],
      ["push_delivery", '["x"].all(v, int(local_minutes) > 0)'],
    ];
    for (const [gate, source] of outsideWhitelist)
      expect(rejected(gate, source), source).toBe("not_allowed");
    expect(rejected("push_delivery", "local_minutes == 1.5")).not.toBe("");
  });

  it("[HR-1] reports which part is wrong: unknown field, wrong type, wrong result type, too long", () => {
    expect(rejected("push_delivery", "no_such_field > 1")).toBe("type");
    expect(rejected("push_delivery", 'local_minutes + "a" == "b"')).toBe("type");
    expect(rejected("push_delivery", "local_minutes + 1")).toBe("type");
    expect(rejected("push_delivery", "local_minutes >=")).toBe("syntax");
    expect(
      rejected("push_delivery", `local_minutes > ${"1".repeat(RULE_EXPRESSION_MAX_LENGTH)}`),
    ).toBe("too_long");
    expect(rejected("push_delivery", "")).toBe("too_long");
  });

  it("[HR-1] only lets a rule read the fields of its own gate", () => {
    expect(rejected("action", "local_minutes > 1")).toBe("type");
    expect(rejected("push_delivery", 'risk == "LOW"')).toBe("type");
    for (const gate of RULE_GATES) expect(RULE_FIELD_CATALOG[gate].length).toBeGreaterThan(0);
  });

  it("[HR-1] does not run a rule whose facts are missing or of the wrong type", () => {
    const rule = compileRuleExpression("push_delivery", "local_minutes > 1");
    expect(() =>
      rule.evaluate({ push_class: "run_result", local_weekday: 1, local_previous_weekday: 0 }),
    ).toThrow(RuleExpressionError);
    expect(() => rule.evaluate({ ...TIME, local_minutes: 1.5 as never } as never)).toThrow(
      RuleExpressionError,
    );
    expect(() => rule.evaluate({ ...TIME, local_minutes: "5" as never })).toThrow(
      RuleExpressionError,
    );
  });

  it("[HR-1] stops a pathological expression at parse time instead of running it", () => {
    expect(rejected("push_delivery", `${"(".repeat(200)}true${")".repeat(200)}`)).not.toBe("");
    expect(
      rejected(
        "action",
        `[${Array.from({ length: 400 }, (_, i) => `"w${i}"`).join(",")}].exists(w, w == risk)`,
      ),
    ).not.toBe("");
  });
});
