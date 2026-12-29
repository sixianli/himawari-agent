import {
  type QuietPeriod,
  type RuleOrigin,
  type RuleRecord,
  type RuleStatus,
  runRuleExamples,
} from "./rule-book.js";
import type { RuleBookVersion, RuleRef } from "./rule-ref.js";
import {
  OWNER_RULE_ID_PREFIX,
  ownerRuleRecord,
  parseOwnerRuleParameters,
  QUIET_HOURS_RULE_TYPE,
} from "./rule-types.js";

export const RULE_KINDS = [QUIET_HOURS_RULE_TYPE, "unknown"] as const;

export type RuleKind = (typeof RULE_KINDS)[number];

export type RuleTestState = "passed" | "failed" | "none" | "unavailable";

export interface RuleTestStatus {
  readonly state: RuleTestState;
  readonly total: number;
  readonly failedAt: number | null;
}

export interface RuleWording {
  readonly summary: string;
  readonly quietHours: readonly QuietPeriod[];
}

export interface RuleVersionView {
  readonly ruleId: string;
  readonly revision: number | null;
  readonly current: boolean;
  readonly kind: RuleKind;
  readonly origin: RuleOrigin | null;
  readonly source: string | null;
  readonly status: RuleStatus | null;
  readonly changedAt: string | null;
  readonly wording: RuleWording | null;
  readonly tests: RuleTestStatus;
}

const UNAVAILABLE: RuleTestStatus = Object.freeze({
  state: "unavailable",
  total: 0,
  failedAt: null,
});

function rebuild(
  revision: number,
  stored: RuleBookVersion,
): { readonly rule: RuleRecord; readonly wording: RuleWording } | undefined {
  try {
    const { params, summary } = parseOwnerRuleParameters(stored.parameters);
    return {
      rule: ownerRuleRecord({
        ruleId: stored.ruleId,
        revision,
        status: stored.status,
        source: stored.source,
        parameters: stored.parameters,
      }),
      wording: { summary, quietHours: params.periods },
    };
  } catch {
    return undefined;
  }
}

function testStatus(rule: RuleRecord): RuleTestStatus {
  try {
    const run = runRuleExamples(rule);
    if (run.total === 0) return Object.freeze({ state: "none", total: 0, failedAt: null });
    return Object.freeze({
      state: run.failedAt === null ? "passed" : "failed",
      total: run.total,
      failedAt: run.failedAt,
    });
  } catch {
    return UNAVAILABLE;
  }
}

function kindOf(ruleId: string, stored: RuleBookVersion | undefined): RuleKind {
  return ruleId.startsWith(OWNER_RULE_ID_PREFIX) &&
    stored?.parameters["type"] === QUIET_HOURS_RULE_TYPE
    ? QUIET_HOURS_RULE_TYPE
    : "unknown";
}

export function describeRuleVersion(
  ref: RuleRef,
  stored: RuleBookVersion | undefined,
): RuleVersionView {
  const kind = kindOf(ref.ruleId, stored);
  const revision = ref.revision ?? stored?.revision ?? null;
  const rebuilt =
    stored === undefined || revision === null || kind === "unknown"
      ? undefined
      : rebuild(revision, stored);
  return Object.freeze({
    ruleId: ref.ruleId,
    revision,
    current: ref.revision === null && rebuilt !== undefined,
    kind,
    origin: rebuilt?.rule.origin ?? null,
    source: rebuilt?.rule.source ?? null,
    status: stored?.status ?? null,
    changedAt: stored?.changedAt ?? null,
    wording: rebuilt?.wording ?? null,
    tests: rebuilt ? testStatus(rebuilt.rule) : UNAVAILABLE,
  });
}
