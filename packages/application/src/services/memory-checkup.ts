import type { AgentId, MemoryGenerationId, MemoryId, OwnerId } from "@himawari-agent/domain";
import {
  isReferenceOrigin,
  MEMORY_SOURCE_REF_MAX_LENGTH,
  type MemoryOriginName,
  memorySourceState,
} from "@himawari-agent/gateway-contracts";
import {
  ApplicationPortError,
  type MemoryCheckupAction,
  type MemoryCheckupBefore,
  type MemoryCheckupItem,
  type MemoryCheckupReason,
  type MemoryCheckupStorePort,
  PORT_ERROR_CODES,
  type ProductMemoryRecord,
  type ProductMemoryStatePort,
} from "../ports/index.js";
import type { OwnerTimeZoneReader } from "../ports/owner-time-zones.js";
import type { DurableMemoryService } from "./durable-memory-service.js";
import { isModelVisible } from "./model-visibility.js";
import { startOfZonedDay } from "./proactive-rules.js";

const DAY_MS = 86_400_000;
export const MEMORY_CHECKUP_CONFIRM_QUIET_DAYS = 84;
export const MEMORY_CHECKUP_REASON_ORDER: readonly MemoryCheckupReason[] = [
  "conflict",
  "unused",
  "low_confidence",
  "source_unavailable",
];

export interface MemoryCheckupPair {
  readonly memoryId: MemoryId;
  readonly relatedMemoryId: MemoryId;
}

export interface MemoryCheckupCandidate {
  readonly memoryId: MemoryId;
  readonly relatedMemoryId: MemoryId | null;
  readonly reason: MemoryCheckupReason;
}

const WEEKDAY_OFFSET: Readonly<Record<string, number>> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

export function checkupWeekStart(now: string, timeZone: string): string {
  const today = startOfZonedDay(now, timeZone);
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
  }).format(new Date(Date.parse(today) + DAY_MS / 2));
  const offset = WEEKDAY_OFFSET[weekday] ?? 0;
  return startOfZonedDay(
    new Date(Date.parse(today) - offset * DAY_MS + DAY_MS / 2).toISOString(),
    timeZone,
  );
}

function lastUse(record: ProductMemoryRecord): number {
  return Date.parse(record.lastUsedAt ?? record.recordedAt ?? record.updatedAt);
}

function referenceOrigin(record: ProductMemoryRecord | undefined): MemoryOriginName | null {
  const origin = record?.attributes?.origin;
  return origin !== undefined && isReferenceOrigin(origin) ? origin : null;
}

function live(record: ProductMemoryRecord | undefined): record is ProductMemoryRecord {
  return record?.status === "active" && (record.attributes?.supersededBy ?? null) === null;
}

