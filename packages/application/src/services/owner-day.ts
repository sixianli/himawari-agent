import { dateTimeFormat } from "../date-time-format.js";
import { startOfZonedDay, zonedParts, zonedTime } from "./proactive-rules.js";

const NEXT_DAY_PROBE_MS = 30 * 3_600_000;
const UTC_INSTANT = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)Z(?![\w:+-])/gu;
const OWNER_LOCAL_INPUT = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/u;

export function ownerLocalTimestamp(at: string, timeZone: string): string {
  const instant = Date.parse(at);
  const seconds = Math.floor(instant / 1_000) * 1_000;
  const local = zonedParts(new Date(seconds).toISOString(), timeZone);
  const wall = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
  const offsetMinutes = Math.round((wall - Math.floor(seconds / 60_000) * 60_000) / 60_000);
  const pad = (value: number) => String(value).padStart(2, "0");
  const sign = offsetMinutes < 0 ? "-" : "+";
  const offset = Math.abs(offsetMinutes);
  return `${local.year}-${pad(local.month)}-${pad(local.day)}T${pad(local.hour)}:${pad(local.minute)}:${pad(new Date(seconds).getUTCSeconds())}${sign}${pad(Math.floor(offset / 60))}:${pad(offset % 60)}`;
}

export function localizeUtcInstants(text: string, timeZone: string): string {
  return text.replace(UTC_INSTANT, (instant, body: string) =>
    Number.isFinite(Date.parse(`${body}Z`)) ? ownerLocalTimestamp(`${body}Z`, timeZone) : instant,
  );
}

export function ownerLocalInstant(value: string, timeZone: string): number | null {
  const match = OWNER_LOCAL_INPUT.exec(value.trim());
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  )
    return null;
  const hours = match[4] === undefined ? 0 : Number(match[4]);
  const minutes = match[5] === undefined ? 0 : Number(match[5]);
  if (hours > 23 || minutes > 59) return null;
  return Date.parse(zonedTime({ year, month, day }, hours * 60 + minutes, timeZone));
}

export function ownerLocalDay(at: string | number, timeZone: string): string {
  const parts = dateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(at));
  const read = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${read("year")}-${read("month")}-${read("day")}`;
}

export interface OwnerDayBounds {
  readonly day: string;
  readonly start: string;
  readonly end: string;
}

export function ownerDayBounds(at: string, timeZone: string): OwnerDayBounds {
  const start = startOfZonedDay(at, timeZone);
  const end = startOfZonedDay(
    new Date(Date.parse(start) + NEXT_DAY_PROBE_MS).toISOString(),
    timeZone,
  );
  return Object.freeze({ day: ownerLocalDay(start, timeZone), start, end });
}
