export const DEFAULT_MINIMUM_SAMPLES = 5;
export const WILSON_Z = 1.96;
export const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

export const CALIBRATION_RATINGS = ["useful", "unneeded", "missed"] as const;
export type CalibrationRating = (typeof CALIBRATION_RATINGS)[number];

export const CALIBRATION_GROUPS = [
  "proactive_pushed",
  "proactive_silent",
  "memory_skipped",
  "memory_kept",
  "consolidation",
  "memory_pending",
  "context_truncation",
  "retrieval_degrade",
  "external_read",
  "rule_review",
  "memory_capture_failed",
] as const;
export type CalibrationGroup = (typeof CALIBRATION_GROUPS)[number];

export const MAIN_CALIBRATION_GROUPS: readonly CalibrationGroup[] = Object.freeze([
  "proactive_pushed",
  "proactive_silent",
  "memory_skipped",
  "memory_kept",
  "consolidation",
]);

export const APPLICABLE_RATINGS: Readonly<Record<CalibrationGroup, readonly CalibrationRating[]>> =
  {
    proactive_pushed: ["useful", "unneeded"],
    proactive_silent: ["useful", "missed"],
    memory_skipped: ["useful", "missed"],
    memory_kept: ["useful", "unneeded"],
    consolidation: ["useful", "unneeded"],
    memory_pending: ["useful", "unneeded"],
    context_truncation: ["useful", "unneeded"],
    retrieval_degrade: ["useful", "unneeded"],
    external_read: ["useful", "unneeded"],
    rule_review: ["useful", "unneeded"],
    memory_capture_failed: ["useful", "missed"],
  };

export interface Proportion {
  readonly successes: number;
  readonly samples: number;
  readonly enough: boolean;
  readonly value: number | null;
  readonly low: number | null;
  readonly high: number | null;
}

export interface CalibrationWindow {
  readonly start: string;
  readonly end: string;
  readonly days: number;
  readonly label: string;
  readonly startDate: string;
  readonly endDate: string;
}

export interface CalibrationDecisionRow {
  readonly kind: string;
  readonly outcome: string | null;
  readonly ownerRating: CalibrationRating | null;
}

export interface GroupSummary {
  readonly group: CalibrationGroup;
  readonly total: number;
  readonly rated: number;
  readonly useful: number;
  readonly unneeded: number;
  readonly missed: number;
  readonly applicable: readonly CalibrationRating[];
  readonly rates: Readonly<Record<CalibrationRating, Proportion | null>>;
}

export function wilsonInterval(
  successes: number,
  samples: number,
  z = WILSON_Z,
): { readonly low: number; readonly high: number } | null {
  if (!Number.isInteger(samples) || samples <= 0) return null;
  const share = successes / samples;
  const z2 = z * z;
  const denominator = 1 + z2 / samples;
  const center = (share + z2 / (2 * samples)) / denominator;
  const half =
    (z * Math.sqrt((share * (1 - share)) / samples + z2 / (4 * samples * samples))) / denominator;
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

export function proportion(
  successes: number,
  samples: number,
  minimumSamples = DEFAULT_MINIMUM_SAMPLES,
): Proportion {
  const interval = wilsonInterval(successes, samples);
  const enough = samples >= minimumSamples && interval !== null;
  return {
    successes,
    samples,
    enough,
    value: enough ? successes / samples : null,
    low: enough && interval ? interval.low : null,
    high: enough && interval ? interval.high : null,
  };
}

export function jstDate(ms: number): string {
  return new Date(ms + JST_OFFSET_MS).toISOString().slice(0, 10);
}

export function jstDayStart(day: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day))
    throw new RangeError("CALIBRATION_WINDOW_END：日期要写成 YYYY-MM-DD（日本时间）");
  const parsed = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== day)
    throw new RangeError("CALIBRATION_WINDOW_END：日期无效");
  return parsed - JST_OFFSET_MS;
}

export function addDays(day: string, days: number): string {
  return jstDate(jstDayStart(day) + days * DAY_MS);
}

export function resolveWindow({
  end,
  days = 7,
  now = new Date(),
}: {
  readonly end?: string | null;
  readonly days?: number;
  readonly now?: Date;
} = {}): CalibrationWindow {
  if (!Number.isInteger(days) || days < 1 || days > 366)
    throw new RangeError("CALIBRATION_WINDOW_DAYS：天数必须是 1 到 366 的整数");
  const endMs =
    end === undefined || end === null
      ? Math.floor((now.getTime() + JST_OFFSET_MS) / DAY_MS) * DAY_MS - JST_OFFSET_MS
      : jstDayStart(end);
  const startMs = endMs - days * DAY_MS;
  return {
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    days,
    label: `${jstDate(startMs)} 至 ${jstDate(endMs - 1)}（日本时间）`,
    startDate: jstDate(startMs),
    endDate: jstDate(endMs),
  };
}

