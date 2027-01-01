import {
  array,
  booleanValue,
  ContractValidationError,
  enumeration,
  type InferSchema,
  integer,
  object,
  optional,
  timestamp,
} from "./validation.js";

export const STANDBY_FACTS_AT_ONCE = 200;
const DAY_MS = 86_400_000;

const standbyFact = object({
  at: timestamp,
  what: enumeration([
    "woke",
    "nearly",
    "call_over",
    "interrupted",
    "came_back",
    "stopped",
    "hour",
    "opened_by_action",
  ]),
  mic: optional(enumeration(["headset", "phone"])),
  ears: optional(booleanValue),
  locked: optional(booleanValue),
  confidence: optional(integer(0, 1000)),
  muffled: optional(integer(-100, 100)),
  chimeMs: optional(integer(0, DAY_MS)),
  afterNearlyMs: optional(integer(0, DAY_MS)),
  sentences: optional(integer(0, 10_000)),
  listenedSeconds: optional(integer(0, 86_400)),
  judgedSeconds: optional(integer(0, 86_400)),
  batteryPermille: optional(integer(0, 1000)),
  charging: optional(booleanValue),
  why: optional(
    enumeration([
      "owner",
      "microphone",
      "phone_call",
      "low_power",
      "hot",
      "not_allowed",
      "not_opened",
      "opened",
    ]),
  ),
});

export type StandbyFact = InferSchema<typeof standbyFact>;

const standbyFacts = object({ facts: array(standbyFact) });

export function parseStandbyFacts(body: unknown): readonly StandbyFact[] {
  const { facts } = standbyFacts.parse(body);
  if (facts.length === 0 || facts.length > STANDBY_FACTS_AT_ONCE)
    throw new ContractValidationError(
      "$.facts",
      `must have between 1 and ${STANDBY_FACTS_AT_ONCE} facts`,
    );
  return facts;
}
