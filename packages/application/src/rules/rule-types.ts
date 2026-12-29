import type { RuleGate } from "./field-catalog.js";
import {
  assertRuleExamples,
  celStringList,
  type QuietPeriod,
  quietHoursExamples,
  quietHoursExpression,
  type RuleExample,
  type RuleOutcome,
  type RuleRecord,
  type RuleStatus,
  ruleIsEnforced,
} from "./rule-book.js";

export const OWNER_RULE_ID_PREFIX = "owner:";
export const OWNER_RULE_SUMMARY_LIMIT = 200;
export const OWNER_RULE_STORED_LIMIT = 16_384;

export type RuleTypeErrorCode = "RULE_TYPE_UNKNOWN" | "RULE_PARAMETERS_INVALID" | "RULE_ID_INVALID";

export class RuleTypeError extends Error {
  readonly code: RuleTypeErrorCode;

  constructor(code: RuleTypeErrorCode, message: string) {
    super(message);
    this.name = "RuleTypeError";
    this.code = code;
  }
}

export const PUSH_QUIET_CLASSES = [
  "scheduled_reminder",
  "run_result",
  "mail_reminder",
  "her_words",
] as const;
export type PushQuietClass = (typeof PUSH_QUIET_CLASSES)[number];
export const PUSH_QUIET_DEFAULT_CLASSES: readonly PushQuietClass[] = Object.freeze([
  "mail_reminder",
  "run_result",
  "her_words",
]);
const PUSH_QUIET_PERIOD_LIMIT = 8;

export interface PushQuietParameters {
  readonly periods: readonly QuietPeriod[];
  readonly classes?: readonly PushQuietClass[];
}

export function pushQuietClassesOf(parameters: PushQuietParameters): readonly PushQuietClass[] {
  const named = parameters.classes;
  if (!named) return PUSH_QUIET_DEFAULT_CLASSES;
  if (!named.includes("run_result") || named.includes("her_words")) return named;
  return PUSH_QUIET_CLASSES.filter((pushClass) =>
    pushClass === "her_words" ? true : named.includes(pushClass),
  );
}

export interface RuleTypeDefinition {
  readonly id: string;
  readonly gate: RuleGate;
  readonly outcome: RuleOutcome;
  parse(value: unknown): PushQuietParameters;
  expression(parameters: PushQuietParameters): string;
  examples(parameters: PushQuietParameters): readonly RuleExample[];
}

function invalid(message: string): never {
  throw new RuleTypeError("RULE_PARAMETERS_INVALID", message);
}

const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

function parsePushQuiet(value: unknown): PushQuietParameters {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    invalid("规则参数必须是对象");
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record))
    if (key !== "periods" && key !== "classes") invalid(`规则参数不认识 ${key}`);
  const rawPeriods = record["periods"];
  if (
    !Array.isArray(rawPeriods) ||
    rawPeriods.length === 0 ||
    rawPeriods.length > PUSH_QUIET_PERIOD_LIMIT
  )
    invalid(`periods 必须是 1 到 ${PUSH_QUIET_PERIOD_LIMIT} 个静默时段`);
  const periods: QuietPeriod[] = [];
  for (const raw of rawPeriods) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      invalid("静默时段必须是对象");
    const item = raw as Record<string, unknown>;
    for (const key of Object.keys(item))
      if (key !== "days" && key !== "start" && key !== "end") invalid(`静默时段不认识 ${key}`);
    const days = item["days"];
    if (
      !Array.isArray(days) ||
      days.length === 0 ||
      days.length > 7 ||
      !days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    )
      invalid("days 必须是 0（星期日）到 6（星期六）的整数列表");
    const start = item["start"];
    const end = item["end"];
    if (
      typeof start !== "string" ||
      !CLOCK.test(start) ||
      typeof end !== "string" ||
      !CLOCK.test(end)
    )
      invalid("start 和 end 必须是 HH:MM（24 小时制）");
    if (start === end) invalid("静默时段的开始和结束不能相同");
    periods.push(
      Object.freeze({
        days: Object.freeze([...new Set(days as number[])].sort((left, right) => left - right)),
        start,
        end,
      }),
    );
  }
  const sortedPeriods = Object.freeze(
    [...periods].sort((left, right) => (JSON.stringify(left) < JSON.stringify(right) ? -1 : 1)),
  );
  const rawClasses = record["classes"];
  if (rawClasses === undefined) return Object.freeze({ periods: sortedPeriods });
  if (
    !Array.isArray(rawClasses) ||
    rawClasses.length === 0 ||
    rawClasses.length > PUSH_QUIET_CLASSES.length ||
    !rawClasses.every((item) => (PUSH_QUIET_CLASSES as readonly unknown[]).includes(item))
  )
    invalid(`classes 只能从 ${PUSH_QUIET_CLASSES.join("、")} 里选`);
  return Object.freeze({
    periods: sortedPeriods,
    classes: Object.freeze(
      PUSH_QUIET_CLASSES.filter((candidate) => (rawClasses as unknown[]).includes(candidate)),
    ),
  });
}

