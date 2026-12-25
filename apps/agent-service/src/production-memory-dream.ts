import { createHash } from "node:crypto";
import type { OwnerTimeZoneReader } from "@himawari-agent/application";
import {
  type ClockPort,
  type DataClassification,
  type DurableMemoryService,
  highestClassification,
  isModelVisible,
  MEMORY_CHANGE_BATCH_MAX_ATTEMPTS,
  type MemoryBatchSourceMessage,
  type MemoryBookStorePort,
  type MemoryCategory,
  type MemoryChangeBatch,
  type MemoryChangeBatchAction,
  type MemoryChangeBatchPosition,
  type MemoryChangeBatchResumable,
  type MemoryChangeBatchStorePort,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ProductMemoryRecord,
  type ProductMemoryStatePort,
} from "@himawari-agent/application";
import { localDay, localDayStart } from "@himawari-agent/memory-engine";
import {
  MEMORY_DREAM,
  MEMORY_DREAM_NOW,
  ownerTimeZoneForModel,
  renderPrompt,
  TRUSTED_PROMPT_TEXTS,
} from "@himawari-agent/prompt-catalog";
import {
  type EgressPlaceholderKind,
  placeholderTable,
  restorePlaceholders,
} from "@himawari-agent/sensitive-capture";
import { toolResultCharacters } from "./production-conversation-tools.js";
import type { MemoryWorkBacklog, MemoryWorkRequest } from "./production-memory-background.js";
import {
  captureErrorCode,
  type MemoryCaptureCall,
  MemoryModelNotChargedError,
  quoteFromOwnerMessage,
} from "./production-memory-candidates.js";
import {
  MEMORY_WRITE_POLICY_VERSION,
  type MemoryWriteInput,
  type MemoryWritePerson,
  type ProductionMemoryWriter,
} from "./production-memory-write.js";

type MemoryId = ProductMemoryRecord["id"];

export const DREAM_KIND = "dream" as const;
const SOURCE_LISTING_LIMIT = 2000;
const AGENT_MESSAGE_CHARACTERS = 1500;
const MEMORY_NUMBER_BATCH = 10_000;
const PROMPT_OVERHEAD_CHARACTERS = 400;
const MESSAGE_SHARE_OF_BUDGET = 0.6;
const RELATED_PER_MESSAGE = 8;
const SEARCH_QUERY_CHARACTERS = 500;
const DREAM_CATEGORIES: ReadonlySet<string> = new Set([
  "identity",
  "preference",
  "relationship",
  "goal",
  "project",
  "health",
  "finance",
  "event",
  "other",
]);

export interface DreamSettings {
  readonly enabled: boolean;
  readonly windowShare: number;
  readonly extraDreamOwnerMessages: number;
  readonly maximumOutputTokens: number;
  readonly requestTimeoutMs: number;
}

export const DEFAULT_DREAM_SETTINGS: DreamSettings = Object.freeze({
  enabled: true,
  windowShare: 0.5,
  extraDreamOwnerMessages: 40,
  maximumOutputTokens: 8192,
  requestTimeoutMs: 300_000,
});

export interface DreamMemory {
  readonly number: number;
  readonly text: string;
  readonly category: string;
  readonly recordedOn: string;
  readonly check?: true;
}

export interface DreamMessage {
  readonly id: string;
  readonly role: "owner" | "agent";
  readonly sentAt: string;
  readonly text: string;
}

export function dreamPrompt(input: {
  readonly memories: readonly DreamMemory[];
  readonly messages: readonly DreamMessage[];
  readonly now: string;
  readonly timeZone: string;
}): string {
  return [
    MEMORY_DREAM.text,
    JSON.stringify({ memories: input.memories, messages: input.messages }),
    renderPrompt(MEMORY_DREAM_NOW, { now: input.now, timeZone: input.timeZone }),
  ].join("\n");
}

export type DreamChange =
  | {
      readonly action: "save";
      readonly text: string;
      readonly category: MemoryCategory;
      readonly quote: string;
      readonly people: readonly MemoryWritePerson[];
    }
  | {
      readonly action: "update";
      readonly number: number;
      readonly text: string;
      readonly quote: string | null;
      readonly basedOn: readonly number[] | null;
      readonly people: readonly MemoryWritePerson[];
    }
  | { readonly action: "forget"; readonly number: number; readonly duplicateOf: number }
  | { readonly action: "check"; readonly number: number; readonly supported: boolean };

export interface ParsedDream {
  readonly changes: readonly DreamChange[];
  readonly invalid: number;
}

