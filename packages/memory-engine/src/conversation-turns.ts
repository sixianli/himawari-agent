import type { OwnerTimeZoneReader } from "@himawari-agent/application";
import {
  type ConversationTurn,
  type ConversationTurnCandidate,
  type ConversationTurnStorePort,
  type DataClassification,
  highestClassification,
  isModelVisible,
  type PayloadRef,
  type ThreadMessageSpansQuery,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import type {
  AgentId,
  OwnerId,
  ProductThreadMessage,
  RecordedClassification,
  ThreadId,
} from "@himawari-agent/domain";
import type { Embedder } from "./embedding.js";
import { localDay } from "./episodes.js";
import { queryParts } from "./query-chunks.js";
import { DEFAULT_RELEVANCE_TUNING, type RelevanceTuning } from "./relevance.js";
import { indexableTerms, queryTerms } from "./segmentation.js";

const MESSAGES_PER_READ = 200;
const MAXIMUM_EMBEDDED_CHARACTERS = 2000;
const RRF_K = 60;
const STORE_SEARCH_LIMIT = 500;
const NEIGHBOUR_MESSAGES = 50;
const TURNS_PER_READ = 16;
const SPANS_PER_READ = 200;
const TEXTS_PER_READ = 200;
const MESSAGES_PER_TURN = 1000;

export interface ConversationLine {
  readonly messageId: string;
  readonly sequence: number;
  readonly role: "owner" | "agent";
  readonly committedAt: string;
  readonly dataClassification: DataClassification;
  readonly text: string;
}

export interface ConversationTurnHit {
  readonly turn: ConversationTurn;
  readonly lines: readonly ConversationLine[];
  readonly score: number;
  readonly before?: readonly ConversationLine[];
  readonly after?: readonly ConversationLine[];
}

export interface ConversationWindow {
  readonly threadId: ThreadId;
  readonly lines: readonly ConversationLine[];
  readonly earlierFrom: number | null;
  readonly laterFrom: number | null;
}

export interface ConversationTurnServiceOptions {
  readonly store: ConversationTurnStorePort;
  readonly threads: Pick<ThreadRepositoryPort, "listMessages" | "listMessageSpans" | "read">;
  readonly readTexts: (input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly refs: readonly PayloadRef[];
  }) => Promise<readonly PromiseSettledResult<string | undefined>[]>;
  readonly embedder?: Embedder | null;
  readonly embeddableClassifications: readonly RecordedClassification[];
  readonly minimumSimilarity: number;
  readonly queryChunkChars?: number;
  readonly onEmbeddingFailure?: (error: unknown) => void;
  readonly onIndexFailure?: (error: unknown) => void;
  readonly now: () => string;
  readonly timeZone: OwnerTimeZoneReader;
}

export type EmbedWithin = <T>(
  dataClassification: DataClassification,
  operation: () => Promise<T>,
) => Promise<T>;

const direct: EmbedWithin = (_dataClassification, operation) => operation();

interface Scope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

interface Turn {
  readonly messages: ProductThreadMessage[];
}

function groupTurns(messages: readonly ProductThreadMessage[]): Turn[] {
  const turns: Turn[] = [];
  for (const message of messages) {
    const current = turns.at(-1);
    if (!current || message.role === "owner") turns.push({ messages: [message] });
    else current.messages.push(message);
  }
  return turns;
}

interface RecalledTurn {
  readonly turn: ConversationTurn;
  readonly similarity: number;
  score: number;
}

function byRelevance(left: RecalledTurn, right: RecalledTurn): number {
  return (
    right.score - left.score ||
    right.similarity - left.similarity ||
    left.turn.id.localeCompare(right.turn.id)
  );
}

