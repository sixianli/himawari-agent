import { createHash } from "node:crypto";
import type {
  ActionUndoPlan,
  ClockPort,
  DurableMemoryService,
  MemoryBookStorePort,
  MemoryImportBatch,
  PayloadProtectorPort,
  PayloadStorePort,
  ProductConfiguration,
  ProductMemoryRecord,
  ProductMemoryStatePort,
  UnitOfWorkPort,
} from "@himawari-agent/application";
import {
  ApplicationPortError,
  isModelVisible,
  PORT_ERROR_CODES,
} from "@himawari-agent/application";
import { storedClassification } from "@himawari-agent/application/runtime-port";
import { isReferenceOrigin } from "@himawari-agent/gateway-contracts";
import { containsCredential } from "@himawari-agent/sensitive-capture";
import { DAILY_LIMIT_REACHED } from "./budgeted-model.js";
import { normalizeImportText } from "./memory-import-preview.js";
import type { ProductionComputerFileReader } from "./production-computer-tools.js";
import type {
  ImportSplitCache,
  ImportSplitItem,
  ProductionMemoryClassifier,
} from "./production-memory-classification.js";
import type {
  ImportDuplicateExisting,
  ProductionImportDuplicateChecker,
} from "./production-memory-import-duplicates.js";
import {
  MemoryFileUnfinishedError,
  MemoryWriteError,
  type OwnerFile,
  type ProductionMemoryWriter,
} from "./production-memory-write.js";
import { THREAD_ARTIFACT_COPY_LIMIT_BYTES } from "./production-thread-artifacts.js";

const FILE_IMPORT_POLICY_VERSION = "memory-file-import:v1";
const FILE_MEMORY_IMPORTANCE = 500;
const FILE_BATCH_PREFIX = "file:";
const IMPORT_BATCHES_SCANNED = 1000;
const CONFLICTS_SHOWN = 10;
export const FILE_IMPORT_READ_FOR_MS = 4 * 60 * 1000;
const COMPUTER_READ_DEADLINE_MS = 60 * 1000;

type MemoryId = ProductMemoryRecord["id"];

interface ImportBatchUndoStores {
  readonly scope: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly state: Pick<ProductMemoryStatePort, "listActive">;
  readonly book: Pick<
    MemoryBookStorePort,
    "markImportUndone" | "directGeneration" | "listInactive"
  >;
  readonly memory: Pick<DurableMemoryService, "trash">;
  readonly clock: ClockPort;
}

export async function undoMemoryImport(
  stores: ImportBatchUndoStores,
  batchId: string,
): Promise<boolean> {
  const scope = { ownerId: stores.scope.ownerId, agentId: stores.scope.agentId };
  const now = stores.clock.now();
  const generation = await stores.book.directGeneration(scope);
  for (const memory of [
    ...(await stores.state.listActive(scope.ownerId, scope.agentId)),
    ...(await stores.book.listInactive({
      ...scope,
      trashedAfter: now,
      limit: IMPORT_BATCHES_SCANNED,
    })),
  ])
    if (
      memory.attributes?.importBatchId === batchId &&
      (memory.status === "active" || memory.status === "archived")
    )
      await stores.memory.trash(memory.id, generation);
  return stores.book.markImportUndone({ ...scope, id: batchId, undoneAt: now });
}

export interface MemoryFileImportOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly writer: Pick<ProductionMemoryWriter, "fileToStore">;
  readonly classifier: () => Pick<ProductionMemoryClassifier, "split"> | undefined;
  readonly comparer: () =>
    | Pick<ProductionImportDuplicateChecker, "check" | "existingLimit">
    | undefined;
  readonly state: Pick<ProductMemoryStatePort, "listActive" | "numbers">;
  readonly book: Pick<
    MemoryBookStorePort,
    | "createImportBatch"
    | "listImportBatches"
    | "listInactive"
    | "markImportUndone"
    | "directGeneration"
  >;
  readonly memory: Pick<DurableMemoryService, "applyProposal" | "trash">;
  readonly unitOfWork: UnitOfWorkPort;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly computerFiles?: (deadlineAt: string) => Pick<ProductionComputerFileReader, "readFile">;
  readonly readForMs?: number;
}