export function calibrationGroup(row: CalibrationDecisionRow): CalibrationGroup | null {
  if (row.kind === "rule_review" && row.outcome?.startsWith("owner_")) return null;
  if (row.kind === "proactive")
    return row.outcome === "silent" ? "proactive_silent" : "proactive_pushed";
  if (row.kind === "memory_candidate") {
    if (row.outcome === "discarded") return "memory_skipped";
    if (
      row.outcome === "capture_retrying" ||
      row.outcome === "capture_queued" ||
      row.outcome === "capture_gave_up"
    )
      return "memory_capture_failed";
    if (row.outcome === "kept") return "memory_kept";
    return "memory_pending";
  }
  return (CALIBRATION_GROUPS as readonly string[]).includes(row.kind)
    ? (row.kind as CalibrationGroup)
    : null;
}

export function summarizeDecisions(
  rows: readonly CalibrationDecisionRow[],
  minimumSamples = DEFAULT_MINIMUM_SAMPLES,
): readonly GroupSummary[] {
  const grouped = new Map<CalibrationGroup, CalibrationDecisionRow[]>();
  for (const row of rows) {
    const group = calibrationGroup(row);
    if (group === null) continue;
    grouped.set(group, [...(grouped.get(group) ?? []), row]);
  }
  return CALIBRATION_GROUPS.filter((group) => grouped.has(group)).map((group) => {
    const ofGroup = grouped.get(group) ?? [];
    const rated = ofGroup.filter((row) => row.ownerRating !== null);
    const count = (rating: CalibrationRating) =>
      rated.filter((row) => row.ownerRating === rating).length;
    const applicable = APPLICABLE_RATINGS[group];
    const rate = (rating: CalibrationRating) =>
      applicable.includes(rating) ? proportion(count(rating), rated.length, minimumSamples) : null;
    return {
      group,
      total: ofGroup.length,
      rated: rated.length,
      useful: count("useful"),
      unneeded: count("unneeded"),
      missed: count("missed"),
      applicable,
      rates: { useful: rate("useful"), unneeded: rate("unneeded"), missed: rate("missed") },
    };
  });
}

export interface CalibrationStatement {
  get(...parameters: unknown[]): unknown;
  all(...parameters: unknown[]): unknown[];
}

export interface CalibrationDatabase {
  prepare(sql: string): CalibrationStatement;
}

const ISO_PATTERN = "????-??-??T??:??:??.???Z";

export const EXTERNAL_PROPOSAL_REASON_PATTERN = "mcp!_proposal!_%";

export const CALIBRATION_MAIL_SOURCE = "gmail";

export const CALIBRATION_SQL = Object.freeze({
  badDecisionTimes: `SELECT count(*) AS n FROM decision_ledger WHERE checked_at NOT GLOB '${ISO_PATTERN}'`,
  decisions: `SELECT decision.kind AS kind, COALESCE(decision.outcome, decision.verdict) AS outcome,
      decision.owner_rating AS ownerRating
    FROM decision_ledger decision
    WHERE decision.owner_id = ? AND decision.agent_id = ?
      AND decision.checked_at >= ? AND decision.checked_at < ?
      AND NOT (decision.kind = 'memory_candidate'
        AND COALESCE(decision.reason_code, '') LIKE '${EXTERNAL_PROPOSAL_REASON_PATTERN}' ESCAPE '!')
    ORDER BY decision.checked_at, decision.id`,
});

export function assertTimestampFormat(database: CalibrationDatabase): void {
  const count = (sql: string) => (database.prepare(sql).get() as { n: number }).n;
  const bad = count(CALIBRATION_SQL.badDecisionTimes);
  if (bad > 0)
    throw new Error(
      `CALIBRATION_TIMESTAMP_FORMAT：有 ${bad} 条记录的时间不是 UTC 毫秒加 Z 的格式，按时间窗口统计会错，不出结果。`,
    );
}

export function readCalibrationRows(
  database: CalibrationDatabase,
  {
    ownerId,
    agentId,
    start,
    end,
  }: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly start: string;
    readonly end: string;
  },
): readonly CalibrationDecisionRow[] {
  assertTimestampFormat(database);
  return database
    .prepare(CALIBRATION_SQL.decisions)
    .all(ownerId, agentId, start, end) as CalibrationDecisionRow[];
}

export * from "./thresholds.ts";