function fuseTurns(
  vectorHits: readonly ConversationTurnCandidate[],
  lexicalHits: readonly ConversationTurnCandidate[],
  floor: number,
  keywordWeight: number,
): readonly RecalledTurn[] {
  const strongestKeyword = Math.max(0, ...lexicalHits.map(({ signal }) => signal));
  const keyword = new Map(
    lexicalHits.map(({ turn, signal }) => [
      turn.id,
      strongestKeyword > 0 ? Math.max(0, signal) / strongestKeyword : 0,
    ]),
  );
  const fused = new Map<string, RecalledTurn>();
  for (const { turn, signal } of vectorHits)
    if (signal + keywordWeight * (keyword.get(turn.id) ?? 0) >= floor)
      fused.set(turn.id, { turn, similarity: signal, score: 0 });
  for (const list of [vectorHits, lexicalHits])
    list
      .filter(({ turn }) => fused.has(turn.id))
      .forEach(({ turn }, rank) => {
        const current = fused.get(turn.id);
        if (current) current.score += 1 / (RRF_K + rank + 1);
      });
  return [...fused.values()];
}

function lineCharacters(lines: readonly ConversationLine[]): number {
  return lines.reduce((sum, line) => sum + [...line.text].length, 0);
}

function joined(lines: readonly ConversationLine[]): string {
  return lines.map((line) => line.text).join("\n");
}

export class ConversationTurnService {
  readonly #options: ConversationTurnServiceOptions;

  constructor(options: ConversationTurnServiceOptions) {
    this.#options = options;
  }

