import { createHash } from "node:crypto";
import {
  ApplicationPortError,
  type ClockPort,
  type DurableMemoryService,
  isModelVisible,
  type MemoryBookStorePort,
  type MemoryChangeBatchStorePort,
  type MemoryEvidenceAnswer,
  type MemoryEvidenceQuestion,
  type PayloadProtectorPort,
  type PayloadStorePort,
  PORT_ERROR_CODES,
  type ProductConfiguration,
  type ProductMemoryRecord,
  type ProductMemoryStatePort,
  textHoldsQuote,
} from "@himawari-agent/application";
import {
  EXTERNAL_CONTENT_SOURCE_REF_PREFIX,
  type MemoryOriginName,
  mergedOutsideOrigin,
} from "@himawari-agent/gateway-contracts";
import type {
  MemoryWorkBacklog,
  MemoryWorkRequest,
  MemoryWorkScope,
} from "./production-memory-background.js";
import type {
  MemoryConversation,
  OwnerFile,
  ProductionMemoryWriter,
} from "./production-memory-write.js";

const RECHECK_KIND = "recheck";
const RECHECK_BATCH_PREFIX = "recheck:";
const MESSAGES_ASKED = 3;
const PASSAGE_LINES = 5;
const FILE_START_LINES = 10;
const BATCHES_LISTED = 200;

export class MemoryRecheckUnansweredError extends Error {
  readonly code = "MEMORY_RECHECK_UNANSWERED";

  constructor() {
    super("MEMORY_RECHECK_UNANSWERED");
    this.name = "MemoryRecheckUnansweredError";
  }
}

export interface ProductionMemoryRecheckOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly memory: Pick<DurableMemoryService, "settleOrigin">;
  readonly state: Pick<ProductMemoryStatePort, "listActive" | "listHistory">;
  readonly store: Pick<
    MemoryChangeBatchStorePort,
    "begin" | "recordItem" | "finish" | "list" | "listItems"
  >;
  readonly book: Pick<MemoryBookStorePort, "directGeneration">;
  readonly writer: Pick<ProductionMemoryWriter, "conversationAt">;
  readonly evidence: (question: MemoryEvidenceQuestion) => Promise<MemoryEvidenceAnswer>;
  readonly originOfMark: (mark: string) => MemoryOriginName | undefined;
  readonly payloads: Pick<PayloadStorePort, "get" | "put">;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly claimant: () => string;
  readonly assertActive: () => void | Promise<void>;
  readonly onResult?: (result: MemoryRecheckResult) => void;
}

export interface MemoryRecheckResult {
  readonly batchId: string;
  readonly origins: Readonly<Partial<Record<MemoryOriginName, number>>>;
}

interface Settled {
  readonly origin: MemoryOriginName;
  readonly quote: string | null;
}

interface Subject {
  readonly text: string;
  readonly quote: string | undefined;
  readonly conversation: MemoryConversation;
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);
}

function pairs(text: string): ReadonlySet<string> {
  const letters = [
    ...text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\s\p{P}]/gu, ""),
  ];
  return new Set(letters.slice(1).map((letter, index) => `${letters[index]}${letter}`));
}

function shared(wanted: ReadonlySet<string>, text: string): number {
  const found = pairs(text);
  let count = 0;
  for (const pair of wanted) if (found.has(pair)) count += 1;
  return count;
}

