import type { RuleGate } from "./field-catalog.js";
import { compileRuleExpression, type RuleFacts } from "./rule-expression.js";

export type RuleOutcome = "defer_to_quiet_hours" | "allow_preauthorized" | "ask_owner" | "refuse";
export type RuleOrigin = "built_in" | "owner_setting";
export type RuleStatus = "active" | "needs_review" | "suspended" | "retired";

export function ruleIsEnforced(status: RuleStatus): boolean {
  return status === "active" || status === "needs_review";
}

export interface RuleExample {
  readonly facts: RuleFacts;
  readonly hit: boolean;
}

export interface RuleRecord {
  readonly id: string;
  readonly revision: number;
  readonly gate: RuleGate;
  readonly expression: string;
  readonly outcome: RuleOutcome;
  readonly origin: RuleOrigin;
  readonly source: string;
  readonly status: RuleStatus;
  readonly examples: readonly RuleExample[];
}

export interface QuietPeriod {
  readonly days: readonly number[];
  readonly start: string;
  readonly end: string;
}

export function celString(value: string): string {
  return JSON.stringify(value);
}

export function celStringList(values: readonly string[]): string {
  return `[${values.map(celString).join(", ")}]`;
}

function clockMinutes(value: string): number {
  const [hours, minutes] = value.split(":").map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}

function quietPeriodExpression(period: QuietPeriod): string {
  const start = clockMinutes(period.start);
  const stop = clockMinutes(period.end);
  const days = celIntList(period.days);
  if (start === stop) return "false";
  if (start < stop)
    return `local_weekday in ${days} && local_minutes >= ${start} && local_minutes < ${stop}`;
  return `(local_weekday in ${days} && local_minutes >= ${start}) || (local_previous_weekday in ${days} && local_minutes < ${stop})`;
}

function celIntList(values: readonly number[]): string {
  return `[${[...values].sort((left, right) => left - right).join(", ")}]`;
}

export function quietHoursExpression(periods: readonly QuietPeriod[]): string {
  if (periods.length === 0) return "false";
  return periods.map((period) => `(${quietPeriodExpression(period)})`).join(" || ");
}

const MINUTES_PER_DAY = 24 * 60;

function inQuietPeriod(period: QuietPeriod, weekday: number, minutes: number): boolean {
  const start = clockMinutes(period.start);
  const stop = clockMinutes(period.end);
  if (start === stop) return false;
  if (start < stop) return period.days.includes(weekday) && minutes >= start && minutes < stop;
  return (
    (period.days.includes(weekday) && minutes >= start) ||
    (period.days.includes((weekday + 6) % 7) && minutes < stop)
  );
}

export function quietHoursExamples(
  periods: readonly QuietPeriod[],
  extraFacts: Readonly<Record<string, unknown>> = {},
  hitWhen: (extra: Readonly<Record<string, unknown>>) => boolean = () => true,
): readonly RuleExample[] {
  const moments = new Map<string, { readonly weekday: number; readonly minutes: number }>();
  const add = (weekday: number, minutes: number) => {
    const day = (weekday + Math.floor(minutes / MINUTES_PER_DAY) + 7) % 7;
    const minute = ((minutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    moments.set(`${day}:${minute}`, { weekday: day, minutes: minute });
  };
  for (const period of periods.slice(0, 8)) {
    const day = period.days[0];
    if (day === undefined) continue;
    const start = clockMinutes(period.start);
    const stop = clockMinutes(period.end);
    const end = stop > start ? stop : stop + MINUTES_PER_DAY;
    add(day, start);
    add(day, start - 1);
    add(day, end - 1);
    add(day, end);
  }
  if (moments.size === 0) add(0, 12 * 60);
  return Object.freeze(
    [...moments.values()].map(({ weekday, minutes }) =>
      Object.freeze({
        facts: {
          ...extraFacts,
          local_minutes: minutes,
          local_weekday: weekday,
          local_previous_weekday: (weekday + 6) % 7,
        },
        hit:
          hitWhen(extraFacts) && periods.some((period) => inQuietPeriod(period, weekday, minutes)),
      }),
    ),
  );
}

const GATE_OUTCOMES: Readonly<Record<RuleGate, readonly RuleOutcome[]>> = Object.freeze({
  push_delivery: Object.freeze(["defer_to_quiet_hours"] as const),
  action: Object.freeze(["allow_preauthorized", "ask_owner", "refuse"] as const),
});

export function assertRuleShape(rule: RuleRecord): void {
  if (!GATE_OUTCOMES[rule.gate].includes(rule.outcome))
    throw new Error(`规则 ${rule.id} 的结果 ${rule.outcome} 不能用在闸门 ${rule.gate} 上`);
}

export interface RuleExampleRun {
  readonly total: number;
  readonly failedAt: number | null;
}

export function runRuleExamples(rule: RuleRecord): RuleExampleRun {
  assertRuleShape(rule);
  const compiled = compileRuleExpression(rule.gate, rule.expression);
  const failed = rule.examples.findIndex(
    (example) => compiled.evaluate(example.facts) !== example.hit,
  );
  return Object.freeze({ total: rule.examples.length, failedAt: failed < 0 ? null : failed + 1 });
}

export function assertRuleExamples(rule: RuleRecord): void {
  const run = runRuleExamples(rule);
  if (run.failedAt !== null)
    throw new Error(
      `规则 ${rule.id} 的例子不符：${JSON.stringify(rule.examples[run.failedAt - 1]?.facts)}`,
    );
}