export function pickMemoryCheckup(input: {
  readonly records: readonly ProductMemoryRecord[];
  readonly sourceMessageIds: ReadonlyMap<string, string | null>;
  readonly pairs: readonly MemoryCheckupPair[];
  readonly quiet: ReadonlySet<string>;
  readonly now: string;
  readonly unusedDays: number;
  readonly lowConfidenceThreshold: (category: string | null) => number;
  readonly limit: number;
}): readonly MemoryCheckupCandidate[] {
  const records = input.records.filter(live);
  const byId = new Map(records.map((record) => [record.id as string, record]));
  const unusedBefore = Date.parse(input.now) - input.unusedDays * DAY_MS;
  const byKey = (left: ProductMemoryRecord, right: ProductMemoryRecord) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  const pairs = input.pairs.filter(
    ({ memoryId, relatedMemoryId }) =>
      referenceOrigin(byId.get(memoryId)) !== null && byId.has(relatedMemoryId),
  );
  const paired = new Set<string>(
    pairs.flatMap(({ memoryId, relatedMemoryId }) => [memoryId, relatedMemoryId]),
  );
  const queues: Record<MemoryCheckupReason, MemoryCheckupCandidate[]> = {
    conflict: pairs.map(({ memoryId, relatedMemoryId }) => ({
      memoryId,
      relatedMemoryId,
      reason: "conflict",
    })),
    unused: records
      .filter((record) => lastUse(record) < unusedBefore)
      .toSorted((left, right) => lastUse(left) - lastUse(right) || byKey(left, right))
      .map(({ id }) => ({
        memoryId: id,
        relatedMemoryId: null,
        reason: "unused",
      })),
    low_confidence: records
      .filter(
        (record) =>
          record.confidencePermille <
          input.lowConfidenceThreshold(record.attributes?.category ?? null),
      )
      .toSorted(
        (left, right) => left.confidencePermille - right.confidencePermille || byKey(left, right),
      )
      .map(({ id }) => ({
        memoryId: id,
        relatedMemoryId: null,
        reason: "low_confidence",
      })),
    source_unavailable: records
      .filter(
        (record) =>
          memorySourceState({
            memoryId: record.id,
            importBatchId: record.attributes?.importBatchId ?? null,
            sourceThreadId: record.sourceThreadId,
            sourceMessageId: input.sourceMessageIds.get(record.id) ?? null,
            sourceRefs: record.sourceRefs.filter(
              (ref) => ref.length <= MEMORY_SOURCE_REF_MAX_LENGTH,
            ),
            history: [],
          }) === "unavailable",
      )
      .toSorted((left, right) => lastUse(left) - lastUse(right) || byKey(left, right))
      .map(({ id }) => ({
        memoryId: id,
        relatedMemoryId: null,
        reason: "source_unavailable",
      })),
  };
  const taken: MemoryCheckupCandidate[] = [];
  const seen = new Set<string>();
  const ordered = MEMORY_CHECKUP_REASON_ORDER.map((reason) =>
    reason === "conflict"
      ? queues[reason]
      : queues[reason].filter(
          ({ memoryId }) => !input.quiet.has(memoryId) && !paired.has(memoryId),
        ),
  );
  const cursors = ordered.map(() => 0);
  while (taken.length < input.limit) {
    let added = false;
    for (const [index, queue] of ordered.entries()) {
      if (taken.length >= input.limit) break;
      while ((cursors[index] ?? 0) < queue.length) {
        const next = queue[cursors[index] ?? 0];
        cursors[index] = (cursors[index] ?? 0) + 1;
        if (!next) continue;
        const ids = [next.memoryId, ...(next.relatedMemoryId ? [next.relatedMemoryId] : [])];
        if (ids.some((id) => seen.has(id))) continue;
        for (const id of ids) seen.add(id);
        taken.push(next);
        added = true;
        break;
      }
    }
    if (!added) break;
  }
  return taken;
}

export function memoryCheckupCapacity(budgetSeconds: number, secondsPerItem: number): number {
  return Math.max(1, Math.floor(budgetSeconds / secondsPerItem));
}

const TEXT_LIMIT = 200;

function clip(text: string): string {
  const cleaned = text
    .replace(/\p{Cc}+/gu, " ")
    .replace(/[\u202A-\u202E\u2066-\u2069]/gu, "")
    .trim();
  let clipped = "";
  for (const character of cleaned) {
    if (clipped.length + character.length > TEXT_LIMIT) break;
    clipped += character;
  }
  return clipped;
}

export interface MemoryCheckupEntry {
  readonly key: string;
  readonly reason: MemoryCheckupReason;
  readonly action: MemoryCheckupAction | null;
  readonly pickedAt: string;
  readonly memoryId: MemoryId;
  readonly text: string;
  readonly textHidden: boolean;
  readonly relatedMemoryId: MemoryId | null;
  readonly relatedText: string;
  readonly keptMemoryId: MemoryId | null;
}

export interface MemoryCheckupServiceOptions {
  readonly scope: { readonly ownerId: OwnerId; readonly agentId: AgentId };
  readonly store: MemoryCheckupStorePort;
  readonly state: Pick<ProductMemoryStatePort, "read" | "listActive">;
  readonly memory: Pick<DurableMemoryService, "confirm" | "trash" | "recover" | "revise">;
  readonly readText: (record: ProductMemoryRecord) => Promise<string | undefined>;
  readonly generationFor: (memoryId: MemoryId) => Promise<MemoryGenerationId>;
  readonly sourceMessageIds: (
    records: readonly ProductMemoryRecord[],
  ) => Promise<ReadonlyMap<string, string | null>>;
  readonly pairs: () => Promise<readonly MemoryCheckupPair[]>;
  readonly unusedDays: number;
  readonly lowConfidenceThreshold: (category: string | null) => number;
  readonly capacity: () => number;
  readonly timeZone: OwnerTimeZoneReader;
  readonly now: () => string;
  readonly id: () => string;
}

