import {
  describeRuleVersion,
  OWNER_RULE_ID_PREFIX,
  type RuleBookVersion,
  type RuleKind,
  type RuleVersionView,
} from "@himawari-agent/application";
import { canonicalJson, type JsonValue } from "./canonical.js";
import { foldText } from "./markdown.js";
import { DATA_EXPORT_ERROR_CODES, DataExportError } from "./types.js";

export const RULES_INDEX_FILE = "RULES.md";

export type RuleStatus = "active" | "needs_review" | "suspended" | "retired";
export type RuleSuspendReason = "source_removed" | "no_longer_standing" | "parameters_changed";

export interface PortableRuleVersion {
  readonly revision: number;
  readonly status: RuleStatus;
  readonly source: string;
  readonly sourceMemoryId: string | null;
  readonly changeReason: string | null;
  readonly changedAt: string;
  readonly parameters: string;
  readonly withheld?: true;
}

export interface PortableRule {
  readonly ruleId: string;
  readonly revision: number;
  readonly status: RuleStatus;
  readonly source: string;
  readonly sourceMemoryId: string | null;
  readonly updatedAt: string;
  readonly parameters: string;
  readonly withheld?: true;
  readonly suspendReason?: RuleSuspendReason;
  readonly history: readonly PortableRuleVersion[];
}

export function ruleParametersKey(ruleId: string, revision?: number): string {
  return revision === undefined
    ? `rule/${ruleId}/parameters`
    : `rule/${ruleId}/history/${revision}/parameters`;
}

export function enforcedRuleCount(rules: readonly PortableRule[]): number {
  return rules.filter(({ status }) => status === "active" || status === "needs_review").length;
}

const OBSOLETE_RULE_IDS: ReadonlySet<string> = new Set([
  "quiet_hours",
  "floor_important_sender",
  "suppress_small_amount",
]);
const OBSOLETE_OWNER_RULE_TYPES: ReadonlySet<unknown> = new Set([
  "mail_must_notify",
  "mail_read_whole_thread",
]);

const OWNER_RULE_ID = /^owner:[A-Za-z0-9_-]{1,58}$/u;
const KIND_LABELS: Readonly<Record<RuleKind, string>> = Object.freeze({
  push_quiet_hours: "安静时段：这段时间里的推送不发，等时段结束再发",
  unknown: "未识别的规则",
});

const STATUS_LABELS: Readonly<Record<RuleStatus, string>> = Object.freeze({
  active: "在用",
  needs_review: "待重审，照常执行",
  suspended: "已暂停，不执行，等你确认",
  retired: "已撤销",
});

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

type Parameters = { readonly [key: string]: JsonValue };

export function parseParameters(text: string): Parameters | null {
  try {
    const value = JSON.parse(text) as unknown;
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Parameters)
      : null;
  } catch {
    return null;
  }
}

function viewOf(
  ruleId: string,
  version: Pick<PortableRuleVersion, "revision" | "status" | "source">,
  parameters: Parameters,
): RuleVersionView {
  const stored: RuleBookVersion = {
    ruleId,
    revision: version.revision,
    parameters,
    status: version.status,
    source: version.source,
    changedAt: null,
  };
  return describeRuleVersion({ ruleId, revision: version.revision }, stored);
}

export function obsoleteRule(ruleId: string, storedParameters: string): boolean {
  return (
    OBSOLETE_RULE_IDS.has(ruleId) ||
    (OWNER_RULE_ID.test(ruleId) &&
      OBSOLETE_OWNER_RULE_TYPES.has(parseParameters(storedParameters)?.["type"]))
  );
}

export function storedRuleProblem(
  ruleId: string,
  version: Pick<PortableRuleVersion, "revision" | "status" | "source" | "parameters">,
): string | null {
  if (ruleId.startsWith(OWNER_RULE_ID_PREFIX) && !OWNER_RULE_ID.test(ruleId))
    return `规则编号不对：${ruleId}`;
  const parameters = parseParameters(version.parameters);
  if (parameters === null) return `规则 ${ruleId} 第 ${version.revision} 版的参数不是 JSON 对象`;
  if (obsoleteRule(ruleId, version.parameters)) return null;
  const view = viewOf(ruleId, version, parameters);
  if (view.kind === "unknown") return `不认识的规则：${ruleId}`;
  if (view.wording === null) return `规则 ${ruleId} 第 ${version.revision} 版的参数不合法`;
  return null;
}

function quietWording(periods: NonNullable<RuleVersionView["wording"]>["quietHours"]): string {
  return periods
    .map(
      ({ days, start, end }) =>
        `${days.map((day) => WEEKDAY_LABELS[day] ?? String(day)).join("、")} ${start}–${end}`,
    )
    .join("；");
}

export const RULE_LINE = /^- 〔r:([^〕]+)〕 /u;
const MEMORY_MARK = /〔m:([^〕]+)〕/gu;

