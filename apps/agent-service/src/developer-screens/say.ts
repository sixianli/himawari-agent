import type { DeveloperBlock, DeveloperScreenRoute } from "@himawari-agent/gateway-contracts";
import { localDays, type ScreenContext } from "./context.js";
import { DAY_MS, HOUR_MS, localParts } from "./format.js";
import type { Judgement } from "./judge.js";

const MINUTE_MS = 60_000;
const SHORT_STEPS = [5 * MINUTE_MS, HOUR_MS, 3 * HOUR_MS] as const;
const SHORT_SLOTS = 24;
const DAILY_FROM_MS = 3 * DAY_MS;
const SLOTS_LIMIT = 400;
const LABELS_SHOWN = 7;

type ColumnsBlock = Extract<DeveloperBlock, { kind: "columns" }>;
type Segment = ColumnsBlock["columns"][number]["segments"][number];

export interface Issue {
  readonly level: "bad" | "look";
  readonly title: string;
  readonly value: string;
  readonly detail: string | null;
  readonly open: DeveloperScreenRoute;
}

export interface Finding {
  readonly judgement: Judgement;
  readonly title: string;
  readonly detail: string | null;
  readonly issues: readonly Issue[];
}

export interface Slot {
  readonly key: string;
  readonly label: string;
  readonly spoken: string;
  readonly start: number;
  readonly end: number;
  readonly earlier: boolean;
}

export function verdict(finding: Omit<Finding, "issues">): DeveloperBlock {
  return {
    kind: "verdict",
    judgement: finding.judgement,
    title: finding.title,
    detail: finding.detail,
  };
}

export function section(
  title: string,
  rows: Extract<DeveloperBlock, { kind: "card" }>["rows"],
): DeveloperBlock[] {
  return rows.length
    ? [
        { kind: "section", title },
        { kind: "card", rows },
      ]
    : [];
}

function spanName(context: ScreenContext): string | null {
  const span = context.to - context.from;
  for (const [unit, name, limit] of [
    [DAY_MS, "天", Number.POSITIVE_INFINITY],
    [HOUR_MS, "小时", 24],
  ] as const) {
    const count = Math.round(span / unit);
    if (count >= 1 && count <= limit && Math.abs(span - count * unit) <= MINUTE_MS)
      return unit === DAY_MS && count === 1 ? "24 小时" : `${count} ${name}`;
  }
  return null;
}

export function thisRange(context: ScreenContext): string {
  const name = spanName(context);
  return name === null ? "这段时间" : `这 ${name}`;
}

export function earlierRange(context: ScreenContext): string {
  const name = spanName(context);
  return name === null ? "前一段" : `前 ${name}`;
}

export function dayName(at: number, timeZone: string): string {
  const local = localParts(at, timeZone);
  return `${local.month} 月 ${local.date} 日`;
}

export function slots(context: ScreenContext): Slot[] {
  const span = context.to - context.from;
  if (span < DAILY_FROM_MS) {
    const step = SHORT_STEPS.find((size) => span / size <= SHORT_SLOTS) ?? 3 * HOUR_MS;
    const start = context.earlier ? context.from - span : context.from;
    const first = Math.ceil(start / step) * step;
    return Array.from({ length: Math.ceil((context.to - first) / step) }, (_, index) => {
      const at = first + index * step;
      const { time } = localParts(at, context.timeZone);
      return {
        key: new Date(at).toISOString(),
        label: time,
        spoken: `${dayName(at, context.timeZone)} ${time}`,
        start: at,
        end: at + step,
        earlier: at < context.from,
      };
    });
  }
  const daily = (from: number) =>
    localDays(from, context.to, context.timeZone).map((day) => ({
      ...day,
      start: Math.max(day.start, from),
    }));
  const both = context.earlier ? daily(context.from - span) : [];
  const days = both.length && both.length <= SLOTS_LIMIT ? both : daily(context.from);
  return days.slice(-SLOTS_LIMIT).map((day) => ({
    key: day.key,
    label: `${Number(day.key.slice(8))}日`,
    spoken: dayName(day.start, context.timeZone),
    start: day.start,
    end: day.end,
    earlier: day.start < context.from,
  }));
}

export function columns(input: {
  readonly title: string;
  readonly hint?: string | null;
  readonly format: ColumnsBlock["format"];
  readonly slots: readonly Slot[];
  readonly segments: (slot: Slot) => readonly Segment[];
  readonly spoken: (slot: Slot) => string;
  readonly legend?: ColumnsBlock["legend"];
  readonly maximum?: number;
  readonly selected?: string | null;
  readonly open?: (slot: Slot) => DeveloperScreenRoute | null;
}): DeveloperBlock {
  const every = Math.max(1, Math.ceil(input.slots.length / LABELS_SHOWN));
  const list = input.slots.map((slot, index) => {
    const selected = input.selected === slot.key;
    return {
      label: selected || (input.slots.length - 1 - index) % every === 0 ? slot.label : null,
      spoken: `${slot.spoken}，${input.spoken(slot)}`,
      segments: input.segments(slot).filter((segment) => segment.value > 0),
      faded: input.selected ? !selected : false,
      selected,
      open: input.open?.(slot) ?? null,
    };
  });
  const highest = Math.max(
    0,
    ...list.map((column) => column.segments.reduce((sum, segment) => sum + segment.value, 0)),
  );
  return {
    kind: "columns",
    title: input.title,
    hint: input.hint ?? null,
    maximum: input.maximum ?? (highest || 1),
    format: input.format,
    columns: list,
    legend: input.legend ?? [],
  };
}
