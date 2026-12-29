import type { ProactivePriority, ProactiveResult } from "../ports/proactive-checks.js";

export function isReminderWorthy(
  result: ProactiveResult,
  priority: ProactivePriority | null,
  floor: boolean,
): boolean {
  if (result === "act") return priority !== "low" || floor;
  if (result === "check") return true;
  if (result === "know") return floor;
  return false;
}

interface ZonedParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly weekday: number;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const ZONED_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function zonedFormatter(timeZone: string): Intl.DateTimeFormat {
  const known = ZONED_FORMATTERS.get(timeZone);
  if (known) return known;
  const created = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    weekday: "short",
    hourCycle: "h23",
  });
  if (ZONED_FORMATTERS.size < 64) ZONED_FORMATTERS.set(timeZone, created);
  return created;
}

export function zonedParts(at: string, timeZone: string): ZonedParts {
  const parts = Object.fromEntries(
    zonedFormatter(timeZone)
      .formatToParts(new Date(at))
      .map(({ type, value }) => [type, value]),
  );
  return {
    year: Number(parts["year"]),
    month: Number(parts["month"]),
    day: Number(parts["day"]),
    hour: Number(parts["hour"]),
    minute: Number(parts["minute"]),
    weekday: WEEKDAYS[parts["weekday"] ?? ""] ?? 0,
  };
}

export function zonedTime(
  date: { readonly year: number; readonly month: number; readonly day: number },
  minutes: number,
  timeZone: string,
): string {
  const wall = Date.UTC(date.year, date.month - 1, date.day, 0, minutes);
  let guess = wall;
  for (let step = 0; step < 3; step++) {
    const local = zonedParts(new Date(guess).toISOString(), timeZone);
    const shown = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
    guess += wall - shown;
  }
  return new Date(guess).toISOString();
}

export function startOfZonedDay(at: string, timeZone: string): string {
  return zonedTime(zonedParts(at, timeZone), 0, timeZone);
}

export function startOfNextZonedDay(at: string, timeZone: string): string {
  return zonedTime(shiftDays(zonedParts(at, timeZone), 1), 0, timeZone);
}

function shiftDays(
  date: { readonly year: number; readonly month: number; readonly day: number },
  days: number,
) {
  const shifted = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}