function jsonObject(output: string): unknown {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(output.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function peopleOf(value: unknown): readonly MemoryWritePerson[] | undefined {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return undefined;
  const people: MemoryWritePerson[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) return undefined;
    const name = nonEmpty((item as Record<string, unknown>)["name"]);
    if (!name) return undefined;
    const relation = nonEmpty((item as Record<string, unknown>)["relation"]);
    people.push(relation ? { name, relation } : { name });
  }
  return people;
}

function wholeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

export function parseDream(input: {
  readonly output: string;
  readonly numbers: ReadonlySet<number>;
  readonly checks?: ReadonlySet<number>;
  readonly restore?: (text: string) => string;
}): ParsedDream {
  const restore = input.restore ?? ((text: string) => text);
  const parsed = jsonObject(input.output) as { changes?: unknown } | undefined;
  if (!parsed || !Array.isArray(parsed.changes)) throw new Error("MEMORY_DREAM_RESPONSE_INVALID");
  const writes: DreamChange[] = [];
  const forgets: { number: number; duplicateOf: number }[] = [];
  const checks = new Map<number, boolean>();
  const touched = new Set<number>();
  let invalid = 0;
  for (const raw of parsed.changes) {
    const change = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    const action = change["action"];
    if (action === "check") {
      const number = wholeNumber(change["number"]);
      const supported = change["supported"];
      if (
        number === undefined ||
        typeof supported !== "boolean" ||
        !(input.checks ?? new Set<number>()).has(number) ||
        checks.has(number)
      ) {
        invalid += 1;
        continue;
      }
      checks.set(number, supported);
      continue;
    }
    if (action === "forget") {
      const number = wholeNumber(change["number"]);
      const duplicateOf = wholeNumber(change["duplicateOf"]);
      if (
        number === undefined ||
        duplicateOf === undefined ||
        number === duplicateOf ||
        !input.numbers.has(number) ||
        !input.numbers.has(duplicateOf)
      ) {
        invalid += 1;
        continue;
      }
      forgets.push({ number, duplicateOf });
      continue;
    }
    const text = nonEmpty(change["text"]);
    const quote = nonEmpty(change["quote"]);
    const people = peopleOf(change["people"]);
    if (!text || people === undefined) {
      invalid += 1;
      continue;
    }
    if (action === "save") {
      const category = typeof change["category"] === "string" ? change["category"] : "other";
      if (!quote || !DREAM_CATEGORIES.has(category)) {
        invalid += 1;
        continue;
      }
      writes.push({
        action: "save",
        text: restore(text),
        category: category as MemoryCategory,
        quote: restore(quote),
        people,
      });
      continue;
    }
    if (action === "update") {
      const number = wholeNumber(change["number"]);
      const basedOnRaw = change["basedOn"];
      const basedOn =
        Array.isArray(basedOnRaw) && basedOnRaw.length > 0
          ? basedOnRaw.map(wholeNumber)
          : undefined;
      if (
        number === undefined ||
        !input.numbers.has(number) ||
        touched.has(number) ||
        basedOn?.some((value) => value === undefined || value === number) ||
        (!quote && basedOn === undefined)
      ) {
        invalid += 1;
        continue;
      }
      touched.add(number);
      writes.push({
        action: "update",
        number,
        text: restore(text),
        quote: quote ? restore(quote) : null,
        basedOn: (basedOn as number[] | undefined) ?? null,
        people,
      });
      continue;
    }
    invalid += 1;
  }
  const forgotten = new Set(forgets.map(({ number }) => number));
  const kept: DreamChange[] = [];
  for (const forget of forgets) {
    if (forgotten.has(forget.duplicateOf) || touched.has(forget.number)) {
      invalid += 1;
      continue;
    }
    touched.add(forget.number);
    kept.push({ action: "forget", ...forget });
  }
  const checked: DreamChange[] = [...checks]
    .filter(([number]) => !touched.has(number))
    .map(([number, supported]) => ({ action: "check", number, supported }));
  return { changes: [...checked, ...writes, ...kept], invalid };
}

export interface DreamResult {
  readonly batchId: string;
  readonly written: Readonly<Record<MemoryChangeBatchAction, number>>;
  readonly checked: { readonly confirmed: number; readonly doubted: number };
  readonly skipped: Readonly<Record<string, number>>;
}

export interface ProductionMemoryDreamOptions {
  readonly settings: () => DreamSettings;
  readonly contextWindow: number | undefined;
  readonly store: MemoryChangeBatchStorePort;
  readonly state: Pick<ProductMemoryStatePort, "listActive" | "numbers" | "byNumber" | "read">;
  readonly writer: Pick<ProductionMemoryWriter, "save" | "update" | "forget">;
  readonly memory: Pick<DurableMemoryService, "revise">;
  readonly search: (
    request: MemoryWorkRequest,
    query: string,
    limit: number,
  ) => Promise<readonly { readonly productMemoryId: MemoryId }[]>;
  readonly book: Pick<MemoryBookStorePort, "readSettings" | "directGeneration">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly timeZone: OwnerTimeZoneReader;
  readonly assertActive: () => Promise<void>;
  readonly claimant: () => string;
  readonly externalTag: () => Promise<(kind: EgressPlaceholderKind, value: string) => string>;
  readonly generate: (
    request: MemoryWorkRequest,
    prompt: string,
    call: MemoryCaptureCall,
  ) => Promise<string>;
  readonly onResult?: (result: DreamResult) => void;
  readonly onFailure: (error: unknown) => void;
}

interface SourceText {
  readonly message: MemoryBatchSourceMessage;
  readonly text: string;
}

interface DreamPlan {
  readonly request: MemoryWorkRequest;
  readonly from: MemoryChangeBatchPosition;
  readonly through: MemoryChangeBatchPosition;
  readonly owners: readonly SourceText[];
  readonly numbers: ReadonlySet<number>;
  readonly checks: ReadonlySet<number>;
  readonly prompt: string;
}

function notAfter(message: MemoryBatchSourceMessage, through: MemoryChangeBatchPosition): boolean {
  return (
    message.committedAt < through.at ||
    (message.committedAt === through.at && message.id <= through.messageId)
  );
}

function earlier(left: MemoryChangeBatchPosition, right: MemoryChangeBatchPosition): boolean {
  return left.at < right.at || (left.at === right.at && left.messageId < right.messageId);
}

function positionOf(message: MemoryBatchSourceMessage): MemoryChangeBatchPosition {
  return { at: message.committedAt, messageId: message.id };
}

const BEGINNING: MemoryChangeBatchPosition = { at: "1970-01-01T00:00:00.000Z", messageId: "" };

function digest(...parts: readonly string[]): string {
  return createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 32);
}

