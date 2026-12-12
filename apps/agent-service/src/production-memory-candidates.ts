import { createHash } from "node:crypto";
import {
  AutomaticMemoryService,
  type ClockPort,
  type DataClassification,
  type DecisionLedgerPort,
  type ExtractedMemoryCandidate,
  type IncrementalMemoryProductPort,
  MEMORY_CATEGORIES,
  type MemoryBookStorePort,
  type MemoryCategory,
  type MemoryExtractionAuditRecord,
  type MemoryPersonLinkMention,
  type MemoryPersonMention,
  type MemoryReminderSchedule,
  type MemoryReminderStorePort,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type RuntimeRequest,
  type SensitiveMemoryApprovalRequest,
  type SensitiveMemoryApprovalStatePort,
  type SensitiveMemoryCandidatePort,
} from "@himawari-agent/application";
import { localDayStart } from "@himawari-agent/memory-engine";
import { MEMORY_CONFIRMATION_JUDGE } from "@himawari-agent/prompt-catalog";
import { containsCredential, isSafeToIndex } from "@himawari-agent/sensitive-capture";
import { putPayloadOnce } from "./payload-once.js";

type MemoryId = NonNullable<ExtractedMemoryCandidate["existingMemoryId"]>;
const createMemoryId = (value: string) => value as MemoryId;

const MAXIMUM_SOURCE_CHARACTERS = 6000;

export function confirmedFirstByRecency<
  T extends { readonly updatedAt: string; readonly attributes?: { readonly tentative?: boolean } },
>(records: readonly T[]): T[] {
  return [...records].sort(
    (left, right) =>
      Number(left.attributes?.tentative === true) - Number(right.attributes?.tentative === true) ||
      right.updatedAt.localeCompare(left.updatedAt),
  );
}
const MAXIMUM_CANDIDATES = 8;
const MAXIMUM_MEMORY_CHARACTERS = 500;
const MAXIMUM_SUPPORT_CACHE = 500;
const SUPPORT_JUDGE_VERSION = createHash("sha256")
  .update(MEMORY_CONFIRMATION_JUDGE.text)
  .digest("hex");
const CLASSIFICATION_RANK: Record<DataClassification, number> = {
  public: 0,
  private: 1,
  sensitive: 2,
  restricted: 3,
};
const CATEGORIES = new Set<string>(MEMORY_CATEGORIES);
const MINIMUM_QUOTE_CHARACTERS = 8;
const MAXIMUM_QUOTE_CHARACTERS = 300;
const MAXIMUM_ENTITIES = 8;
const MAXIMUM_SUB_CATEGORIES = 8;
const MAXIMUM_SUB_CATEGORY_CHARACTERS = 12;
const MAXIMUM_PEOPLE = 8;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/u;
const LOCAL_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})$/u;
const HOUR = 3_600_000;
const DATE_ONLY_REMIND_HOUR = 9;
const MAXIMUM_YEARLY_CATCH_UP = 200;
const MAXIMUM_REMINDER_HORIZON = 2 * 366 * 24 * HOUR;

const KINDS = new Set<ExtractedMemoryCandidate["kind"]>([
  "durable_fact",
  "decision",
  "commitment",
  "experience",
  "transient",
]);
const DECISIONS = new Set<string>(["create", "update", "merge", "unchanged", "supersede"]);

export interface ExistingMemoryText {
  readonly id: MemoryId;
  readonly text: string;
  readonly stance?: string | null;
  readonly tentative?: boolean;
  readonly category?: MemoryCategory;
}

export interface ParsedMemoryCandidates {
  readonly candidates: readonly ExtractedMemoryCandidate[];
  readonly explicitOrdinal: number | null;
  readonly unverifiedEvidence: number;
  readonly rejectedCandidates: readonly ExtractedMemoryCandidate[];
  readonly invalidCandidates: number;
  readonly returnedNone: boolean;
  readonly supportChecks: readonly SupportCheck[];
}

function evidenceText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\s\p{P}]/gu, "")
    .toLowerCase();
}

export function quoteFromOwnerMessage(quote: string, ownerMessage: string): boolean {
  const normalizedQuote = evidenceText(quote);
  const normalizedMessage = evidenceText(ownerMessage);
  const minimum = Math.min(MINIMUM_QUOTE_CHARACTERS, [...normalizedMessage].length);
  return (
    [...normalizedQuote].length >= Math.max(1, minimum) &&
    normalizedMessage.includes(normalizedQuote)
  );
}

