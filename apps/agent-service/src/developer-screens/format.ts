import type { DeveloperRow } from "@himawari-agent/gateway-contracts";

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
const LINE_CHARACTERS = 80;

export function percent(value: number | null): string {
  return value === null ? "—" : `${Math.round(value * 100)}%`;
}

export function seconds(ms: number | null): string {
  if (ms === null) return "—";
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)} 秒` : `${(ms / 60_000).toFixed(1)} 分钟`;
}

export function spokenTime(total: number): string {
  const minutes = Math.floor(total / 60);
  if (minutes === 0) return "不到 1 分钟";
  if (minutes < 60) return `${minutes} 分钟`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} 小时${rest > 0 ? ` ${rest} 分` : ""}`;
}

export function dollars(micros: number): string {
  return `$${(micros / 1e6).toFixed(2)}`;
}

export function wholeDollars(micros: number): string {
  return `$${Math.round(micros / 1e6)}`;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const known = formatters.get(timeZone);
  if (known) return known;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  formatters.set(timeZone, formatter);
  return formatter;
}

export function localParts(at: number, timeZone: string) {
  const parts = Object.fromEntries(
    formatterFor(timeZone)
      .formatToParts(new Date(at))
      .map((part) => [part.type, part.value]),
  );
  return {
    day: `${parts["year"]}-${parts["month"]}-${parts["day"]}`,
    month: Number(parts["month"]),
    date: Number(parts["day"]),
    time: `${parts["hour"]}:${parts["minute"]}`,
    second: parts["second"] as string,
  };
}

export function stamp(at: number, timeZone: string, withSeconds = false): string {
  const local = localParts(at, timeZone);
  return `${local.month}-${String(local.date).padStart(2, "0")} ${local.time}${withSeconds ? `:${local.second}` : ""}`;
}

export function row(input: Partial<DeveloperRow> & { title: string }): DeveloperRow {
  return {
    title: input.title,
    titleTone: input.titleTone ?? "ink",
    detail: input.detail ?? null,
    detailTone: input.detailTone ?? "sub",
    value: input.value ?? null,
    valueTone: input.valueTone ?? "ink",
    swatch: input.swatch ?? null,
    icon: input.icon ?? null,
    bar: input.bar ?? null,
    open: input.open ?? null,
    reveal: input.reveal ?? null,
  };
}

export function firstLine(text: string): string | null {
  const line = text
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  if (!line) return null;
  const characters = [...line];
  return characters.length > LINE_CHARACTERS
    ? `${characters.slice(0, LINE_CHARACTERS).join("")}…`
    : line;
}