function refuse(code: string, reason: string): never {
  throw new ApplicationPortError(
    code === "conflict" ? PORT_ERROR_CODES.CONFLICT : PORT_ERROR_CODES.INVALID_OPERATION,
    reason,
  );
}

export class MemoryCheckupService {
  readonly #options: MemoryCheckupServiceOptions;
  #emptyWeek: string | null = null;

  constructor(options: MemoryCheckupServiceOptions) {
    this.#options = options;
  }

  async week(): Promise<readonly MemoryCheckupItem[]> {
    const { scope, store } = this.#options;
    const now = this.#options.now();
    const weekStart = checkupWeekStart(now, this.#options.timeZone.current());
    if (this.#emptyWeek === weekStart) return [];
    const existing = await store.listWeek({ ...scope, weekStart });
    if (existing.length > 0) return existing;
    const records = await this.#options.state.listActive(scope.ownerId, scope.agentId);
    const quiet = new Set<string>(
      await store.listConfirmedSince({
        ...scope,
        since: new Date(Date.parse(now) - MEMORY_CHECKUP_CONFIRM_QUIET_DAYS * DAY_MS).toISOString(),
      }),
    );
    const picked = pickMemoryCheckup({
      records,
      sourceMessageIds: await this.#options.sourceMessageIds(records),
      pairs: await this.#options.pairs(),
      quiet,
      now,
      unusedDays: this.#options.unusedDays,
      lowConfidenceThreshold: this.#options.lowConfidenceThreshold,
      limit: this.#options.capacity(),
    });
    if (picked.length === 0) {
      this.#emptyWeek = weekStart;
      return [];
    }
    await store.createWeek({
      ...scope,
      weekStart,
      items: picked.map((candidate) => ({
        id: this.#options.id(),
        ...candidate,
      })),
      createdAt: now,
    });
    return store.listWeek({ ...scope, weekStart });
  }

  async list(): Promise<readonly MemoryCheckupEntry[]> {
    return Promise.all(
      (await this.week()).map(async (item) => {
        const subject = await this.#text(item.memoryId);
        const related =
          item.relatedMemoryId === null ? undefined : await this.#text(item.relatedMemoryId);
        return {
          key: item.id,
          reason: item.reason,
          action: item.action,
          pickedAt: item.createdAt,
          memoryId: item.memoryId,
          text: subject.text,
          textHidden: subject.hidden,
          relatedMemoryId: item.relatedMemoryId,
          relatedText: related?.text ?? "",
          keptMemoryId: item.keptMemoryId,
        };
      }),
    );
  }

  async #text(memoryId: MemoryId): Promise<{ readonly text: string; readonly hidden: boolean }> {
    const record = await this.#options.state.read(memoryId);
    if (!record || record.status === "deleted_verified" || record.status === "deletion_pending")
      return { text: "", hidden: false };
    if (!isModelVisible(record.dataClassification)) return { text: "", hidden: true };
    return {
      text: clip((await this.#options.readText(record).catch(() => undefined)) ?? ""),
      hidden: false,
    };
  }

  async #item(id: string): Promise<MemoryCheckupItem> {
    const item = await this.#options.store.read({ ...this.#options.scope, id });
    if (!item)
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "MEMORY_CHECKUP_NOT_FOUND");
    return item;
  }

  async #live(memoryId: MemoryId): Promise<ProductMemoryRecord> {
    const record = await this.#options.state.read(memoryId);
    if (!live(record)) refuse("invalid", "MEMORY_CHECKUP_STALE");
    return record;
  }