export interface SupportCheck {
  readonly key: string;
  readonly memoryText: string;
  readonly quote: string;
}

export class SupportVerdictCache {
  readonly #known = new Map<string, boolean>();

  get(check: SupportCheck, classification: DataClassification): boolean | undefined {
    return this.#known.get(this.#key(check, classification));
  }

  set(check: SupportCheck, classification: DataClassification, verdict: boolean): void {
    if (this.#known.size >= MAXIMUM_SUPPORT_CACHE) this.#known.clear();
    this.#known.set(this.#key(check, classification), verdict);
  }

  #key(check: SupportCheck, classification: DataClassification): string {
    return createHash("sha256")
      .update(
        `${SUPPORT_JUDGE_VERSION}\u0000${classification}\u0000${check.memoryText}\u0000${check.quote}`,
      )
      .digest("hex");
  }
}

export function supportCheckKey(memoryId: string, quote: string): string {
  return `${memoryId}\u0000${quote}`;
}

export function memoryConfirmationJudgePrompt(memoryText: string, quote: string): string {
  return [
    MEMORY_CONFIRMATION_JUDGE.text,
    JSON.stringify({
      pendingMemory: memoryText.slice(0, MAXIMUM_MEMORY_CHARACTERS),
      ownerQuote: quote.slice(0, MAXIMUM_SOURCE_CHARACTERS),
    }),
  ].join("\n");
}

export function parseSupportVerdict(output: string): boolean {
  const parsed = jsonObject(output);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof (parsed as { supports?: unknown }).supports !== "boolean"
  )
    throw new Error("MEMORY_CAPTURE_RESPONSE_INVALID");
  return (parsed as { supports: boolean }).supports;
}

function laterYear(localValue: string, years: number): string {
  return localValue.replace(/^\d{4}/u, (year) => String(Number(year) + years).padStart(4, "0"));
}

export function reminderSchedule(
  dueAt: unknown,
  repeat: unknown,
  sentAt: string | undefined,
  timeZone = "UTC",
  remindBeforeMinutes = 0,
): MemoryReminderSchedule | undefined {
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
  };
}

function jsonObject(output: string): unknown {
  const trimmed = output
    .trim()
    .replace(/^```(?:json)?\s*/iu, "")
    .replace(/\s*```$/u, "");
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("MEMORY_CAPTURE_RESPONSE_INVALID");
  return JSON.parse(trimmed.slice(start, end + 1));
}

