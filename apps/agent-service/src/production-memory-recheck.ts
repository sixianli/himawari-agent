import { createHash } from "node:crypto";
import {
  ApplicationPortError,
  type ClockPort,
  type DurableMemoryService,
  isModelVisible,
  MEMORY_PASSAGE_CHARACTERS,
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
  isReferenceOrigin,
  type MemoryOriginName,
  mergedOutsideOrigin,
} from "@himawari-agent/gateway-contracts";
import type { Embedder, EmbedWithin } from "@himawari-agent/memory-engine";
import type {
  MemoryWorkBacklog,
  MemoryWorkRequest,
  MemoryWorkScope,
} from "./production-memory-background.js";
import type { MemoryConversation, ProductionMemoryWriter } from "./production-memory-write.js";

const RECHECK_KIND = "recheck";
const RECHECK_BATCH_PREFIX = "recheck:composed-passage:";
const MESSAGES_ASKED = 3;
const FILES_ASKED = 5;
const PASSAGE_LINES = 5;
const LINE_CHARACTERS = 1_000;
const PIECE_CHARACTERS = 300;
const FILE_START_LINES = 10;
const BATCHES_LISTED = 200;
const LINE_PIECE = new RegExp(
  `.{1,${LINE_CHARACTERS}}(?:[\\p{P}\\s]|$)|.{1,${LINE_CHARACTERS}}`,
  "gu",
);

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
  readonly meaning?: {
    readonly embedder: Pick<Embedder, "embedQuery" | "embedDocument">;
    readonly within: EmbedWithin;
  } | null;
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
  readonly unplaced: readonly UnplacedMemory[];
}

export interface UnplacedMemory {
  readonly origin: MemoryOriginName;
  readonly category: string;
  readonly quote: "none" | "said" | "file" | "nowhere";
  readonly ownerMessages: number;
  readonly images: number;
  readonly files: readonly {
    readonly kind: string | null;
    readonly original: boolean;
    readonly characters: number;
    readonly lines: number;
    readonly minutesBefore: number;
  }[];
  readonly asked: number;
}

interface Settled {
  readonly origin: MemoryOriginName;
  readonly quote: string | null;
  readonly unplaced?: UnplacedMemory;
}

interface ReadFile
  extends Pick<
    MemoryConversation["files"][number],
    "name" | "kind" | "original" | "sentAt" | "turns"
  > {
  readonly text: string;
  readonly lines: readonly string[];
  readonly holdsQuote: boolean;
}

