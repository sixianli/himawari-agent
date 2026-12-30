import {
  array,
  boundedString,
  ContractValidationError,
  describeSchema,
  machineString,
  nullable,
  object,
  type Schema,
  timestamp,
} from "./validation.js";

export const calendarDay: Schema<string> = {
  parse(input, path = "$") {
    if (typeof input !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(input))
      throw new ContractValidationError(path, "expected a calendar day");
    return input;
  },
};
const chatDeletionDaysSchema = object({
  dates: array(calendarDay),
  timeZone: boundedString(64),
  until: timestamp,
});
const chatDeletionRoundsShape = object({
  threadId: nullable(machineString),
  messageIds: array(machineString),
  days: nullable(chatDeletionDaysSchema),
});
export type ChatDeletionRounds = ReturnType<typeof chatDeletionRoundsShape.parse>;
export const chatDeletionRoundsSchema: Schema<ChatDeletionRounds> = {
  describe: () => describeSchema(chatDeletionRoundsShape),
  parse(input, path = "$") {
    const rounds = chatDeletionRoundsShape.parse(input, path);
    const { messageIds, days } = rounds;
    if (new Set(messageIds).size !== messageIds.length)
      throw new ContractValidationError(path, "expected each message named once");
    if (days === null ? messageIds.length === 0 : days.dates.length === 0)
      throw new ContractValidationError(path, "expected messages, or days");
    return rounds;
  },
};