export function parseMemoryCandidates(input: {
  readonly output: string;
  readonly sourceRef: string;
  readonly extraSourceRefs?: readonly string[];
  readonly sourceClassification: DataClassification;
  readonly existingIds: ReadonlySet<string>;
  readonly tentativeMemories?: ReadonlyMap<
    string,
    { readonly text: string; readonly category: MemoryCategory }
  >;
  readonly ownerMessage?: string;
  readonly supportVerdicts?: ReadonlyMap<string, boolean>;
  readonly sentAt?: string;
  readonly timeZone?: string;
  readonly subCategories?: Readonly<Record<string, readonly string[]>>;
  readonly knownPersonIds?: ReadonlySet<string>;
  readonly restore?: (text: string) => string;
}): ParsedMemoryCandidates {
  const restore = input.restore ?? ((text: string) => text);
  const subCategories = new Map(
    Object.entries(input.subCategories ?? {}).map(([category, names]) => [
      category,
      new Set(names),
    ]),
  );
  const subCategoryFor = (category: MemoryCategory, value: unknown): string | null => {
    if (typeof value !== "string" || category === "relationship" || category === "event")
      return null;
    const name = value.normalize("NFKC").trim();
    if (name.length === 0 || [...name].length > MAXIMUM_SUB_CATEGORY_CHARACTERS) return null;
    const known = subCategories.get(category) ?? new Set<string>();
    if (!known.has(name)) {
      if (known.size >= MAXIMUM_SUB_CATEGORIES) return null;
      known.add(name);
      subCategories.set(category, known);
    }
    return name;
  };
  const shortText = (value: unknown, maximum: number): string | null => {
    if (typeof value !== "string") return null;
    const text = value.normalize("NFKC").trim();
    return text.length === 0 || [...text].length > maximum ? null : text;
  };
  const knownPerson = (value: unknown): string | null =>
    typeof value === "string" && input.knownPersonIds?.has(value) ? value : null;
  const parsed = jsonObject(input.output);
  if (typeof parsed !== "object" || parsed === null || !("memories" in parsed))
    throw new Error("MEMORY_CAPTURE_RESPONSE_INVALID");
  const items = (parsed as { memories: unknown }).memories;
  if (!Array.isArray(items)) throw new Error("MEMORY_CAPTURE_RESPONSE_INVALID");
  const candidates: ExtractedMemoryCandidate[] = [];
  const rejectedCandidates: ExtractedMemoryCandidate[] = [];
  let explicitOrdinal: number | null = null;
  let unverifiedEvidence = 0;
  let invalidCandidates = 0;
  const supportChecks: SupportCheck[] = [];
  for (const item of items.slice(0, MAXIMUM_CANDIDATES)) {
    if (typeof item !== "object" || item === null) {
      invalidCandidates += 1;
      continue;
    }
    const value = item as Record<string, unknown>;
    const text = typeof value["text"] === "string" ? restore(value["text"].trim()) : "";
    const kind = value["kind"] as ExtractedMemoryCandidate["kind"];
    const requestedDecision = value["decision"];
    const existing =
      typeof value["existingMemoryId"] === "string" &&
      input.existingIds.has(value["existingMemoryId"])
        ? createMemoryId(value["existingMemoryId"])
        : null;
    if (
      !text ||
      text.length > MAXIMUM_MEMORY_CHARACTERS ||
      !KINDS.has(kind) ||
      typeof requestedDecision !== "string" ||
      !DECISIONS.has(requestedDecision) ||
      (requestedDecision !== "create" && existing === null)
    ) {
      invalidCandidates += 1;
      continue;
    }
    const supersedes = requestedDecision === "supersede" ? existing : null;
    const decision: ExtractedMemoryCandidate["decision"] =
      requestedDecision === "supersede" || existing === null
        ? "create"
        : (requestedDecision as ExtractedMemoryCandidate["decision"]);
    const quote = typeof value["quote"] === "string" ? restore(value["quote"]) : "";
    const dataClassification: DataClassification =
      value["classification"] === "restricted" ||
      containsCredential(text) ||
      containsCredential(quote)
        ? "restricted"
        : CLASSIFICATION_RANK[input.sourceClassification] > CLASSIFICATION_RANK.private
          ? input.sourceClassification
          : "private";
    const evidenceVerified =
      input.ownerMessage !== undefined && quoteFromOwnerMessage(quote, input.ownerMessage);
    const confirmsTentative =
      existing !== null &&
      input.tentativeMemories?.has(existing) === true &&
      (decision === "unchanged" || decision === "update" || decision === "merge");
    const supportKey = existing === null ? "" : supportCheckKey(existing, quote);
    if (confirmsTentative && evidenceVerified && !input.supportVerdicts?.has(supportKey))
      supportChecks.push({
        key: supportKey,
        memoryText: input.tentativeMemories?.get(existing)?.text ?? "",
        quote,
      });
    const evidenceRejected =
      (input.ownerMessage !== undefined &&
        decision !== "unchanged" &&
        dataClassification !== "restricted" &&
        !evidenceVerified) ||
      (confirmsTentative && (!evidenceVerified || input.supportVerdicts?.get(supportKey) !== true));
    const category = (
      typeof value["category"] === "string" && CATEGORIES.has(value["category"])
        ? value["category"]
        : "other"
    ) as MemoryCategory;
    const importancePermille =
      typeof value["importance"] === "number" && Number.isFinite(value["importance"])
        ? Math.max(0, Math.min(1000, Math.round(value["importance"])))
        : 500;
    const entities = Array.isArray(value["entities"])
      ? [
          ...new Set(
            value["entities"]
              .filter((entity): entity is string => typeof entity === "string")
              .map((entity) => entity.normalize("NFKC").trim())
              .filter(
                (entity) => entity.length > 0 && entity.length <= 64 && isSafeToIndex(entity),
              ),
          ),
        ].slice(0, MAXIMUM_ENTITIES)
      : [];
    const validFrom =
      typeof value["validFrom"] === "string" &&
      DATE_ONLY.test(value["validFrom"]) &&
      !Number.isNaN(Date.parse(`${value["validFrom"]}T00:00:00.000Z`))
        ? value["validFrom"]
        : null;
    const subCategory = subCategoryFor(category, value["subCategory"]);
    const stance = shortText(value["stance"], 16);
    const people: MemoryPersonMention[] = Array.isArray(value["people"])
      ? value["people"]
          .filter(
            (person): person is Record<string, unknown> =>
              typeof person === "object" && person !== null,
          )
          .flatMap((person) => {
            const name = shortText(person["name"], 64);
            if (!name) return [];
            return [
              {
                name,
                aliases: Array.isArray(person["aliases"])
                  ? person["aliases"]
                      .map((alias) => shortText(alias, 64))
                      .filter((alias): alias is string => alias !== null)
                      .slice(0, MAXIMUM_ENTITIES)
                  : [],
                relation: shortText(person["relation"], 32),
                reverseRelation: shortText(person["reverseRelation"], 32),
                personId: knownPerson(person["personId"]),
                maybeSameAs: knownPerson(person["maybeSameAs"]),
              },
            ];
          })
          .slice(0, MAXIMUM_PEOPLE)
      : [];
    const personLinks: MemoryPersonLinkMention[] = Array.isArray(value["personLinks"])
      ? value["personLinks"]
          .filter(
            (link): link is Record<string, unknown> => typeof link === "object" && link !== null,
          )
          .flatMap((link) => {
            const from = shortText(link["from"], 64);
            const to = shortText(link["to"], 64);
            const relation = shortText(link["relation"], 32);
            return from && to && relation
              ? [{ from, to, relation, reverseRelation: shortText(link["reverseRelation"], 32) }]
              : [];
          })
          .slice(0, MAXIMUM_PEOPLE)
      : [];
    const inference = value["inference"] === true;
    const rawConfidence =
      typeof value["confidence"] === "number" && Number.isFinite(value["confidence"])
        ? Math.round(value["confidence"])
        : 0;
    const confidencePermille = Math.max(0, Math.min(inference ? 700 : 1000, rawConfidence));
    const reminder =
      dataClassification === "restricted"
        ? undefined
        : reminderSchedule(
            value["dueAt"],
            value["repeat"],
            input.sentAt,
            input.timeZone,
            Number.isInteger(value["remindBefore"]) && (value["remindBefore"] as number) >= 0
              ? (value["remindBefore"] as number)
              : 0,
          );
    const built: ExtractedMemoryCandidate = {
      kind,
      decision,
      existingMemoryId: decision === "create" ? null : existing,
      ...(supersedes ? { supersedes } : {}),
      text,
      dataClassification,
      confidencePermille,
      inference,
      sourceRefs: [input.sourceRef, ...(input.extraSourceRefs ?? [])],
      attributes: {
        category,
        importancePermille,
        entities,
        validFrom,
        validTo: null,
        supersededBy: null,
        evidenceVerified,
        ...(category === "rule" && value["explicit"] !== true ? { tentative: true } : {}),
        ...(subCategory ? { subCategory } : {}),
        ...(stance ? { stance } : {}),
      },
      ...(evidenceVerified && dataClassification !== "restricted"
        ? { quote: quote.trim().slice(0, MAXIMUM_QUOTE_CHARACTERS) }
        : {}),
      ...(reminder ? { reminder } : {}),
      ...(people.length ? { people } : {}),
      ...(personLinks.length ? { personLinks } : {}),
      ...(confirmsTentative
        ? {
            confirmsTentativeCategory:
              decision === "unchanged"
                ? (input.tentativeMemories?.get(existing)?.category ?? category)
                : category,
          }
        : {}),
    };
    if (evidenceRejected) {
      unverifiedEvidence += 1;
      rejectedCandidates.push(built);
      continue;
    }
    if (value["explicit"] === true && explicitOrdinal === null && !inference)
      explicitOrdinal = candidates.length;
    candidates.push(built);
  }
  return {
    candidates,
    explicitOrdinal,
    unverifiedEvidence,
    rejectedCandidates,
    invalidCandidates,
    returnedNone: items.length === 0,
    supportChecks,
  };
}