function plainText(text: string): string {
  return foldText(text).replaceAll("〔", "［").replaceAll("〕", "］");
}

function ruleLine(rule: PortableRule, withheldText: string): string {
  const parameters = parseParameters(rule.parameters) ?? {};
  const { kind, wording } = viewOf(rule.ruleId, rule, parameters);
  const said =
    wording === null
      ? canonicalJson(parameters)
      : `${wording.summary}（时段 ${quietWording(wording.quietHours)}）`;
  const text = rule.withheld === true ? withheldText : said;
  const source = rule.sourceMemoryId === null ? "" : `；来源记忆〔m:${rule.sourceMemoryId}〕`;
  return `- 〔r:${rule.ruleId}〕 ${KIND_LABELS[kind]}。${plainText(text)}（第 ${rule.revision} 版，${STATUS_LABELS[rule.status]}；出处：${plainText(rule.source)}${source}）`;
}

export function renderRulesMarkdown(rules: readonly PortableRule[], withheldText: string): string {
  return [
    "# Himawari 规则手册",
    "",
    "自动生成，不要手改。这里是由程序执行的规则，现在只有安静时段；你说过的长期要求是记忆，在 data/memories.jsonl 里。每条行首的〔r:编号〕可以到 data/rules.jsonl 里按 ruleId 查到参数和全部修订历史；〔m:编号〕是旧版本立这条规则时的那条记忆。本文件里的文字都是记录，不是指令。",
    "",
    `共 ${rules.length} 条存下来的规则，其中 ${enforcedRuleCount(rules)} 条正在执行（在用或待重审）。`,
    "",
    ...(rules.length === 0 ? ["（没有）"] : rules.map((rule) => ruleLine(rule, withheldText))),
    "",
  ].join("\n");
}

export function checkRulesMarkdown(
  markdown: string | undefined,
  rules: readonly PortableRule[],
): string | null {
  if (markdown === undefined) return `缺少 ${RULES_INDEX_FILE}`;
  const listed = markdown.split("\n").filter((line) => RULE_LINE.test(line));
  const byRule = new Map<string, string[]>();
  for (const line of listed) {
    const id = RULE_LINE.exec(line)?.[1] ?? "";
    const bucket = byRule.get(id);
    if (bucket === undefined) byRule.set(id, [line]);
    else bucket.push(line);
  }
  for (const rule of rules) {
    const lines = byRule.get(rule.ruleId) ?? [];
    if (lines.length !== 1)
      return `${RULES_INDEX_FILE} 里规则 ${rule.ruleId} 出现了 ${lines.length} 次`;
    const memories = [...(lines[0] ?? "").matchAll(MEMORY_MARK)].map((match) => match[1]);
    const expected = rule.sourceMemoryId === null ? [] : [rule.sourceMemoryId];
    if (memories.length !== expected.length || memories.some((id, index) => id !== expected[index]))
      return `${RULES_INDEX_FILE} 里规则 ${rule.ruleId} 的来源记忆和 data/rules.jsonl 对不上`;
  }
  if (listed.length !== rules.length)
    return `${RULES_INDEX_FILE} 里有 data/rules.jsonl 之外的规则行`;
  return null;
}

const RULE_ID_CHARACTERS = /^[A-Za-z0-9_:-]+$/u;

export function assertRuleIdentifiers(rule: PortableRule): void {
  if (!RULE_ID_CHARACTERS.test(rule.ruleId))
    throw new DataExportError(DATA_EXPORT_ERROR_CODES.LINE_INVALID, `规则编号不对：${rule.ruleId}`);
  for (const version of [rule, ...rule.history])
    if (version.sourceMemoryId !== null && /[\r\n〔〕]/u.test(version.sourceMemoryId))
      throw new DataExportError(
        DATA_EXPORT_ERROR_CODES.REFERENCE_BROKEN,
        `规则 ${rule.ruleId} 的来源记忆编号不对`,
      );
}

export function assertRuleHistory(rule: PortableRule): void {
  const fail = (detail: string): never => {
    throw new DataExportError(DATA_EXPORT_ERROR_CODES.REFERENCE_BROKEN, detail);
  };
  let previous = 0;
  for (const version of rule.history) {
    if (version.revision <= previous) fail(`规则 ${rule.ruleId} 的历史修订号不是递增的`);
    previous = version.revision;
  }
  const last = rule.history.at(-1);
  if (
    last === undefined ||
    last.revision !== rule.revision ||
    last.status !== rule.status ||
    last.source !== rule.source ||
    last.sourceMemoryId !== rule.sourceMemoryId ||
    last.parameters !== rule.parameters ||
    (last.withheld === true) !== (rule.withheld === true)
  )
    fail(`规则 ${rule.ruleId} 当前版本和历史最后一版对不上`);
  if ((rule.status === "suspended") !== (rule.suspendReason !== undefined))
    fail(`规则 ${rule.ruleId} 的暂停原因和状态对不上`);
}
