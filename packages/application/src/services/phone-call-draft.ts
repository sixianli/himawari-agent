import { PHONE_LEADS, type PhoneLead } from "@himawari-agent/prompt-catalog";
import type { PhoneCommitment } from "../ports/phone-call.js";

export const PHONE_ENDINGS = Object.freeze(["done", "ask_owner", "no_ai"] as const);
export type PhoneEnding = (typeof PHONE_ENDINGS)[number];

export interface PhoneDraft {
  readonly lead: PhoneLead | null;
  readonly say: string;
  readonly commit: PhoneCommitment | null;
  readonly offer: PhoneCommitment | null;
  readonly end: PhoneEnding | null;
}

const MAXIMUM_LINE_LENGTH = 300;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const WRITTEN_LEAD = /^\s*(?:```(?:json)?\s*)?\{\s*"lead"\s*:\s*"([^"\\]*)"/u;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isRealDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

function parseCommitment(raw: unknown): PhoneCommitment | undefined {
  if (!isRecord(raw)) return undefined;
  const { date, time, people, yenPerPerson = null, otherTerms = null } = raw;
  if (!isRealDate(date) || typeof time !== "string" || !TIME.test(time)) return undefined;
  if (!Number.isSafeInteger(people) || (people as number) < 1) return undefined;
  if (
    yenPerPerson !== null &&
    (!Number.isSafeInteger(yenPerPerson) || (yenPerPerson as number) < 0)
  )
    return undefined;
  if (otherTerms !== null && typeof otherTerms !== "string") return undefined;
  return Object.freeze({
    date,
    time,
    people: people as number,
    yenPerPerson: yenPerPerson as number | null,
    otherTerms: otherTerms === null || otherTerms.trim() === "" ? null : otherTerms.trim(),
  });
}

function knownLead(value: unknown): PhoneLead | null {
  return PHONE_LEADS.find((lead) => lead === value) ?? null;
}

export function phoneLeadWrittenIn(output: string): PhoneLead | null {
  return knownLead(WRITTEN_LEAD.exec(output)?.[1]);
}

export function parsePhoneDraft(output: string): PhoneDraft | undefined {
  const start = output.indexOf("{");
  const stop = output.lastIndexOf("}");
  if (start < 0 || stop < start) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(output.slice(start, stop + 1));
  } catch {
    return undefined;
  }
  if (!isRecord(raw)) return undefined;
  const { say, commit = null } = raw;
  const lead = knownLead(raw["lead"]);
  const end = PHONE_ENDINGS.find((ending) => ending === raw["end"]) ?? null;
  if (typeof say !== "string" || (end === null && (raw["end"] ?? null) !== null)) return undefined;
  const line = say.trim();
  if (line.length === 0 || line.length > MAXIMUM_LINE_LENGTH) return undefined;
  const offer = end === "ask_owner" ? (parseCommitment(raw["offer"]) ?? null) : null;
  if (commit === null) return Object.freeze({ lead, say: line, commit: null, offer, end });
  const commitment = parseCommitment(commit);
  return commitment
    ? Object.freeze({ lead, say: line, commit: commitment, offer, end })
    : undefined;
}