interface Subject {
  readonly text: string;
  readonly quote: string | undefined;
  readonly dataClassification: ProductMemoryRecord["dataClassification"];
  readonly owners: MemoryConversation["owners"];
  readonly files: readonly ReadFile[];
  readonly ask: ProductionMemoryRecheckOptions["evidence"];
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
    .flatMap((line) => line.match(LINE_PIECE) ?? [])
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function passageAround(lines: readonly string[], center: number): string {
  let [from, to] = [center, center + 1];
  let size = lines[center]?.length ?? 0;
  for (let grew = true; grew; ) {
    grew = false;
    for (const next of [from - 1, to]) {
      const added = (lines[next]?.length ?? Number.POSITIVE_INFINITY) + 1;
      if (size + added > MEMORY_PASSAGE_CHARACTERS) continue;
      size += added;
      if (next < from) from = next;
      else to = next + 1;
      grew = true;
    }
  }
  return lines.slice(from, to).join("\n");
}

function piecesOf(lines: readonly string[]): readonly string[] {
  const pieces: string[] = [];
  for (const line of lines) {
    const last = pieces.at(-1);
    if (last !== undefined && last.length + line.length < PIECE_CHARACTERS)
      pieces[pieces.length - 1] = `${last}\n${line}`;
    else pieces.push(line);
  }
  return pieces;
}

function pointsOf(text: string): readonly string[] {
  const points = text
    .split(/[，,；;。.！!？?、\n]+/u)
    .map((point) => point.trim())
    .filter((point) => point.length > 1);
  return points.length > 1 ? [text, ...points] : [text];
}

function likeness(left: Float32Array, right: Float32Array): number {
  let [product, leftSize, rightSize] = [0, 0, 0];
  for (const [index, value] of left.entries()) {
    const other = right[index] ?? 0;
    product += value * other;
    leftSize += value * value;
    rightSize += other * other;
  }
  return product / (Math.sqrt(leftSize * rightSize) || 1);
}

function composed(pieces: readonly string[], rankings: readonly (readonly number[])[]): string {
  const chosen = new Set<number>();
  let size = 0;
  for (let place = 0; place < pieces.length; place += 1)
    for (const ranking of rankings) {
      const index = ranking[place];
      if (index === undefined || chosen.has(index)) continue;
      const added = (pieces[index]?.length ?? 0) + 1;
      if (size + added > MEMORY_PASSAGE_CHARACTERS)
        return pieces.filter((_, at) => chosen.has(at)).join("\n");
      chosen.add(index);
      size += added;
    }
  return pieces.filter((_, at) => chosen.has(at)).join("\n");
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
  readonly #meanings = new Map<string, Promise<readonly Float32Array[]>>();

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
    this.#meanings.clear();
    const settled: { readonly memory: ProductMemoryRecord; readonly found: Settled }[] = [];
    let unanswered = 0;
    let failure: { readonly error: unknown } | undefined;
    for (const memory of due) {
      if (this.#stopping) break;
      try {
        const found = await this.#settle(memory);
        if (found === "unanswered") unanswered += 1;
        else settled.push({ memory, found });
      } catch (error) {
        failure = { error };
        break;
      }
    }
    if (settled.length > 0) await this.#apply(request, settled);
    if (failure) throw failure.error;
    if (unanswered > 0) throw new MemoryRecheckUnansweredError();
  }

  async #due({ ownerId, agentId }: MemoryWorkScope): Promise<readonly ProductMemoryRecord[]> {
    if (this.#finished) return [];
    const active = await this.#options.state.listActive(ownerId, agentId);
    const unchecked = active.filter(({ attributes }) => attributes?.origin === "unchecked");
    const putBack = new Set<string>();
    const unplaced = new Map<string, number>();
    for (const { id, status, undoneAt } of await this.#batches({ ownerId, agentId })) {
      if (undoneAt === null && (status === "running" || id.startsWith(RECHECK_BATCH_PREFIX)))
        continue;
      for (const { memoryId, afterRevision } of await this.#options.store.listItems(id))
        if (undoneAt !== null) putBack.add(memoryId);
        else if (afterRevision !== null)
          unplaced.set(memoryId, Math.max(afterRevision, unplaced.get(memoryId) ?? 0));
    }
    const again = active.filter(
      ({ id, revision, attributes }) =>
        attributes !== undefined &&
        attributes.origin !== "unchecked" &&
        isReferenceOrigin(attributes.origin) &&
        unplaced.get(id) === revision,
    );
    if (unchecked.length === 0 && again.length === 0) this.#finished = true;
    return [...unchecked, ...again].filter(({ id }) => !putBack.has(id));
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
    const unplaced: UnplacedMemory[] = [];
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
        beforeOrigin: memory.attributes?.origin ?? "unchecked",
        afterRevision: after.revision,
      });
      ordinal += 1;
      origins[found.origin] = (origins[found.origin] ?? 0) + 1;
      if (found.unplaced) unplaced.push(found.unplaced);
    }
    await this.#finish(batchId);
    this.#options.onResult?.({ batchId, origins, unplaced });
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
    const { owners, files, images } = await this.#options.writer.conversationAt(
      threadId,
      written.occurredAt,
    );
    const quote = written.quoteRef === null ? undefined : await this.#read(written.quoteRef);
    let asked = 0;
    const subject: Subject = {
      text,
      quote,
      dataClassification: memory.dataClassification,
      owners,
      files: await Promise.all(files.map((file) => this.#readFile(file, quote))),
      ask: (question) => {
        asked += 1;
        return this.#options.evidence(question);
      },
    };
    const found = (await this.#saidByOwner(subject)) ?? (await this.#writtenInFile(subject));
    if (found !== undefined) return found;
    return {
      ...elsewhere,
      unplaced: {
        origin: elsewhere.origin,
        category: memory.attributes?.category ?? "none",
        quote:
          quote === undefined
            ? "none"
            : owners.some((owner) => textHoldsQuote(quote, owner.text))
              ? "said"
              : subject.files.some(({ holdsQuote }) => holdsQuote)
                ? "file"
                : "nowhere",
        ownerMessages: owners.length,
        images,
        files: subject.files.map(({ kind, original, text: { length }, lines, sentAt }) => ({
          kind,
          original: original !== null,
          characters: length,
          lines: lines.length,
          minutesBefore: Math.floor((Date.parse(written.occurredAt) - Date.parse(sentAt)) / 60_000),
        })),
        asked,
      },
    };
  }

  async #saidByOwner(subject: Subject): Promise<Settled | "unanswered" | undefined> {
    const wanted = pairs(subject.text);
    const { quote } = subject;
    const candidates = subject.owners.flatMap((owner, index) => {
      const holds = quote !== undefined && textHoldsQuote(quote, owner.text);
      const sentences = sentencesOf(owner.text);
      const agrees = index < MESSAGES_ASKED && shared(wanted, owner.before ?? "") > 0;
      const words = holds
        ? quote
        : (closest(subject.text, sentences, 1)[0] ?? (agrees ? sentences[0] : undefined));
      return words === undefined
        ? []
        : [{ ...owner, index, words, score: holds ? Number.MAX_VALUE : shared(wanted, words) }];
    });
    const likely = candidates
      .toSorted((left, right) => right.score - left.score)
      .slice(0, MESSAGES_ASKED);
    const recent = candidates.filter(
      (candidate) => candidate.index < MESSAGES_ASKED && !likely.includes(candidate),
    );
    for (const { text, saidOn, before, words } of [...likely, ...recent]) {
      const answer = await subject.ask({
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

  #meaningsOf(
    pieces: readonly string[],
    { dataClassification }: Subject,
  ): Promise<readonly Float32Array[]> {
    const key = digest(pieces);
    const known = this.#meanings.get(key);
    if (known) return known;
    const { meaning } = this.#options;
    const read = (async () => {
      const meanings: Float32Array[] = [];
      if (meaning)
        for (const piece of pieces) {
          if (this.#stopping) throw new MemoryRecheckUnansweredError();
          meanings.push(
            await meaning.within(dataClassification, () => meaning.embedder.embedDocument(piece)),
          );
        }
      return meanings;
    })();
    this.#meanings.set(key, read);
    return read;
  }

  async #rankings(
    pieces: readonly string[],
    subject: Subject,
  ): Promise<readonly (readonly number[])[]> {
    const { meaning } = this.#options;
    const ranked = (scores: readonly number[]) =>
      scores
        .map((score, index) => ({ score, index }))
        .filter(({ score }) => score > 0)
        .toSorted((left, right) => right.score - left.score || left.index - right.index)
        .map(({ index }) => index);
    const meanings = await this.#meaningsOf(pieces, subject);
    const rankings: (readonly number[])[] = [];
    for (const point of pointsOf(subject.text)) {
      const wanted = pairs(point);
      rankings.push(ranked(pieces.map((piece) => shared(wanted, piece))));
      if (!meaning) continue;
      const wantedMeaning = await meaning.within(subject.dataClassification, () =>
        meaning.embedder.embedQuery(point),
      );
      rankings.push(ranked(meanings.map((piece) => likeness(wantedMeaning, piece))));
    }
    return rankings;
  }

  async #passages(
    subject: Subject,
    { lines, holdsQuote }: ReadFile,
  ): Promise<ReadonlyMap<string, string>> {
    const { text, quote } = subject;
    const quoted =
      quote === undefined || !holdsQuote
        ? undefined
        : (lines.find((line) => textHoldsQuote(quote, line)) ?? closest(quote, lines, 1)[0]);
    const pieces = piecesOf(lines);
    const together = composed(pieces, await this.#rankings(pieces, subject));
    const near = closest(text, lines, PASSAGE_LINES).join("\n");
    return new Map([
      ...(quoted === undefined
        ? []
        : [[passageAround(lines, lines.indexOf(quoted)), quoted] as const]),
      ...(together ? [[together, quoted ?? (near || together)] as const] : []),
    ]);
  }

  async #writtenInFile(subject: Subject): Promise<Settled | "unanswered" | undefined> {
    const likely = subject.files
      .toSorted((left, right) => Number(right.holdsQuote) - Number(left.holdsQuote))
      .slice(0, FILES_ASKED);
    for (const file of likely) {
      for (const [passage, quote] of await this.#passages(subject, file)) {
        const written = await subject.ask({
          asks: "passage",
          fileName: file.name,
          fileStart: file.lines.slice(0, FILE_START_LINES).join("\n"),
          passage,
          memory: subject.text,
        });
        if (written === "unanswered") return "unanswered";
        if (written === "not_confirmed") continue;
        const asked = await subject.ask({
          asks: "store_file",
          conversation: file.turns,
          fileName: file.name,
          passage: quote,
        });
        if (asked === "unanswered") return "unanswered";
        return { origin: asked === "confirmed" ? "file" : "document", quote };
      }
    }
    return undefined;
  }

  async #readFile(
    { name, kind, original, sentAt, turns, card }: MemoryConversation["files"][number],
    quote: string | undefined,
  ): Promise<ReadFile> {
    const text =
      (original === null
        ? undefined
        : await this.#read(original, { fatal: true }).catch(() => undefined)) ?? card;
    return {
      name,
      kind,
      original,
      sentAt,
      turns,
      text,
      lines: linesOf(text),
      holdsQuote: quote !== undefined && textHoldsQuote(quote, text),
    };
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

  async #read(ref: string, { fatal } = { fatal: false }): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref as never);
    if (!payload) return undefined;
    const { ownerId, agentId } = this.#options.configuration;
    return new TextDecoder("utf-8", { fatal }).decode(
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