export interface MemoryFileImportInput {
  readonly runId: string;
  readonly threadId: string | null;
  readonly path: string;
}

export interface MemoryFileConflict {
  readonly inFile: string;
  readonly yours: string;
  readonly number: number | null;
}

export interface MemoryFileImportResult {
  readonly file: string;
  readonly stored: number;
  readonly batch: string | null;
  readonly alreadyStored: boolean;
  readonly alreadyKnown: number;
  readonly conflicts: number;
  readonly conflictExamples: readonly MemoryFileConflict[];
  readonly requestsToAi: number;
  readonly passwordLines: number;
  readonly comparedWithEverything: boolean;
}

interface KnownMemory extends ImportDuplicateExisting {
  readonly spokenByOwner: boolean;
}

export class ProductionMemoryFileImport {
  readonly #options: MemoryFileImportOptions;

  constructor(options: MemoryFileImportOptions) {
    this.#options = options;
  }

  get #scope() {
    const { ownerId, agentId } = this.#options.configuration;
    return { ownerId, agentId };
  }

  async #bytes(ref: string): Promise<Uint8Array | undefined> {
    const payload = await this.#options.payloads.get(ref);
    if (!payload || !isModelVisible(payload.dataClassification)) return undefined;
    return this.#options.protector.unprotect({ ...this.#scope, payload });
  }

  async #write(ref: string, text: string): Promise<string> {
    if (await this.#options.payloads.get(ref)) return ref;
    try {
      await this.#options.payloads.put(
        await this.#options.protector.protect({
          ...this.#scope,
          ref,
          contentType: "text/plain",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(text),
          createdAt: this.#options.clock.now(),
        }),
      );
    } catch (error) {
      if (!(error instanceof ApplicationPortError) || error.code !== PORT_ERROR_CODES.DUPLICATE)
        throw error;
    }
    return ref;
  }

  async #text(file: OwnerFile, path: string): Promise<string> {
    const decode = (bytes: Uint8Array | undefined) => {
      if (!bytes) return undefined;
      try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        return undefined;
      }
    };
    if (file.kind === "text" && file.original !== null) {
      const text = decode(await this.#bytes(file.original));
      if (text !== undefined) return text;
    }
    const deadlineAt = new Date(
      Date.parse(this.#options.clock.now()) + COMPUTER_READ_DEADLINE_MS,
    ).toISOString();
    const text = decode(
      await this.#options
        .computerFiles?.(deadlineAt)
        .readFile({ relativePath: path, maximumBytes: THREAD_ARTIFACT_COPY_LIMIT_BYTES })
        .catch(() => undefined),
    );
    if (text === undefined) throw new MemoryWriteError("MEMORY_WRITE_FILE_UNREADABLE");
    return text;
  }

  #splitCache(): ImportSplitCache {
    const refOf = (key: string) => `memory-import-split:${key}`;
    return {
      read: async (key) => {
        const bytes = await this.#bytes(refOf(key));
        return bytes && new TextDecoder().decode(bytes);
      },
      write: async (key, output) => void (await this.#write(refOf(key), output)),
    };
  }

  async #known(
    limit: number,
  ): Promise<{ readonly known: readonly KnownMemory[]; readonly complete: boolean }> {
    const { ownerId, agentId } = this.#options.configuration;
    const usable = (await this.#options.state.listActive(ownerId, agentId))
      .filter(
        ({ attributes, dataClassification }) =>
          !isReferenceOrigin(attributes?.origin ?? "unchecked") &&
          isModelVisible(dataClassification),
      )
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const known: KnownMemory[] = [];
    for (const record of usable.slice(0, limit)) {
      const bytes = await this.#bytes(record.contentRef);
      if (bytes)
        known.push({
          memoryId: record.id,
          text: new TextDecoder().decode(bytes),
          spokenByOwner: record.attributes?.origin === "owner",
        });
    }
    return { known, complete: known.length === usable.length };
  }

  async #compare(items: readonly ImportSplitItem[]) {
    const comparer = this.#options.comparer();
    const { known, complete } = await this.#known(
      comparer?.existingLimit ?? Number.POSITIVE_INFINITY,
    );
    const exact = new Set(known.map(({ text }) => normalizeImportText(text)));
    const unknown = items.filter(({ text }) => !exact.has(normalizeImportText(text)));
    if (!comparer || unknown.length === 0)
      return {
        kept: unknown,
        alreadyKnown: items.length - unknown.length,
        conflicts: [],
        complete: unknown.length === 0,
      };
    const scan = { complete };
    const same = await comparer.check(
      unknown.map(({ text }) => text),
      known,
      scan,
    );
    const fresh = unknown.filter((_, index) => same[index]?.verdict !== "same");
    const spoken = known.filter(({ spokenByOwner }) => spokenByOwner);
    const against =
      spoken.length === 0
        ? []
        : await comparer.check(
            fresh.map(({ text }) => text),
            spoken,
            scan,
            "conflict",
          );
    const conflicts = fresh.flatMap(({ text }, index) => {
      const result = against[index];
      const yours =
        result?.verdict === "same"
          ? spoken.find(({ memoryId }) => memoryId === result.memoryId)
          : undefined;
      return yours ? [{ index, inFile: text, yours }] : [];
    });
    const refused = new Set(conflicts.map(({ index }) => index));
    return {
      kept: fresh.filter((_, index) => !refused.has(index)),
      alreadyKnown: items.length - fresh.length,
      conflicts,
      complete:
        complete &&
        same.every(({ verdict }) => verdict !== "skipped") &&
        against.every(({ verdict }) => verdict !== "skipped"),
    };
  }

  async #examples(
    conflicts: readonly { readonly inFile: string; readonly yours: KnownMemory }[],
  ): Promise<readonly MemoryFileConflict[]> {
    const shown = conflicts.slice(0, CONFLICTS_SHOWN);
    if (shown.length === 0) return [];
    const numbers = new Map(
      (
        await this.#options.state.numbers({
          ...this.#scope,
          memoryIds: shown.map(({ yours }) => yours.memoryId as MemoryId),
        })
      ).map(({ memoryId, number }) => [String(memoryId), number] as const),
    );
    return shown.map(({ inFile, yours }) => ({
      inFile,
      yours: yours.text,
      number: numbers.get(yours.memoryId) ?? null,
    }));
  }

  async #store(input: {
    readonly batchId: string;
    readonly file: OwnerFile;
    readonly source: MemoryFileImportInput;
    readonly items: readonly ImportSplitItem[];
  }): Promise<void> {
    const { batchId, file, source, items } = input;
    const written: {
      readonly item: ImportSplitItem;
      readonly id: MemoryId;
      readonly contentRef: string;
      readonly quoteRef: string;
    }[] = [];
    for (const [ordinal, item] of items.entries())
      written.push({
        item,
        id: `memory:import:${batchId}:${ordinal}` as MemoryId,
        contentRef: await this.#write(`memory-content:import:${batchId}:${ordinal}`, item.text),
        quoteRef: await this.#write(`memory-quote:import:${batchId}:${ordinal}`, item.passage),
      });
    const generation = await this.#options.book.directGeneration(this.#scope);
    await this.#options.unitOfWork.run(async () => {
      await this.#options.book.createImportBatch({
        ...this.#scope,
        id: batchId,
        source: "assistant",
        itemCount: items.length,
        createdAt: this.#options.clock.now(),
        undoneAt: null,
        file: { name: file.name, threadId: source.threadId, runId: source.runId },
      });
      for (const { id, item, contentRef, quoteRef } of written)
        await this.#options.memory.applyProposal(
          {
            decision: "create",
            memory: {
              id,
              ...this.#scope,
              contentRef,
              dataClassification: storedClassification("private"),
              sourceThreadId: source.threadId as NonNullable<ProductMemoryRecord["sourceThreadId"]>,
              sourceRefs: [contentRef, file.messageRef, file.ref],
              inference: false,
              confidencePermille: 1000,
              policyVersion: FILE_IMPORT_POLICY_VERSION,
              attributes: {
                category: item.category,
                importancePermille: FILE_MEMORY_IMPORTANCE,
                entities: [],
                validFrom: null,
                validTo: null,
                supersededBy: null,
                evidenceVerified: true,
                origin: "file",
                importBatchId: batchId,
              },
            },
            quoteRef,
          },
          generation,
        );
    });
  }

  async import(input: MemoryFileImportInput): Promise<MemoryFileImportResult> {
    const classifier = this.#options.classifier();
    if (!classifier) throw new MemoryWriteError("MEMORY_WRITE_UNAVAILABLE");
    const file = await this.#options.writer.fileToStore({
      threadId: input.threadId,
      path: input.path,
    });
    const text = await this.#text(file, input.path);
    const digest = createHash("sha256").update(text).digest("hex").slice(0, 32);
    const earlier = (
      await this.#options.book.listImportBatches({ ...this.#scope, limit: IMPORT_BATCHES_SCANNED })
    ).filter(({ id }) => id.startsWith(`${FILE_BATCH_PREFIX}${digest}:`));
    const standing = earlier.find(({ undoneAt }) => undoneAt === null);
    const nothing = {
      file: file.name,
      stored: 0,
      batch: null,
      alreadyStored: false,
      alreadyKnown: 0,
      conflicts: 0,
      conflictExamples: [],
      requestsToAi: 0,
      passwordLines: 0,
      comparedWithEverything: true,
    } as const;
    if (standing)
      return {
        ...nothing,
        stored: standing.itemCount,
        batch: standing.id,
        alreadyStored: true,
      };
    const split = await classifier.split(text, {
      cache: this.#splitCache(),
      stopStartingAt: new Date(
        Date.parse(this.#options.clock.now()) +
          (this.#options.readForMs ?? FILE_IMPORT_READ_FOR_MS),
      ).toISOString(),
    });
    if (split.failedChunks > 0 || split.pendingChunks > 0)
      throw new MemoryFileUnfinishedError(
        split.failure === DAILY_LIMIT_REACHED
          ? "MEMORY_WRITE_FILE_DAILY_LIMIT"
          : split.failedChunks > 0
            ? "MEMORY_WRITE_FILE_SPLIT_FAILED"
            : "MEMORY_WRITE_FILE_UNFINISHED",
        {
          partsRead: split.chunks - split.failedChunks - split.pendingChunks,
          parts: split.chunks,
        },
      );
    const seen = new Set<string>();
    const distinct = split.items.filter(({ text: item }) => {
      const key = normalizeImportText(item);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const requestsToAi = distinct.filter(({ category }) => category === "rule").length;
    const { kept, alreadyKnown, conflicts, complete } = await this.#compare(
      distinct.filter(
        ({ category, text: item }) => category !== "rule" && !containsCredential(item),
      ),
    );
    const batchId = `${FILE_BATCH_PREFIX}${digest}:${earlier.length}`;
    if (kept.length > 0) await this.#store({ batchId, file, source: input, items: kept });
    return {
      ...nothing,
      stored: kept.length,
      batch: kept.length > 0 ? batchId : null,
      alreadyKnown,
      conflicts: conflicts.length,
      conflictExamples: await this.#examples(conflicts),
      requestsToAi,
      passwordLines: split.refusedLines,
      comparedWithEverything: complete,
    };
  }

  async #batch(batchId: string): Promise<MemoryImportBatch | undefined> {
    const batches = await this.#options.book.listImportBatches({
      ...this.#scope,
      limit: IMPORT_BATCHES_SCANNED,
    });
    return batches.find(({ id }) => id === batchId);
  }

  async describeBatch(
    batchId: string,
  ): Promise<{ readonly fileName: string; readonly itemCount: number } | undefined> {
    const batch = await this.#batch(batchId);
    return batch?.file ? { fileName: batch.file.name, itemCount: batch.itemCount } : undefined;
  }

  async planUndo(batchId: string): Promise<ActionUndoPlan> {
    const batch = await this.#batch(batchId);
    if (!batch || batch.undoneAt !== null) return "gone";
    return {
      apply: async () => {
        const { state, book, memory, clock } = this.#options;
        return (await undoMemoryImport({ scope: this.#scope, state, book, memory, clock }, batchId))
          ? "undone"
          : "gone";
      },
    };
  }
}
