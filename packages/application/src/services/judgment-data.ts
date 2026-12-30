import { dateTimeFormat } from "../date-time-format.js";
import { JudgmentFailure } from "../ports/judgment.js";

export const JUDGMENT_DATA_MAXIMUM_BYTES = 32_768;

export const judgmentDataBytes = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value), "utf8");

export function assertJudgmentDataFits(data: unknown): void {
  if (judgmentDataBytes(data) > JUDGMENT_DATA_MAXIMUM_BYTES)
    throw new JudgmentFailure("DATA_TOO_LARGE");
}

export function judgmentMoment(instant: string, timeZone: string): string {
  const at = new Date(instant);
  const time = dateTimeFormat("sv-SE", {
    timeZone,
    dateStyle: "short",
    timeStyle: "short",
  }).format(at);
  const weekday = dateTimeFormat("zh-CN", { timeZone, weekday: "long" }).format(at);
  return `${time.replace(" ", "T")} ${weekday}`;
}