  async act(input: {
    readonly id: string;
    readonly action: MemoryCheckupAction;
    readonly keep: MemoryId | null;
  }): Promise<MemoryCheckupItem> {
    const item = await this.#item(input.id);
    if (item.action !== null) refuse("conflict", "MEMORY_CHECKUP_ALREADY_HANDLED");
    const now = this.#options.now();
    const subject = await this.#live(item.memoryId);
    const origin = referenceOrigin(subject);
    if (item.reason === "conflict" && origin === null) refuse("invalid", "MEMORY_CHECKUP_STALE");
    const { memory, generationFor } = this.#options;
    let before: MemoryCheckupBefore;
    let keptMemoryId: MemoryId | null = null;
    let apply: () => Promise<void>;
    if (input.action === "confirm") {
      before = { origin };
      apply = async () => {
        if (origin !== null) await memory.confirm(subject.id, await generationFor(subject.id));
      };
    } else if (input.action === "delete") {
      before = { origin, status: "active" };
      apply = async () => {
        await memory.trash(subject.id, await generationFor(subject.id));
      };
    } else {
      const related = item.relatedMemoryId;
      if (related === null || (input.keep !== item.memoryId && input.keep !== related))
        refuse("invalid", "MEMORY_CHECKUP_MERGE_REFUSED");
      const keep = await this.#live(input.keep);
      const drop = await this.#live(input.keep === item.memoryId ? related : item.memoryId);
      const keepOrigin = referenceOrigin(keep);
      keptMemoryId = keep.id;
      before = {
        origin,
        dropMemoryId: drop.id,
        dropStatus: "active",
        dropSupersededBy: drop.attributes?.supersededBy ?? null,
        dropValidTo: drop.attributes?.validTo ?? null,
        keepOrigin,
      };
      apply = async () => {
        await memory.revise({
          memoryId: drop.id,
          expectedRevision: drop.revision,
          status: "archived",
          attributes: { supersededBy: keep.id, validTo: now },
          generationId: await generationFor(drop.id),
        });
        if (keepOrigin !== null) await memory.confirm(keep.id, await generationFor(keep.id));
      };
    }
    const claimed = await this.#options.store.recordAction({
      ...this.#options.scope,
      id: item.id,
      action: input.action,
      keptMemoryId,
      before,
      handledAt: now,
    });
    if (!claimed) refuse("conflict", "MEMORY_CHECKUP_ALREADY_HANDLED");
    try {
      await apply();
    } catch (error) {
      const restored = await this.#restore(item.id).then(
        () => true,
        () => false,
      );
      if (!restored) refuse("conflict", "MEMORY_CHECKUP_RESTORE_FAILED");
      throw error;
    }
    return this.#item(item.id);
  }

  async undo(id: string): Promise<MemoryCheckupItem> {
    return this.#restore(id);
  }

  async #restore(id: string): Promise<MemoryCheckupItem> {
    const item = await this.#item(id);
    const before = item.before;
    if (item.action === null || before === null) refuse("invalid", "MEMORY_CHECKUP_NOT_HANDLED");
    const { memory, generationFor, state } = this.#options;
    if (item.action === "confirm") {
      const current = await state.read(item.memoryId);
      if (before.origin && live(current) && current.attributes?.origin !== before.origin)
        await memory.revise({
          memoryId: current.id,
          expectedRevision: current.revision,
          attributes: { origin: before.origin },
          generationId: await generationFor(current.id),
        });
    } else if (item.action === "delete") {
      const current = await state.read(item.memoryId);
      if (current?.status === "trashed")
        await memory.recover(current.id, await generationFor(current.id));
    } else {
      const dropId = before.dropMemoryId;
      const keepId = item.keptMemoryId;
      const drop = dropId ? await state.read(dropId) : undefined;
      const merged =
        keepId !== null && drop?.status === "archived" && drop.attributes?.supersededBy === keepId;
      if (merged)
        await memory.revise({
          memoryId: drop.id,
          expectedRevision: drop.revision,
          status: before.dropStatus ?? "active",
          attributes: {
            supersededBy: before.dropSupersededBy ?? null,
            validTo: before.dropValidTo ?? null,
          },
          generationId: await generationFor(drop.id),
        });
      const keep = keepId ? await state.read(keepId) : undefined;
      if (before.keepOrigin && live(keep) && keep.attributes?.origin !== before.keepOrigin)
        await memory.revise({
          memoryId: keep.id,
          expectedRevision: keep.revision,
          attributes: { origin: before.keepOrigin },
          generationId: await generationFor(keep.id),
        });
    }
    const undone = await this.#options.store.recordUndo({
      ...this.#options.scope,
      id: item.id,
      undoneAt: this.#options.now(),
    });
    if (!undone) refuse("conflict", "MEMORY_CHECKUP_NOT_HANDLED");
    return this.#item(item.id);
  }
}
