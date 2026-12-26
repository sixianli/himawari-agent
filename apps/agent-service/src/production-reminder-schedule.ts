import type { MemoryReminderSchedule } from "@himawari-agent/application";
import { localDayStart } from "@himawari-agent/memory-engine";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/u;
const LOCAL_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})$/u;
const HOUR = 3_600_000;
const DATE_ONLY_REMIND_HOUR = 9;
const MAXIMUM_YEARLY_CATCH_UP = 200;
const MAXIMUM_REMINDER_HORIZON = 2 * 366 * 24 * HOUR;

function laterYear(localValue: string, years: number): string {
  return localValue.replace(/^\d{4}/u, (year) => String(Number(year) + years).padStart(4, "0"));
}

export function reminderSchedule(
  dueAt: unknown,
  repeat: unknown,
  sentAt: string | undefined,
  ownerTimeZone: string,
  remindBeforeMinutes = 0,
  pinnedTimeZone: string | null = null,
): MemoryReminderSchedule | undefined {
  const timeZone = pinnedTimeZone ?? ownerTimeZone;
  if (typeof dueAt !== "string" || sentAt === undefined) return undefined;
  if (!Number.isInteger(remindBeforeMinutes) || remindBeforeMinutes < 0) return undefined;
  const lead = remindBeforeMinutes * 60_000;
  const sent = Date.parse(sentAt);
  if (!Number.isFinite(sent)) return undefined;
  const yearly = repeat === "yearly";
  const resolve = (value: string) => {
    const timed = LOCAL_TIME.exec(value);
    const day = timed ? timed[1] : value;
    if (!day || !DATE_ONLY.test(day)) return null;
    const start = localDayStart(day, timeZone);
    if (start === null) return null;
    const hours = timed ? Number(timed[2]) : DATE_ONLY_REMIND_HOUR;
    const minutes = timed ? Number(timed[3]) : 0;
    if (hours > 23 || minutes > 59) return null;
    const due = Date.parse(start) + hours * HOUR + minutes * 60_000;
    return { due, remind: Math.max(due - lead, sent) };
  };
  const local = dueAt.trim();
  let resolved = resolve(local);
  if (resolved === null) return undefined;
  if (yearly)
    for (let years = 1; years <= MAXIMUM_YEARLY_CATCH_UP && resolved.due <= sent; years += 1) {
      resolved = resolve(laterYear(local, years));
      if (resolved === null) return undefined;
    }
  if (resolved.due <= sent || resolved.due - sent > MAXIMUM_REMINDER_HORIZON) return undefined;
  return {
    dueAt: new Date(resolved.due).toISOString(),
    remindAt: new Date(resolved.remind).toISOString(),
    repeat: yearly ? "yearly" : "none",
    floating: pinnedTimeZone === null,
    timeZone,
  };
}