function protectedText(
  options: Pick<MemoryCandidateStoreOptions, "payloads" | "protector">,
  input: {
    readonly ref: string;
    readonly ownerId: RuntimeRequest["ownerId"];
    readonly agentId: RuntimeRequest["agentId"];
    readonly text: string;
    readonly dataClassification: DataClassification;
    readonly createdAt: string;
  },
) {
  return options.protector.protect({
    ownerId: input.ownerId,
    agentId: input.agentId,
    ref: input.ref,
    contentType: "text/plain",
    dataClassification: input.dataClassification,
    plaintext: new TextEncoder().encode(input.text),
    createdAt: input.createdAt,
  });
}

export function memoryCandidateRef(request: Pick<SensitiveMemoryApprovalRequest, "id">): string {
  return `memory-candidate:${request.id}`;
}

export function protectedMemoryCandidates(
  options: Pick<MemoryCandidateStoreOptions, "payloads" | "protector" | "clock">,
): SensitiveMemoryCandidatePort {
  return {
    store: async ({ request, candidate }) => {
      const ref = memoryCandidateRef(request);
      await putPayloadOnce(options.payloads, ref, () =>
        protectedText(options, {
          ref,
          ownerId: request.ownerId,
          agentId: request.agentId,
          text: JSON.stringify(candidate),
          dataClassification: request.dataClassification,
          createdAt: options.clock.now(),
        }),
      );
    },
    read: async (request) => {
      const payload = await options.payloads.get(memoryCandidateRef(request));
      if (!payload) return undefined;
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        await options.protector.unprotect({
          ownerId: request.ownerId,
          agentId: request.agentId,
          payload,
        }),
      );
      return JSON.parse(text) as ExtractedMemoryCandidate;
    },
  };
}