  async #lines(
    ownerId: OwnerId,
    agentId: AgentId,
    messages: readonly ProductThreadMessage[],
    strict = false,
  ): Promise<ConversationLine[]> {
    const wanted = messages.filter(
      (message) =>
        message.role !== "system" &&
        message.status === "committed" &&
        isModelVisible(message.dataClassification),
    );
    const lines: ConversationLine[] = [];
    for (let start = 0; start < wanted.length; start += TEXTS_PER_READ) {
      const page = wanted.slice(start, start + TEXTS_PER_READ);
      const texts = await this.#options.readTexts({
        ownerId,
        agentId,
        refs: page.map(({ contentRef }) => contentRef),
      });
      page.forEach((message, index) => {
        const read = texts[index];
        if (strict && read?.status === "rejected") throw read.reason;
        const text = read?.status === "fulfilled" ? read.value?.trim() : undefined;
        if (!text || message.role === "system") return;
        lines.push(
          Object.freeze({
            messageId: message.id,
            sequence: message.sequence,
            role: message.role,
            committedAt: message.committedAt,
            dataClassification: message.dataClassification as DataClassification,
            text,
          }),
        );
      });
    }
    return lines;
  }

  async #embed(
    text: string,
    dataClassification: DataClassification,
    within: EmbedWithin,
  ): Promise<{
    readonly model: string;
    readonly dimensions: number;
    readonly vector: Float32Array;
  } | null> {
    const embedder = this.#options.embedder;
    if (
      !embedder ||
      text.length === 0 ||
      !this.#options.embeddableClassifications.includes(dataClassification)
    )
      return null;
    try {
      return {
        model: embedder.model,
        dimensions: embedder.dimensions,
        vector: await within(dataClassification, () =>
          embedder.embedDocument(text.slice(0, MAXIMUM_EMBEDDED_CHARACTERS)),
        ),
      };
    } catch (error) {
      this.#options.onEmbeddingFailure?.(error);
      return null;
    }
  }

  async indexDue(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly limit: number;
    readonly within?: EmbedWithin;
    readonly signal?: AbortSignal;
  }): Promise<number> {
    let indexed = 0;
    const behind = await this.#options.store.listBehind({
      ownerId: input.ownerId,
      agentId: input.agentId,
      limit: Math.min(100, Math.max(1, input.limit)),
    });
    for (const watermark of behind) {
      if (input.signal?.aborted || indexed >= input.limit) break;
      try {
        const { messages, reachedEnd } = await this.#readTurns(
          input.ownerId,
          input.agentId,
          watermark.threadId,
          Math.max(0, watermark.indexedFrom - 1),
        );
        const turns = groupTurns(messages);
        for (const turn of reachedEnd ? turns : turns.slice(0, -1)) {
          if (input.signal?.aborted || indexed >= input.limit) break;
          const first = turn.messages[0];
          const last = turn.messages.at(-1);
          if (!first || !last) continue;
          if (last.sequence <= watermark.indexedThrough && first.sequence !== watermark.indexedFrom)
            continue;
          await this.#index(
            input.ownerId,
            input.agentId,
            watermark.threadId,
            turn,
            input.within ?? direct,
          );
          indexed += 1;
        }
      } catch (error) {
        this.#options.onIndexFailure?.(error);
      }
    }
    return indexed;
  }

  async #readTurns(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
    afterSequence: number,
  ): Promise<{ readonly messages: ProductThreadMessage[]; readonly reachedEnd: boolean }> {
    const messages: ProductThreadMessage[] = [];
    let cursor = afterSequence;
    for (;;) {
      const page = await this.#options.threads.listMessages(
        ownerId,
        agentId,
        threadId,
        cursor,
        MESSAGES_PER_READ,
      );
      messages.push(...page);
      const last = page.at(-1);
      if (!last || page.length < MESSAGES_PER_READ) return { messages, reachedEnd: true };
      if (messages.slice(1).filter((message) => message.role === "owner").length >= 2)
        return { messages, reachedEnd: false };
      cursor = last.sequence;
    }
  }

  async #index(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
    turn: Turn,
    within: EmbedWithin,
  ) {
    const first = turn.messages[0];
    const last = turn.messages.at(-1);
    if (!first || !last) return;
    const lines = await this.#lines(ownerId, agentId, turn.messages, true);
    const text = joined(lines);
    const visible = lines.length > 0;
    const classifications = turn.messages
      .filter((message) => lines.some((line) => line.sequence === message.sequence))
      .map((message) => message.dataClassification as DataClassification);
    const dataClassification: DataClassification = visible
      ? highestClassification("private", classifications)
      : "restricted";
    await this.#options.store.upsert({
      id: `turn:${threadId}:${first.sequence}`,
      ownerId,
      agentId,
      threadId,
      day: localDay(first.committedAt, this.#options.timeZone),
      firstSequence: first.sequence,
      lastSequence: last.sequence,
      dataClassification,
      startedAt: first.committedAt,
      endedAt: last.committedAt,
      indexedAt: this.#options.now(),
      terms: visible ? indexableTerms(text) : [],
      embedding: visible ? await this.#embed(text, dataClassification, within) : null,
    });
  }

  async backfillEmbeddings(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly limit: number;
    readonly within?: EmbedWithin;
  }): Promise<number> {
    const embedder = this.#options.embedder;
    if (!embedder) return 0;
    const turns = await this.#options.store.listUnembedded({
      ownerId: input.ownerId,
      agentId: input.agentId,
      model: embedder.model,
      dimensions: embedder.dimensions,
      classifications: this.#options.embeddableClassifications,
      limit: Math.min(100, Math.max(1, input.limit)),
    });
    let embedded = 0;
    for (const turn of turns) {
      try {
        const lines = await this.#turnLines(turn, true);
        const embedding = await this.#embed(
          joined(lines),
          turn.dataClassification,
          input.within ?? direct,
        );
        if (!embedding) continue;
        await this.#options.store.attachEmbedding({
          turnId: turn.id,
          lastSequence: turn.lastSequence,
          embedding,
        });
        embedded += 1;
      } catch (error) {
        this.#options.onIndexFailure?.(error);
      }
    }
    return embedded;
  }

  turnLines(turn: ConversationTurn): Promise<ConversationLine[]> {
    return this.#turnLines(turn, false);
  }

  async #turnLines(turn: ConversationTurn, strict: boolean): Promise<ConversationLine[]> {
    const messages = await this.#options.threads.listMessages(
      turn.ownerId,
      turn.agentId,
      turn.threadId,
      turn.firstSequence - 1,
      Math.min(MESSAGES_PER_TURN, turn.lastSequence - turn.firstSequence + 1),
    );
    return this.#lines(
      turn.ownerId,
      turn.agentId,
      messages.filter((message) => message.sequence <= turn.lastSequence),
      strict,
    );
  }

  async search(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly query: string;
    readonly from: string | null;
    readonly to: string | null;
    readonly excludeThreadId: ThreadId | null;
    readonly allowedClassifications: readonly RecordedClassification[];
    readonly limit: number;
    readonly within?: EmbedWithin;
  }): Promise<readonly ConversationTurnHit[]> {
    if (input.limit <= 0 || input.query.trim().length === 0) return [];
    const embedder = this.#options.embedder;
    let embedding = null;
    if (embedder && this.#options.embeddableClassifications.includes("private")) {
      try {
        embedding = {
          model: embedder.model,
          dimensions: embedder.dimensions,
          vector: await (input.within ?? direct)("private", () => embedder.embedQuery(input.query)),
        };
      } catch (error) {
        this.#options.onEmbeddingFailure?.(error);
      }
    }
    const result = await this.#options.store.search({
      ownerId: input.ownerId,
      agentId: input.agentId,
      embedding,
      terms: queryTerms(input.query),
      allowedClassifications: input.allowedClassifications.filter(isModelVisible),
      from: input.from,
      to: input.to,
      excludeThreadId: input.excludeThreadId,
      limit: Math.min(500, Math.max(20, input.limit * 2)),
    });
    const fused = new Map<string, { turn: ConversationTurn; score: number }>();
    const close = result.vector.filter(({ signal }) => signal >= this.#options.minimumSimilarity);
    for (const list of [close, result.lexical])
      list.forEach(({ turn }, rank) => {
        const current = fused.get(turn.id) ?? { turn, score: 0 };
        current.score += 1 / (RRF_K + rank + 1);
        fused.set(turn.id, current);
      });
    const ranked = [...fused.values()]
      .sort((left, right) => right.score - left.score || left.turn.id.localeCompare(right.turn.id))
      .slice(0, input.limit);
    const owned = await this.#ownLines(
      input,
      ranked.map(({ turn }) => turn),
      new Map(),
    );
    return ranked.flatMap(({ turn, score }, index) => {
      const lines = owned[index] ?? [];
      return lines.length > 0 ? [Object.freeze({ turn, lines: Object.freeze(lines), score })] : [];
    });
  }

  async recall(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly query: string;
    readonly excludeThreadId: ThreadId | null;
    readonly excludeEndedFrom?: string | null;
    readonly allowedClassifications: readonly RecordedClassification[];
    readonly maximumCharacters: number;
    readonly relevance?: RelevanceTuning;
    readonly within?: EmbedWithin;
  }): Promise<readonly ConversationTurnHit[]> {
    const embedder = this.#options.embedder;
    if (
      !embedder ||
      input.maximumCharacters <= 0 ||
      input.query.trim().length === 0 ||
      !this.#options.embeddableClassifications.includes("private")
    )
      return [];
    const keptSince =
      input.excludeEndedFrom == null ? Number.NaN : Date.parse(input.excludeEndedFrom);
    const excludeWholeThread = Number.isNaN(keptSince);
    const shown = ({ turn }: { readonly turn: ConversationTurn }) =>
      excludeWholeThread ||
      turn.threadId !== input.excludeThreadId ||
      Date.parse(turn.endedAt) < keptSince;
    const tuning = input.relevance ?? DEFAULT_RELEVANCE_TUNING;
    const parts: { query: string; vector: Float32Array }[] = [];
    let failure: { readonly error: unknown } | undefined;
    for (const query of queryParts(input.query, this.#options.queryChunkChars))
      try {
        const vector = await (input.within ?? direct)("private", () => embedder.embedQuery(query));
        parts.push({ query, vector });
      } catch (error) {
        failure ??= { error };
      }
    if (failure) this.#options.onEmbeddingFailure?.(failure.error);
    const best = new Map<string, RecalledTurn>();
    for (const { query, vector } of parts) {
      const result = await this.#options.store.search({
        ownerId: input.ownerId,
        agentId: input.agentId,
        embedding: { model: embedder.model, dimensions: embedder.dimensions, vector },
        terms: queryTerms(query),
        allowedClassifications: input.allowedClassifications.filter(isModelVisible),
        from: null,
        to: null,
        excludeThreadId: excludeWholeThread ? input.excludeThreadId : null,
        limit: STORE_SEARCH_LIMIT,
      });
      const fused = fuseTurns(
        result.vector.filter(shown),
        result.lexical.filter(shown),
        this.#options.minimumSimilarity - tuning.cutoffMargin,
        tuning.keywordWeight,
      );
      for (const found of fused) {
        const held = best.get(found.turn.id);
        if (!held || byRelevance(found, held) < 0) best.set(found.turn.id, found);
      }
    }
    const known = new Map<string, ConversationLine | null>();
    const matched: { turn: ConversationTurn; own: readonly ConversationLine[]; score: number }[] =
      [];
    const ranked = [...best.values()].sort(byRelevance);
    let used = 0;
    for (
      let start = 0;
      start < ranked.length && used < input.maximumCharacters;
      start += TURNS_PER_READ
    ) {
      const page = ranked.slice(start, start + TURNS_PER_READ);
      const owned = await this.#ownLines(
        input,
        page.map(({ turn }) => turn),
        known,
      );
      for (const [index, { turn, score }] of page.entries()) {
        if (used >= input.maximumCharacters) break;
        const own = owned[index] ?? [];
        if (own.length === 0) continue;
        matched.push({ turn, own, score });
        used += lineCharacters(own);
      }
    }
    const neighbours = await this.#neighbours(
      input,
      matched.map(({ turn }) => turn),
      known,
    );
    const allowed = new Set(input.allowedClassifications.filter(isModelVisible));
    const hits: ConversationTurnHit[] = [];
    for (const [index, { turn, own, score }] of matched.entries()) {
      const around = (line: ConversationLine) =>
        allowed.has(line.dataClassification) &&
        (excludeWholeThread ||
          turn.threadId !== input.excludeThreadId ||
          Date.parse(line.committedAt) < keptSince);
      const { before, after } = neighbours[index] ?? { before: [], after: [] };
      hits.push(
        Object.freeze({
          turn,
          lines: Object.freeze(own),
          score,
          before: Object.freeze(before.filter(around)),
          after: Object.freeze(after.filter(around)),
        }),
      );
    }
    return hits;
  }

  async #ownLines(
    scope: Scope,
    turns: readonly ConversationTurn[],
    known: Map<string, ConversationLine | null>,
  ): Promise<readonly (readonly ConversationLine[])[]> {
    const spans = await this.#spans(
      scope,
      turns.map((turn) => ({
        threadId: turn.threadId,
        afterSequence: turn.firstSequence - 1,
        limit: Math.min(MESSAGES_PER_TURN, turn.lastSequence - turn.firstSequence + 1),
      })),
    );
    return this.#linesOfGroups(
      scope,
      turns.map((turn, index) =>
        (spans[index] ?? []).filter((message) => message.sequence <= turn.lastSequence),
      ),
      known,
    );
  }

  async #neighbours(
    scope: Scope,
    turns: readonly ConversationTurn[],
    known: Map<string, ConversationLine | null>,
  ): Promise<
    readonly {
      readonly before: readonly ConversationLine[];
      readonly after: readonly ConversationLine[];
    }[]
  > {
    const spans = await this.#spans(
      scope,
      turns.flatMap(({ threadId, firstSequence, lastSequence }) => {
        const from = Math.max(0, firstSequence - 1 - NEIGHBOUR_MESSAGES);
        return [
          { threadId, afterSequence: from, limit: Math.max(1, firstSequence - 1 - from) },
          { threadId, afterSequence: lastSequence, limit: NEIGHBOUR_MESSAGES },
        ];
      }),
    );
    const groups = turns.flatMap((turn, index) => {
      const earlier = (spans[index * 2] ?? []).filter(
        (message) => message.sequence < turn.firstSequence,
      );
      const start = earlier.findLastIndex((message) => message.role === "owner");
      const later = spans[index * 2 + 1] ?? [];
      return [
        earlier.slice(Math.max(0, start)),
        later[0]?.role === "owner" ? (groupTurns(later)[0]?.messages ?? []) : [],
      ];
    });
    const lines = await this.#linesOfGroups(scope, groups, known);
    return turns.map((_turn, index) => ({
      before: lines[index * 2] ?? [],
      after: lines[index * 2 + 1] ?? [],
    }));
  }

  async #spans(
    { ownerId, agentId }: Scope,
    spans: ThreadMessageSpansQuery["spans"],
  ): Promise<readonly (readonly ProductThreadMessage[])[]> {
    const found: (readonly ProductThreadMessage[])[] = [];
    for (let start = 0; start < spans.length; start += SPANS_PER_READ)
      found.push(
        ...(await this.#options.threads.listMessageSpans({
          ownerId,
          agentId,
          spans: spans.slice(start, start + SPANS_PER_READ),
        })),
      );
    return found;
  }

  async #linesOfGroups(
    { ownerId, agentId }: Scope,
    groups: readonly (readonly ProductThreadMessage[])[],
    known: Map<string, ConversationLine | null>,
  ): Promise<readonly (readonly ConversationLine[])[]> {
    const unread = new Map(
      groups
        .flat()
        .filter(({ id }) => !known.has(id))
        .map((message) => [message.id, message]),
    );
    for (const id of unread.keys()) known.set(id, null);
    for (const line of await this.#lines(ownerId, agentId, [...unread.values()]))
      known.set(line.messageId, line);
    return groups.map((messages) => messages.flatMap(({ id }) => known.get(id) ?? []));
  }

  async window(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly threadId: ThreadId;
    readonly fromSequence: number;
    readonly direction: "later" | "earlier";
    readonly maximumCharacters: number;
  }): Promise<ConversationWindow | undefined> {
    const thread = await this.#options.threads.read(input.ownerId, input.agentId, input.threadId);
    if (!thread || (thread.status !== "active" && thread.status !== "archived")) return undefined;
    if (thread.origin === "think") return undefined;
    const start =
      input.direction === "later"
        ? input.fromSequence
        : Math.max(1, input.fromSequence - MESSAGES_PER_READ + 1);
    const messages = (
      await this.#options.threads.listMessages(
        input.ownerId,
        input.agentId,
        input.threadId,
        start - 1,
        MESSAGES_PER_READ,
      )
    ).filter((message) =>
      input.direction === "later"
        ? message.sequence >= input.fromSequence
        : message.sequence <= input.fromSequence,
    );
    const ordered = input.direction === "later" ? messages : [...messages].reverse();
    const taken: ConversationLine[] = [];
    let used = 0;
    let stoppedAt: number | null = null;
    for (const line of await this.#lines(input.ownerId, input.agentId, ordered)) {
      if (taken.length > 0 && used + line.text.length > input.maximumCharacters) {
        stoppedAt = line.sequence;
        break;
      }
      taken.push(line);
      used += line.text.length;
    }
    const lines = input.direction === "later" ? taken : taken.reverse();
    const firstLine = lines[0];
    const lastLine = lines.at(-1);
    const reachedStart = input.direction === "earlier" ? stoppedAt === null && start === 1 : false;
    return Object.freeze({
      threadId: input.threadId,
      lines: Object.freeze(lines),
      earlierFrom:
        firstLine && firstLine.sequence > 1 && !reachedStart ? firstLine.sequence - 1 : null,
      laterFrom:
        lastLine &&
        (input.direction === "earlier" ||
          stoppedAt !== null ||
          messages.length >= MESSAGES_PER_READ)
          ? lastLine.sequence + 1
          : null,
    });
  }
}