export class ProductionMemoryDream {
  readonly #options: ProductionMemoryDreamOptions;
  #stopping = false;

  constructor(options: ProductionMemoryDreamOptions) {
    this.#options = options;
  }

  stop(): void {
    this.#stopping = true;
  }

  #timeZone(): string {
    return this.#options.timeZone.current();
  }

  async #readText(request: MemoryWorkRequest, ref: string): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref);
    if (!payload || payload.contentType !== "text/plain") return undefined;
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await this.#options.protector.unprotect({
        ownerId: request.ownerId,
        agentId: request.agentId,
        payload,
      }),
    );
  }

  #initialPosition(): MemoryChangeBatchPosition {
    const now = this.#options.clock.now();
    const today = localDay(now, this.#options.timeZone);
    const yesterday = localDay(
      new Date(Date.parse(localDayStart(today, this.#timeZone()) ?? now) - 1).toISOString(),
      this.#options.timeZone,
    );
    return { at: localDayStart(yesterday, this.#timeZone()) ?? now, messageId: "" };
  }

  async backlog(scope: {
    readonly ownerId: MemoryWorkRequest["ownerId"];
    readonly agentId: MemoryWorkRequest["agentId"];
  }): Promise<MemoryWorkBacklog> {
    const settings = this.#options.settings();
    const due = await this.#due(scope, settings);
    return Object.freeze({
      kind: "dream",
      state: due.state,
      dueSince: due.state === "due" ? due.since : null,
      ownerMessagesSince: due.state === "off" ? 0 : due.ownerCount,
      ownerMessagesNeeded: settings.extraDreamOwnerMessages,
    });
  }

  async #due(
    scope: {
      readonly ownerId: MemoryWorkRequest["ownerId"];
      readonly agentId: MemoryWorkRequest["agentId"];
    },
    settings: DreamSettings,
  ): Promise<
    | { readonly state: "off" }
    | { readonly state: "waiting"; readonly ownerCount: number }
    | {
        readonly state: "due";
        readonly since: string;
        readonly ownerCount: number;
        readonly resumable: MemoryChangeBatchResumable | null;
        readonly from: MemoryChangeBatchPosition;
        readonly visible: readonly MemoryBatchSourceMessage[];
      }
  > {
    if (!settings.enabled) return { state: "off" };
    const { ownerId, agentId } = scope;
    const kindScope = { ownerId, agentId, kind: DREAM_KIND };
    if ((await this.#options.book.readSettings({ ownerId, agentId })).capturePaused)
      return { state: "off" };
    const resumable = await this.#options.store.resumable(kindScope);
    if (resumable)
      return {
        state: "due",
        since: resumable.batch.finishedAt ?? resumable.batch.startedAt,
        ownerCount: 0,
        resumable,
        from: resumable.from ?? this.#initialPosition(),
        visible: [],
      };
    const from = (await this.#options.store.position(kindScope)) ?? this.#initialPosition();
    const listed = await this.#options.store.sourceMessagesAfter({
      ownerId,
      agentId,
      after: from,
      limit: SOURCE_LISTING_LIMIT,
    });
    const visible = listed.filter(({ dataClassification }) => isModelVisible(dataClassification));
    const owners = visible.filter(({ role }) => role === "owner");
    const ownerCount = owners.length;
    if (ownerCount === 0) return { state: "waiting", ownerCount };
    const today = localDay(this.#options.clock.now(), this.#options.timeZone);
    const earlierDay = owners.some(
      ({ committedAt }) => localDay(committedAt, this.#options.timeZone) < today,
    );
    if (ownerCount < settings.extraDreamOwnerMessages && !earlierDay)
      return { state: "waiting", ownerCount };
    const reachedAt = owners[settings.extraDreamOwnerMessages - 1]?.committedAt;
    const dayStart = earlierDay ? localDayStart(today, this.#timeZone()) : undefined;
    const since = [reachedAt, dayStart]
      .filter((at): at is string => at !== undefined)
      .sort()[0] as string;
    return { state: "due", since, ownerCount, resumable: null, from, visible };
  }

  async runDue(request: MemoryWorkRequest): Promise<DreamResult | undefined> {
    const settings = this.#options.settings();
    if (!settings.enabled || this.#stopping) return undefined;
    const { ownerId, agentId } = request;
    const due = await this.#due(request, settings);
    if (due.state !== "due") return undefined;
    if (due.resumable) return this.#resume(request, due.resumable, settings);
    const { from, visible } = due;
    const now = this.#options.clock.now();
    await this.#options.assertActive();
    const firstPlan = await this.#plan(request, from, visible, settings);
    if (!firstPlan) return undefined;
    const batch = await this.#options.store.begin({
      ownerId,
      agentId,
      kind: DREAM_KIND,
      id: this.#batchId(request, from),
      startedAt: now,
      claimedBy: this.#options.claimant(),
      ...(request.threadId ? { sourceThreadId: request.threadId } : {}),
      sourceRunId: request.runId,
    });
    if (batch.status === "completed" || batch.status === "gave_up") return undefined;
    return this.#attempt(request, batch, from, visible, firstPlan, settings);
  }

  #batchId(request: MemoryWorkRequest, from: MemoryChangeBatchPosition): string {
    return `dream:${digest(request.ownerId, request.agentId, from.at, from.messageId)}`;
  }

  async #resume(
    request: MemoryWorkRequest,
    resumable: MemoryChangeBatchResumable,
    settings: DreamSettings,
  ): Promise<DreamResult | undefined> {
    const { ownerId, agentId } = request;
    const through = resumable.batch.sourceThrough as MemoryChangeBatchPosition;
    const listed = await this.#options.store.sourceMessagesAfter({
      ownerId,
      agentId,
      after: resumable.from,
      limit: SOURCE_LISTING_LIMIT,
    });
    const visible = listed.filter(
      (message) => isModelVisible(message.dataClassification) && notAfter(message, through),
    );
    await this.#options.assertActive();
    const batch = await this.#options.store.begin({
      ownerId,
      agentId,
      kind: DREAM_KIND,
      id: resumable.batch.id,
      startedAt: this.#options.clock.now(),
      claimedBy: this.#options.claimant(),
      ...(request.threadId ? { sourceThreadId: request.threadId } : {}),
      sourceRunId: request.runId,
    });
    if (batch.status === "completed" || batch.status === "gave_up") return undefined;
    return this.#attempt(request, batch, resumable.from ?? BEGINNING, visible, undefined, settings);
  }

  async #attempt(
    request: MemoryWorkRequest,
    batch: MemoryChangeBatch,
    from: MemoryChangeBatchPosition,
    visible: readonly MemoryBatchSourceMessage[],
    firstPlan: DreamPlan | undefined,
    settings: DreamSettings,
  ): Promise<DreamResult | undefined> {
    const planned = batch.sourceThrough;
    const messages =
      planned === null ? visible : visible.filter((message) => notAfter(message, planned));
    const plan =
      planned === null && firstPlan
        ? firstPlan
        : await this.#plan(request, from, messages, settings);
    if (!plan) {
      await this.#finish(batch, "gave_up", planned, "MEMORY_DREAM_SOURCE_GONE", false);
      return undefined;
    }
    const outer = planned ?? plan.through;
    if (batch.chargedAttempts >= MEMORY_CHANGE_BATCH_MAX_ATTEMPTS) {
      await this.#exhausted(request, batch, plan, messages, outer, batch.errorCode);
      return undefined;
    }
    try {
      const result = await this.#dream(plan, batch, settings);
      await this.#close(request, batch, "completed", plan.through, outer, null);
      this.#options.onResult?.(result);
      return result;
    } catch (error) {
      const code = captureErrorCode(error);
      const charged = !(error instanceof MemoryModelNotChargedError) && !this.#stopping;
      const settled =
        charged && batch.chargedAttempts + 1 >= MEMORY_CHANGE_BATCH_MAX_ATTEMPTS
          ? this.#exhausted(request, batch, plan, messages, outer, code)
          : this.#finish(batch, "failed", outer, code, charged);
      await settled.catch(this.#options.onFailure);
      throw error;
    }
  }

  async #exhausted(
    request: MemoryWorkRequest,
    batch: MemoryChangeBatch,
    plan: DreamPlan,
    messages: readonly MemoryBatchSourceMessage[],
    outer: MemoryChangeBatchPosition,
    errorCode: string | null,
  ): Promise<void> {
    const second = plan.owners[Math.ceil(plan.owners.length / 2)]?.message;
    const half =
      plan.owners.length > 1 && second
        ? messages.filter((message) => earlier(positionOf(message), positionOf(second))).at(-1)
        : undefined;
    if (half) {
      const through = positionOf(half);
      await this.#options.store.split({
        id: batch.id,
        status: "failed",
        sourceThrough: through,
        nextId: this.#batchId(request, through),
        nextThrough: outer,
        errorCode,
        finishedAt: this.#options.clock.now(),
      });
      return;
    }
    await this.#close(request, batch, "gave_up", plan.through, outer, errorCode);
  }

  async #close(
    request: MemoryWorkRequest,
    batch: MemoryChangeBatch,
    status: "completed" | "gave_up",
    through: MemoryChangeBatchPosition,
    outer: MemoryChangeBatchPosition,
    errorCode: string | null,
  ): Promise<void> {
    if (!earlier(through, outer)) {
      await this.#finish(batch, status, through, errorCode, status === "gave_up");
      return;
    }
    await this.#options.store.split({
      id: batch.id,
      status,
      sourceThrough: through,
      nextId: this.#batchId(request, through),
      nextThrough: outer,
      errorCode,
      finishedAt: this.#options.clock.now(),
    });
  }

  async #finish(
    batch: MemoryChangeBatch,
    status: "completed" | "failed" | "gave_up",
    through: MemoryChangeBatchPosition | null,
    errorCode: string | null,
    charged: boolean,
  ): Promise<void> {
    await this.#options.store.finish({
      id: batch.id,
      status,
      sourceThrough: through,
      errorCode,
      finishedAt: this.#options.clock.now(),
      charged,
    });
  }

  async #describe(
    request: MemoryWorkRequest,
    memories: readonly ProductMemoryRecord[],
    checked: ReadonlySet<MemoryId>,
  ): Promise<{
    readonly list: readonly DreamMemory[];
    readonly records: readonly ProductMemoryRecord[];
  }> {
    const { ownerId, agentId } = request;
    const numbers = new Map<MemoryId, number>();
    for (let start = 0; start < memories.length; start += MEMORY_NUMBER_BATCH) {
      for (const { memoryId, number } of await this.#options.state.numbers({
        ownerId,
        agentId,
        memoryIds: memories.slice(start, start + MEMORY_NUMBER_BATCH).map(({ id }) => id),
      }))
        numbers.set(memoryId, number);
    }
    const list: DreamMemory[] = [];
    const records: ProductMemoryRecord[] = [];
    for (const memory of memories) {
      const number = numbers.get(memory.id);
      if (number === undefined) continue;
      const text = (await this.#readText(request, memory.contentRef).catch(() => undefined))
        ?.replace(/\s+/gu, " ")
        .trim();
      if (!text) continue;
      records.push(memory);
      list.push({
        number,
        text,
        category: memory.attributes?.category ?? "other",
        recordedOn: localDay(
          memory.attributes?.validFrom ?? memory.recordedAt ?? memory.updatedAt,
          this.#options.timeZone,
        ),
        ...(checked.has(memory.id) ? { check: true as const } : {}),
      });
    }
    return { list, records };
  }

  async #related(
    request: MemoryWorkRequest,
    owners: readonly SourceText[],
    eligible: ReadonlyMap<MemoryId, ProductMemoryRecord>,
  ): Promise<readonly ProductMemoryRecord[]> {
    const found = new Map<MemoryId, ProductMemoryRecord>();
    for (const { text } of owners) {
      for (const { productMemoryId } of await this.#options.search(
        request,
        text.slice(0, SEARCH_QUERY_CHARACTERS),
        RELATED_PER_MESSAGE,
      )) {
        const memory = eligible.get(productMemoryId);
        if (memory) found.set(memory.id, memory);
      }
    }
    return [...found.values()];
  }

  async #plan(
    request: MemoryWorkRequest,
    from: MemoryChangeBatchPosition,
    listed: readonly MemoryBatchSourceMessage[],
    settings: DreamSettings,
  ): Promise<DreamPlan | undefined> {
    const { ownerId, agentId } = request;
    const active = (await this.#options.state.listActive(ownerId, agentId)).filter(
      (memory) =>
        memory.attributes?.category !== "rule" &&
        (memory.attributes?.supersededBy ?? null) === null &&
        isModelVisible(memory.dataClassification),
    );
    const eligible = new Map(active.map((memory) => [memory.id, memory]));
    const recent = active.filter(
      (memory) =>
        memory.policyVersion === MEMORY_WRITE_POLICY_VERSION && memory.updatedAt > from.at,
    );
    const budget = toolResultCharacters(this.#options.contextWindow, settings.windowShare);
    let remaining = budget - MEMORY_DREAM.text.length - PROMPT_OVERHEAD_CHARACTERS;
    let messageRoom = Math.floor(remaining * MESSAGE_SHARE_OF_BUDGET);
    const included: SourceText[] = [];
    for (const message of listed) {
      const full = (
        await this.#readText(request, message.contentRef).catch(() => undefined)
      )?.trim();
      if (!full) continue;
      const text = message.role === "agent" ? full.slice(0, AGENT_MESSAGE_CHARACTERS) : full;
      const cost = text.length + message.id.length + 80;
      if (cost > messageRoom && included.length > 0) break;
      messageRoom -= cost;
      remaining -= cost;
      included.push({ message, text });
    }
    const last = included.at(-1);
    const owners = included.filter(({ message }) => message.role === "owner");
    if (!last || owners.length === 0) return undefined;
    const checked = new Set(recent.map(({ id }) => id));
    const candidates = [
      ...recent,
      ...(await this.#related(request, owners, eligible)).filter(({ id }) => !checked.has(id)),
    ];
    const described = await this.#describe(request, candidates, checked);
    const list: DreamMemory[] = [];
    const records: ProductMemoryRecord[] = [];
    for (const [index, memory] of described.list.entries()) {
      const cost = JSON.stringify(memory).length + 1;
      if (cost > remaining) break;
      remaining -= cost;
      list.push(memory);
      records.push(described.records[index] as ProductMemoryRecord);
    }
    list.sort((left, right) => left.number - right.number);
    const dataClassification = highestClassification("private", [
      ...included.map(({ message }) => message.dataClassification),
      ...records.map(({ dataClassification: value }) => value),
    ] as DataClassification[]);
    return {
      request: { ...request, dataClassification },
      from,
      through: { at: last.message.committedAt, messageId: last.message.id },
      owners,
      numbers: new Set(list.map(({ number }) => number)),
      checks: new Set(list.filter(({ check }) => check).map(({ number }) => number)),
      prompt: dreamPrompt({
        memories: list,
        messages: included.map(({ message, text }) => ({
          id: message.id,
          role: message.role,
          sentAt: message.committedAt,
          text,
        })),
        now: this.#options.clock.now(),
        timeZone: ownerTimeZoneForModel(this.#options.timeZone),
      }),
    };
  }

  async #output(
    plan: DreamPlan,
    batch: MemoryChangeBatch,
    settings: DreamSettings,
  ): Promise<{ readonly text: string; readonly fresh: boolean }> {
    const { request } = plan;
    if (batch.outputRef) {
      const stored = await this.#readText(request, batch.outputRef);
      if (stored !== undefined) return { text: stored, fresh: false };
    }
    if (this.#stopping) throw new Error("MEMORY_DREAM_STOPPING");
    await this.#options.assertActive();
    const text = await this.#options.generate(request, plan.prompt, {
      batchId: batch.id,
      invocationId: `${batch.id}:${batch.attempts}`,
      retryToolCall: false,
      maxOutputTokens: settings.maximumOutputTokens,
      requestTimeoutMs: settings.requestTimeoutMs,
      job: "memory-dream",
      check: async (answer) => {
        const { changes, invalid } = await this.#parse(plan, answer);
        const misquoted = changes.some(
          (change) =>
            (change.action === "save" || change.action === "update") &&
            change.quote !== null &&
            !plan.owners.some((owner) => quoteFromOwnerMessage(change.quote ?? "", owner.text)),
        );
        if (invalid > 0 || misquoted) throw new Error("MEMORY_DREAM_ANSWER_UNFIT");
      },
    });
    return { text, fresh: true };
  }

  async #parse(plan: DreamPlan, output: string): Promise<ParsedDream> {
    const table = placeholderTable(plan.prompt, await this.#options.externalTag(), {
      trusted: TRUSTED_PROMPT_TEXTS,
    });
    return parseDream({
      output,
      numbers: plan.numbers,
      checks: plan.checks,
      restore: (text) => restorePlaceholders(text, table),
    });
  }

  async #keep(plan: DreamPlan, batch: MemoryChangeBatch, output: string): Promise<void> {
    const { request } = plan;
    const ref = `memory-dream-output:${batch.id}:${batch.attempts}`;
    await this.#options.payloads.put(
      await this.#options.protector.protect({
        ownerId: request.ownerId,
        agentId: request.agentId,
        ref,
        contentType: "text/plain",
        dataClassification: request.dataClassification,
        plaintext: new TextEncoder().encode(output),
        createdAt: this.#options.clock.now(),
      }),
    );
    await this.#options.store.attachOutput({ id: batch.id, outputRef: ref });
  }

  async #dream(
    plan: DreamPlan,
    batch: MemoryChangeBatch,
    settings: DreamSettings,
  ): Promise<DreamResult> {
    const output = await this.#output(plan, batch, settings);
    const parsed = await this.#parse(plan, output.text);
    if (output.fresh) await this.#keep(plan, batch, output.text);
    const written: Record<MemoryChangeBatchAction, number> = { created: 0, updated: 0, trashed: 0 };
    const skipped: Record<string, number> = parsed.invalid > 0 ? { INVALID: parsed.invalid } : {};
    const checked = { confirmed: 0, doubted: 0 };
    for (const [ordinal, change] of parsed.changes.entries()) {
      if (this.#stopping) throw new Error("MEMORY_DREAM_STOPPING");
      try {
        if (change.action === "check") {
          const outcome = await this.#check(plan.request, change.number, change.supported);
          if (outcome) checked[outcome] += 1;
          continue;
        }
        const action = await this.#apply(plan, batch, ordinal, change);
        if (action) written[action] += 1;
      } catch (error) {
        const code = captureErrorCode(error);
        skipped[code] = (skipped[code] ?? 0) + 1;
      }
    }
    return { batchId: batch.id, written, checked, skipped };
  }

  async #check(
    request: MemoryWorkRequest,
    number: number,
    supported: boolean,
  ): Promise<"confirmed" | "doubted" | undefined> {
    const memory = await this.#byNumber(request, number);
    if (!memory || memory.status !== "active") throw new Error("MEMORY_WRITE_NOT_FOUND");
    const tentative = memory.attributes?.tentative === true;
    if (supported === !tentative && memory.attributes?.evidenceVerified === supported)
      return undefined;
    await this.#options.memory.revise({
      memoryId: memory.id,
      expectedRevision: memory.revision,
      attributes: { tentative: !supported, evidenceVerified: supported },
      generationId: await this.#options.book.directGeneration({
        ownerId: request.ownerId,
        agentId: request.agentId,
      }),
    });
    return supported ? "confirmed" : "doubted";
  }

  async #byNumber(request: MemoryWorkRequest, number: number) {
    const memoryId = await this.#options.state.byNumber({
      ownerId: request.ownerId,
      agentId: request.agentId,
      number,
    });
    return memoryId ? await this.#options.state.read(memoryId) : undefined;
  }

  async #apply(
    plan: DreamPlan,
    batch: MemoryChangeBatch,
    ordinal: number,
    change: DreamChange,
  ): Promise<MemoryChangeBatchAction | undefined> {
    const { request } = plan;
    const common: Omit<MemoryWriteInput, "text"> = {
      key: `${batch.id}:${ordinal}`,
      runId: batch.id,
      threadId: null,
      ownerTexts: plan.owners.map(({ text }) => text),
      batchId: batch.id,
    };
    const threadOf = (quote: string | null) =>
      quote === null
        ? null
        : (plan.owners.find(({ text }) => quoteFromOwnerMessage(quote, text))?.message.threadId ??
          null);
    const record = async (
      memoryId: MemoryId,
      action: MemoryChangeBatchAction,
      before: ProductMemoryRecord | undefined,
    ) => {
      const after = await this.#options.state.read(memoryId);
      if (!after) throw new Error("MEMORY_DREAM_RECORD_MISSING");
      await this.#options.store.recordItem({
        batchId: batch.id,
        ordinal,
        memoryId,
        action,
        beforeRevision: before?.revision ?? null,
        beforeContentRef: before?.contentRef ?? null,
        beforeStance: before?.attributes?.stance ?? null,
        afterRevision: after.revision,
      });
      return action;
    };
    if (change.action === "save") {
      const saved = await this.#options.writer.save({
        ...common,
        threadId: threadOf(change.quote),
        text: change.text,
        category: change.category,
        quote: change.quote,
        ...(change.people.length > 0 ? { people: change.people } : {}),
      });
      return saved.replayed ? undefined : record(saved.memoryId, "created", undefined);
    }
    const before = await this.#byNumber(request, change.number);
    if (!before || before.status !== "active") throw new Error("MEMORY_WRITE_NOT_FOUND");
    if (change.action === "update") {
      const updated = await this.#options.writer.update({
        ...common,
        threadId: threadOf(change.quote),
        number: change.number,
        text: change.text,
        ...(change.quote === null ? {} : { quote: change.quote }),
        ...(change.basedOn === null ? {} : { basedOn: change.basedOn }),
        ...(change.people.length > 0 ? { people: change.people } : {}),
      });
      return updated.replayed ? undefined : record(updated.memoryId, "updated", before);
    }
    if (change.action === "check") return undefined;
    const kept = await this.#byNumber(request, change.duplicateOf);
    if (!kept || kept.status !== "active") throw new Error("MEMORY_DREAM_DUPLICATE_MISSING");
    const forgotten = await this.#options.writer.forget({ runId: batch.id, number: change.number });
    return forgotten.replayed ? undefined : record(forgotten.memoryId, "trashed", before);
  }
}