export function createProductionAutomaticMemory(
  options: Pick<
    MemoryCandidateStoreOptions,
    "product" | "approvals" | "payloads" | "protector" | "clock" | "reminders" | "book" | "ledger"
  > & {
    readonly extract: () => Promise<readonly ExtractedMemoryCandidate[]>;
    readonly readSourceText: (sourceRef: string) => Promise<string>;
    readonly onAudit: (record: MemoryExtractionAuditRecord) => void;
  },
): AutomaticMemoryService {
  return new AutomaticMemoryService({
    extraction: { extract: options.extract },
    product: options.product,
    content: {
      store: async (stored) => {
        const ref = `memory-content:${stored.contentKey}`;
        await putPayloadOnce(options.payloads, ref, () =>
          protectedText(options, {
            ref,
            ownerId: stored.ownerId,
            agentId: stored.agentId,
            text: stored.text,
            dataClassification: stored.dataClassification,
            createdAt: stored.createdAt,
          }),
        );
        return ref;
      },
    },
    approvals: options.approvals,
    candidates: protectedMemoryCandidates(options),
    audit: { record: async (record) => options.onAudit(record) },
    ...(options.ledger ? { ledger: options.ledger } : {}),
    readSourceText: options.readSourceText,
    now: () => options.clock.now(),
    memoryIdFor: (generation, ordinal) => createMemoryId(`memory:${generation}:${ordinal}`),
    approvalIdFor: (generation, ordinal) => `memory-approval:${generation}:${ordinal}`,
    ...(options.reminders || options.book
      ? {
          onCommitted: async ({ candidate, memoryId, ownerId, agentId }) => {
            const now = options.clock.now();
            if (candidate.reminder && options.reminders)
              await options.reminders.schedule({
                ...candidate.reminder,
                id: `reminder:${memoryId}`,
                ownerId,
                agentId,
                memoryId,
                status: "scheduled",
                dismissedAt: null,
                createdAt: now,
                updatedAt: now,
              });
            if (candidate.people?.length && options.book)
              await options.book.recordPeople({
                ownerId,
                agentId,
                memoryId,
                people: candidate.people,
                links: candidate.personLinks ?? [],
                now,
              });
          },
        }
      : {}),
  });
}

export interface MemoryCandidateStoreOptions {
  readonly product: IncrementalMemoryProductPort;
  readonly approvals: SensitiveMemoryApprovalStatePort;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly reminders?: Pick<MemoryReminderStorePort, "schedule">;
  readonly book?: Pick<MemoryBookStorePort, "recordPeople">;
  readonly ledger?: DecisionLedgerPort;
}

export interface MemoryCaptureCall {
  readonly invocationId: string;
  readonly retryToolCall: boolean;
  readonly maxOutputTokens?: number;
  readonly requestTimeoutMs?: number;
}

const UNKNOWN_CAPTURE_ERROR = "MEMORY_CAPTURE_FAILED";

export class MemoryModelNotChargedError extends Error {
  readonly code: string;

  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : "MEMORY_MODEL_NOT_CHARGED", { cause });
    this.name = "MemoryModelNotChargedError";
    this.code = captureErrorCode(cause);
  }
}

export function captureErrorCode(error: unknown): string {
  const code =
    error !== null && typeof error === "object" && "code" in error && typeof error.code === "string"
      ? error.code
      : error instanceof Error
        ? error.message
        : "";
  return /^[A-Z][A-Z0-9_]{0,127}$/.test(code) ? code : UNKNOWN_CAPTURE_ERROR;
}
