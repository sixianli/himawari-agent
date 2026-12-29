import { createHash } from "node:crypto";
import {
  type ClockPort,
  OWNER_RULE_ID_PREFIX,
  type OwnerRuleStorePort,
  type ProductConfiguration,
  PUSH_QUIET_CLASSES,
  type PushQuietParameters,
  parseOwnerRuleParameters,
  pushQuietClassesOf,
  QUIET_HOURS_RULE_TYPE,
  type QuietPeriod,
  RuleTypeError,
  ruleIsEnforced,
  type StoredOwnerRule,
} from "@himawari-agent/application";

const SOURCE = "settings:notifications";
const WEEKDAYS = "日一二三四五六";
const MONDAY = 1;

function placeInWeek(day: number): number {
  return (day - MONDAY + WEEKDAYS.length) % WEEKDAYS.length;
}

export type QuietHoursErrorCode = "QUIET_HOURS_CHANGED" | "QUIET_HOURS_PERIODS_INVALID";

export class QuietHoursError extends Error {
  readonly code: QuietHoursErrorCode;
  constructor(code: QuietHoursErrorCode) {
    super(code);
    this.code = code;
  }
}

export interface QuietHoursState {
  readonly version: string;
  readonly sameEveryDay: boolean;
  readonly enabled: boolean;
  readonly periods: readonly QuietPeriod[];
  readonly classes: readonly string[];
  readonly rules: readonly { readonly ruleId: string; readonly summary: string }[];
}

export interface QuietHoursChange {
  readonly enabled: boolean;
  readonly periods: readonly QuietPeriod[];
  readonly expectedVersion: string;
}

export interface ProductionQuietHoursOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly rules: OwnerRuleStorePort;
  readonly clock: ClockPort;
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function everyDay(days: readonly number[]): boolean {
  return days.length === WEEKDAYS.length;
}

function periodText({ days, start, end }: QuietPeriod): string {
  const week = [...days].sort((left, right) => placeInWeek(left) - placeInWeek(right));
  const named = everyDay(days) ? "每天" : `周${week.map((day) => WEEKDAYS[day]).join("")}`;
  return `${named} ${start} 到 ${end}`;
}

export function quietHoursSummary(periods: readonly QuietPeriod[]): string {
  return `${periods.map(periodText).join("、")} 不推送，要你同意的事照常推送`;
}

function parsed(
  row: StoredOwnerRule,
): { summary: string; params: PushQuietParameters } | undefined {
  try {
    const { type, summary, params } = parseOwnerRuleParameters(row.parameters);
    return type === QUIET_HOURS_RULE_TYPE ? { summary, params } : undefined;
  } catch (error) {
    if (error instanceof RuleTypeError) return undefined;
    throw error;
  }
}

export class ProductionQuietHours {
  readonly #options: ProductionQuietHoursOptions;
  #writes: Promise<void> = Promise.resolve();

  constructor(options: ProductionQuietHoursOptions) {
    this.#options = options;
  }

  #scope() {
    const { ownerId, agentId } = this.#options.configuration;
    return { ownerId, agentId };
  }

  async read(): Promise<QuietHoursState> {
    const rows = [
      ...(await this.#options.rules.list({ ...this.#scope(), includeRetired: false })),
    ].sort((left, right) => left.ruleId.localeCompare(right.ruleId, "en"));
    const kept = rows.flatMap((row) => {
      const rule = parsed(row);
      return rule ? [{ row, rule }] : [];
    });
    const enforced = kept.filter(({ row }) => ruleIsEnforced(row.status));
    const periods = enforced.flatMap(({ rule }) => rule.params.periods);
    const [first] = periods;
    return Object.freeze({
      version: digest(rows.map(({ ruleId, revision, status }) => [ruleId, revision, status])).slice(
        0,
        32,
      ),
      sameEveryDay: first === undefined || (periods.length === 1 && everyDay(first.days)),
      enabled: enforced.length > 0,
      periods,
      classes: [...new Set(enforced.flatMap(({ rule }) => pushQuietClassesOf(rule.params)))],
      rules: kept.map(({ row, rule }) => ({ ruleId: row.ruleId, summary: rule.summary })),
    });
  }

  set(change: QuietHoursChange): Promise<QuietHoursState> {
    const run = this.#writes.then(() => this.#write(change));
    this.#writes = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async #write(change: QuietHoursChange): Promise<QuietHoursState> {
    const current = await this.read();
    if (current.version !== change.expectedVersion)
      throw new QuietHoursError("QUIET_HOURS_CHANGED");
    const kept = change.enabled ? await this.#activate(change.periods) : undefined;
    for (const { ruleId } of current.rules) if (ruleId !== kept) await this.#retire(ruleId);
    return this.read();
  }

  async #activate(periods: readonly QuietPeriod[]): Promise<string> {
    const { params, summary } = this.#checked(periods);
    const ruleId = `${OWNER_RULE_ID_PREFIX}${digest([SOURCE, params]).slice(0, 24)}`;
    const now = this.#options.clock.now();
    const outcome = await this.#options.rules.create({
      ...this.#scope(),
      ruleId,
      parameters: { type: QUIET_HOURS_RULE_TYPE, params, summary },
      source: SOURCE,
      now,
    });
    if (outcome === "created") return ruleId;
    const stored = await this.#options.rules.read({ ...this.#scope(), ruleId });
    if (stored && stored.status !== "active")
      await this.#move(stored, "active", "owner_confirmed", now);
    return ruleId;
  }

  #checked(periods: readonly QuietPeriod[]) {
    try {
      const { params } = parseOwnerRuleParameters({
        type: QUIET_HOURS_RULE_TYPE,
        params: { periods, classes: [...PUSH_QUIET_CLASSES] },
        summary: quietHoursSummary(periods),
      });
      const summary = quietHoursSummary(params.periods);
      return { params, summary };
    } catch (error) {
      if (error instanceof RuleTypeError) throw new QuietHoursError("QUIET_HOURS_PERIODS_INVALID");
      throw error;
    }
  }

  async #retire(ruleId: string): Promise<void> {
    const stored = await this.#options.rules.read({ ...this.#scope(), ruleId });
    if (stored && stored.status !== "retired")
      await this.#move(stored, "retired", "owner_undo", this.#options.clock.now());
  }

  async #move(
    stored: StoredOwnerRule,
    status: "active" | "retired",
    reason: "owner_undo" | "owner_confirmed",
    now: string,
  ): Promise<void> {
    const moved = await this.#options.rules.setStatus({
      ...this.#scope(),
      ruleId: stored.ruleId,
      status,
      expectedRevision: stored.revision,
      reason,
      now,
    });
    if (!moved) throw new QuietHoursError("QUIET_HOURS_CHANGED");
  }
}