function closest(memory: string, lines: readonly string[], limit: number): readonly string[] {
  const wanted = pairs(memory);
  return lines
    .map((line, index) => ({ line, index, score: shared(wanted, line) }))
    .filter(({ score }) => score > 0)
    .toSorted((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, limit)
    .toSorted((left, right) => left.index - right.index)
    .map(({ line }) => line);
}

function linesOf(text: string): readonly string[] {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function sentencesOf(text: string): readonly string[] {
  return linesOf(text).flatMap((line) =>
    (line.match(/[^。！？!?]+[。！？!?]*/gu) ?? []).map((sentence) => sentence.trim()),
  );
}

export class ProductionMemoryRecheck {
  readonly #options: ProductionMemoryRecheckOptions;
  #stopping = false;
  #finished = false;

  constructor(options: ProductionMemoryRecheckOptions) {
    this.#options = options;
  }

  stop(): void {
    this.#stopping = true;
  }

  async backlog(scope: MemoryWorkScope): Promise<MemoryWorkBacklog> {
    const due = await this.#due(scope);
    return { kind: "queue", count: due.length, oldestAt: null, more: false };
  }

  async runDue(request: MemoryWorkRequest): Promise<void> {
    await this.#closeInterrupted(request);
    const due = await this.#due(request);
    const settled: { readonly memory: ProductMemoryRecord; readonly found: Settled }[] = [];
    let unanswered = 0;
    for (const memory of due) {
      if (this.#stopping) return;
      const found = await this.#settle(memory);
      if (found === "unanswered") unanswered += 1;
      else settled.push({ memory, found });
    }
    if (settled.length > 0) await this.#apply(request, settled);
    if (unanswered > 0) throw new MemoryRecheckUnansweredError();
  }

  async #due({ ownerId, agentId }: MemoryWorkScope): Promise<readonly ProductMemoryRecord[]> {
    if (this.#finished) return [];
    const unchecked = (await this.#options.state.listActive(ownerId, agentId)).filter(
      ({ attributes }) => attributes?.origin === "unchecked",
    );
    if (unchecked.length === 0) {
      this.#finished = true;
      return [];
    }
    const putBack = new Set<string>();
    for (const { id, undoneAt } of await this.#batches({ ownerId, agentId }))
      if (undoneAt !== null)
        for (const { memoryId } of await this.#options.store.listItems(id)) putBack.add(memoryId);
    return unchecked.filter(({ id }) => !putBack.has(id));
  }

  async #batches({ ownerId, agentId }: MemoryWorkScope) {
    return (await this.#options.store.list({ ownerId, agentId, limit: BATCHES_LISTED })).filter(
      ({ kind }) => kind === RECHECK_KIND,
    );
  }

  async #closeInterrupted(scope: MemoryWorkScope): Promise<void> {
    if (this.#finished) return;
    for (const { id, status } of await this.#batches(scope))
      if (status === "running") await this.#finish(id);
  }

  async #finish(id: string): Promise<void> {
    await this.#options.store.finish({
      id,
      status: "completed",
      sourceThrough: null,
      errorCode: null,
      finishedAt: this.#options.clock.now(),
      charged: false,
    });
  }

  async #apply(
    request: MemoryWorkRequest,
    settled: readonly { readonly memory: ProductMemoryRecord; readonly found: Settled }[],
  ): Promise<void> {
    const { ownerId, agentId } = request;
    await this.#options.assertActive();
    const generationId = await this.#options.book.directGeneration({ ownerId, agentId });
    const batchId = `${RECHECK_BATCH_PREFIX}${digest(
      settled.map(({ memory }) => [memory.id, memory.revision]),
    )}`;
    await this.#options.store.begin({
      ownerId,
      agentId,
      id: batchId,
      kind: RECHECK_KIND,
      startedAt: this.#options.clock.now(),
      claimedBy: this.#options.claimant(),
    });
    let ordinal = 0;
    const origins: Partial<Record<MemoryOriginName, number>> = {};
    for (const { memory, found } of settled) {
      const quoteRef = await this.#quoteRef(batchId, memory, found.quote);
      const after = await this.#options.memory
        .settleOrigin({
          memoryId: memory.id,
          expectedRevision: memory.revision,
          origin: found.origin,
          quoteRef,
          generationId,
        })
        .catch((error: unknown) => {
          if (error instanceof ApplicationPortError && error.code === PORT_ERROR_CODES.CONFLICT)
            return undefined;
          throw error;
        });
      if (!after) continue;
      await this.#options.store.recordItem({
        batchId,
        ordinal,
        memoryId: memory.id,
        action: "updated",
        beforeRevision: memory.revision,
        beforeContentRef: memory.contentRef,
        beforeStance: memory.attributes?.stance ?? null,
        beforeOrigin: "unchecked",
        afterRevision: after.revision,
      });
      ordinal += 1;
      origins[found.origin] = (origins[found.origin] ?? 0) + 1;
    }
    await this.#finish(batchId);
    this.#options.onResult?.({ batchId, origins });
  }

  async #settle(memory: ProductMemoryRecord): Promise<Settled | "unanswered"> {
    const elsewhere: Settled = { origin: this.#markedOrigin(memory), quote: null };
    if (memory.attributes?.category === "rule" || !isModelVisible(memory.dataClassification))
      return elsewhere;
    const { ownerId, agentId } = this.#options.configuration;
    const written = (
      await this.#options.state.listHistory({ ownerId, agentId, memoryIds: [memory.id] })
    )
      .filter(({ contentRef }) => contentRef === memory.contentRef)
      .toSorted((left, right) => left.occurredAt.localeCompare(right.occurredAt))[0];
    const threadId = written?.sourceThreadId ?? memory.sourceThreadId;
    const text = await this.#read(memory.contentRef);
    if (!written || threadId === null || text === undefined) return elsewhere;
    const subject: Subject = {
      text,
      quote: written.quoteRef === null ? undefined : await this.#read(written.quoteRef),
      conversation: await this.#options.writer.conversationAt(threadId, written.occurredAt),
    };
    return (await this.#saidByOwner(subject)) ?? (await this.#writtenInFile(subject)) ?? elsewhere;
  }

  async #saidByOwner(subject: Subject): Promise<Settled | "unanswered" | undefined> {
    const wanted = pairs(subject.text);
    const { quote } = subject;
    const candidates = subject.conversation.owners
      .flatMap(({ text, saidOn, before }) => {
        const holds = quote !== undefined && textHoldsQuote(quote, text);
        const [words] = holds ? [quote] : closest(subject.text, sentencesOf(text), 1);
        return words === undefined
          ? []
          : [
              {
                text,
                saidOn,
                before,
                words,
                score: holds ? Number.MAX_VALUE : shared(wanted, words),
              },
            ];
      })
      .toSorted((left, right) => right.score - left.score)
      .slice(0, MESSAGES_ASKED);
    for (const { text, saidOn, before, words } of candidates) {
      const answer = await this.#options.evidence({
        asks: "meaning",
        ownerMessage: text,
        saidOn,
        quote: words,
        himawariBefore: before,
        memory: subject.text,
      });
      if (answer === "unanswered") return "unanswered";
      if (answer === "confirmed") return { origin: "owner", quote: words };
    }
    return undefined;
  }

  async #writtenInFile(subject: Subject): Promise<Settled | "unanswered" | undefined> {
    for (const file of subject.conversation.files) {
      const lines = linesOf(await this.#fileText(file));
      const { quote } = subject;
      const quoted =
        quote === undefined ? undefined : lines.find((line) => textHoldsQuote(quote, line));
      const near = closest(subject.text, lines, PASSAGE_LINES);
      const passages = new Set([
        ...(quoted === undefined ? [] : [quoted]),
        ...closest(subject.text, lines, 1),
        ...(near.length > 1 ? [near.join("\n")] : []),
      ]);
      for (const passage of passages) {
        const written = await this.#options.evidence({
          asks: "passage",
          fileName: file.name,
          fileStart: lines.slice(0, FILE_START_LINES).join("\n"),
          passage,
          memory: subject.text,
        });
        if (written === "unanswered") return "unanswered";
        if (written === "not_confirmed") continue;
        const asked = await this.#options.evidence({
          asks: "store_file",
          conversation: subject.conversation.turns,
          fileName: file.name,
          passage,
        });
        if (asked === "unanswered") return "unanswered";
        return { origin: asked === "confirmed" ? "file" : "document", quote: passage };
      }
    }
    return undefined;
  }

  async #fileText(file: OwnerFile): Promise<string> {
    const original =
      file.kind === "text" && file.original !== null ? await this.#read(file.original) : undefined;
    return original ?? file.card;
  }

  #markedOrigin(memory: ProductMemoryRecord): MemoryOriginName {
    const origins = memory.sourceRefs
      .filter((ref) => ref.startsWith(EXTERNAL_CONTENT_SOURCE_REF_PREFIX))
      .map((ref) => this.#options.originOfMark(ref.slice(ref.lastIndexOf("|") + 1)));
    return (
      mergedOutsideOrigin(
        origins.filter((origin): origin is MemoryOriginName => origin !== undefined),
      ) ?? "outside"
    );
  }

  async #read(ref: string): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref as never);
    if (!payload) return undefined;
    const { ownerId, agentId } = this.#options.configuration;
    return new TextDecoder("utf-8", { fatal: false }).decode(
      await this.#options.protector.unprotect({ ownerId, agentId, payload }),
    );
  }

  async #quoteRef(
    batchId: string,
    memory: ProductMemoryRecord,
    quote: string | null,
  ): Promise<string | null> {
    if (quote === null) return null;
    const { ownerId, agentId } = this.#options.configuration;
    const ref = `memory-quote:recheck:${digest([batchId, memory.id])}`;
    try {
      await this.#options.payloads.put(
        await this.#options.protector.protect({
          ownerId,
          agentId,
          ref,
          contentType: "text/plain",
          dataClassification: memory.dataClassification,
          plaintext: new TextEncoder().encode(quote),
          createdAt: this.#options.clock.now(),
        }),
      );
    } catch (error) {
      if (!(error instanceof ApplicationPortError) || error.code !== PORT_ERROR_CODES.DUPLICATE)
        throw error;
    }
    return ref;
  }
}