function pushQuietExpression(parameters: PushQuietParameters): string {
  return `push_class in ${celStringList(pushQuietClassesOf(parameters))} && (${quietHoursExpression(parameters.periods)})`;
}

function pushQuietExamples(parameters: PushQuietParameters): readonly RuleExample[] {
  const covered = new Set<string>(pushQuietClassesOf(parameters));
  const examples: RuleExample[] = [];
  for (const pushClass of [...PUSH_QUIET_CLASSES, "approval"] as const)
    examples.push(
      ...quietHoursExamples(parameters.periods, { push_class: pushClass }, (extra) =>
        covered.has(String(extra["push_class"])),
      ),
    );
  return Object.freeze(examples);
}

export const QUIET_HOURS_RULE_TYPE = "push_quiet_hours";

export const RULE_TYPES: readonly RuleTypeDefinition[] = Object.freeze([
  Object.freeze({
    id: QUIET_HOURS_RULE_TYPE,
    gate: "push_delivery" as const,
    outcome: "defer_to_quiet_hours" as const,
    parse: parsePushQuiet,
    expression: pushQuietExpression,
    examples: pushQuietExamples,
  }),
]);

export function ruleType(
  id: string,
  registry: readonly RuleTypeDefinition[] = RULE_TYPES,
): RuleTypeDefinition {
  const found = registry.find((candidate) => candidate.id === id);
  if (!found) throw new RuleTypeError("RULE_TYPE_UNKNOWN", `没有这种规则类型：${id}`);
  return found;
}

export interface OwnerRuleRow {
  readonly ruleId: string;
  readonly revision: number;
  readonly status: RuleStatus;
  readonly source: string;
  readonly parameters: unknown;
}

export interface OwnerRuleParameters {
  readonly type: string;
  readonly params: PushQuietParameters;
  readonly summary: string;
}

export function validRuleSummary(summary: string): boolean {
  const trimmed = summary.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= OWNER_RULE_SUMMARY_LIMIT &&
    !/[\p{Surrogate}\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(trimmed)
  );
}

export function parseOwnerRuleParameters(
  value: unknown,
  registry: readonly RuleTypeDefinition[] = RULE_TYPES,
): OwnerRuleParameters & { readonly definition: RuleTypeDefinition } {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    invalid("规则参数必须是对象");
  const record = value as Record<string, unknown>;
  const type = record["type"];
  const summary = record["summary"];
  if (typeof type !== "string") invalid("规则参数缺少类型");
  if (typeof summary !== "string" || !validRuleSummary(summary))
    invalid(`规则说明必须是 1 到 ${OWNER_RULE_SUMMARY_LIMIT} 个字，不能有换行或不可见字符`);
  const definition = ruleType(type, registry);
  const params = definition.parse(record["params"]);
  if (JSON.stringify({ type, params, summary: summary.trim() }).length > OWNER_RULE_STORED_LIMIT)
    invalid("规则参数太长，请减少条目");
  return Object.freeze({ type, params, summary: summary.trim(), definition });
}

export function ownerRuleRecord(
  row: OwnerRuleRow,
  registry: readonly RuleTypeDefinition[] = RULE_TYPES,
): RuleRecord {
  if (!row.ruleId.startsWith(OWNER_RULE_ID_PREFIX) || row.ruleId.length > 64)
    throw new RuleTypeError("RULE_ID_INVALID", `主人规则的编号不对：${row.ruleId}`);
  const parsed = parseOwnerRuleParameters(row.parameters, registry);
  const rule: RuleRecord = Object.freeze({
    id: row.ruleId,
    revision: row.revision,
    gate: parsed.definition.gate,
    expression: parsed.definition.expression(parsed.params),
    outcome: parsed.definition.outcome,
    origin: "owner_setting",
    source: row.source,
    status: row.status,
    examples: parsed.definition.examples(parsed.params),
  });
  if (!rule.examples.some(({ hit }) => hit))
    invalid("这条规则按现在的参数不会命中任何情形，不会生效");
  assertRuleExamples(rule);
  return rule;
}

export function unreadablePushRule(
  row: OwnerRuleRow,
  registry: readonly RuleTypeDefinition[] = RULE_TYPES,
): boolean {
  if (!ruleIsEnforced(row.status) || enforceableOwnerRule(row, registry) !== undefined)
    return false;
  const text = typeof row.parameters === "string" ? row.parameters : JSON.stringify(row.parameters);
  const declared =
    typeof row.parameters === "object" && row.parameters !== null
      ? (row.parameters as Record<string, unknown>)["type"]
      : undefined;
  if (typeof declared === "string" && declared.startsWith("push_")) return true;
  return registry.some(({ id, gate }) => gate === "push_delivery" && (text ?? "").includes(id));
}

export function enforceableOwnerRule(
  row: OwnerRuleRow,
  registry: readonly RuleTypeDefinition[] = RULE_TYPES,
): RuleRecord | undefined {
  if (!ruleIsEnforced(row.status)) return undefined;
  try {
    return ownerRuleRecord(row, registry);
  } catch (error) {
    if (error instanceof RuleTypeError) return undefined;
    throw error;
  }
}