export interface MemoryBatchUndoOptions {
  readonly store: Pick<
    MemoryChangeBatchStorePort,
    "read" | "listItems" | "markItemUndone" | "markUndone" | "listRules" | "undoRule"
  >;
  readonly state: Pick<ProductMemoryStatePort, "read">;
  readonly memory: Pick<DurableMemoryService, "restoreVersion" | "trash" | "recover">;
  readonly book: Pick<MemoryBookStorePort, "directGeneration">;
  readonly clock: ClockPort;
}

export interface MemoryBatchUndoResult {
  readonly undone: number;
  readonly skipped: readonly MemoryId[];
  readonly rulesUndone: number;
  readonly skippedRules: readonly string[];
}

export async function undoMemoryChangeBatch(
  options: MemoryBatchUndoOptions,
  scope: {
    readonly ownerId: MemoryWorkRequest["ownerId"];
    readonly agentId: MemoryWorkRequest["agentId"];
  },
  batchId: string,
): Promise<MemoryBatchUndoResult> {
  const batch = await options.store.read(batchId);
  if (!batch || batch.ownerId !== scope.ownerId || batch.agentId !== scope.agentId)
    throw new Error("MEMORY_BATCH_NOT_FOUND");
  if (batch.status !== "completed" && batch.status !== "gave_up")
    throw new Error("MEMORY_BATCH_NOT_FINISHED");
  const items = (await options.store.listItems(batchId)).toSorted(
    (left, right) => right.ordinal - left.ordinal,
  );
  const generation = await options.book.directGeneration(scope);
  let undone = 0;
  const skipped: MemoryId[] = [];
  for (const item of items) {
    if (item.undoneRevision !== null) continue;
    const current = await options.state.read(item.memoryId);
    if (!current || current.revision !== item.afterRevision) {
      skipped.push(item.memoryId);
      continue;
    }
    let restored: ProductMemoryRecord | undefined;
    if (item.action === "created" && current.status === "active")
      restored = await options.memory.trash(item.memoryId, generation);
    else if (item.action === "trashed" && current.status === "trashed")
      restored = await options.memory.recover(item.memoryId, generation);
    else if (
      item.action === "updated" &&
      current.status === "active" &&
      item.beforeContentRef !== null
    )
      restored = await options.memory.restoreVersion({
        memoryId: item.memoryId,
        expectedRevision: item.afterRevision,
        contentRef: item.beforeContentRef,
        stance: item.beforeStance,
        generationId: generation,
      });
    if (!restored) {
      skipped.push(item.memoryId);
      continue;
    }
    await options.store.markItemUndone({
      batchId,
      ordinal: item.ordinal,
      undoneRevision: restored.revision,
    });
    undone += 1;
  }
  let rulesUndone = 0;
  const skippedRules: string[] = [];
  for (const rule of await options.store.listRules(batchId)) {
    if (rule.action === "unsure" || rule.undoneRevision !== null) continue;
    if (await options.store.undoRule({ batchId, ruleId: rule.ruleId, now: options.clock.now() }))
      rulesUndone += 1;
    else skippedRules.push(rule.ruleId);
  }
  await options.store.markUndone({ id: batchId, undoneAt: options.clock.now() });
  return { undone, skipped, rulesUndone, skippedRules };
}
