import {
  ApplicationPortError,
  CHAT_DELETION_ERROR_CODES,
  type ChatDeletionStorePort,
  type ClockPort,
  modelVisibleClassifications,
  PORT_ERROR_CODES,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import type { ConversationTurnService } from "@himawari-agent/memory-engine";
import { CHAT_MENTIONS } from "@himawari-agent/prompt-catalog";
import { jsonAnswer, judgeWithModel } from "./auxiliary-judgment.js";
import type { BudgetedModel } from "./budgeted-model.js";
import { looksLikeCredential } from "./production-memory-classification.js";
import type { ProductionMemorySearchOptions } from "./production-memory-search.js";

type ProductThreadMessage = Awaited<ReturnType<ThreadRepositoryPort["listMessages"]>>[number];
type ThreadId = ProductThreadMessage["threadId"];

const HITS_PER_ROUND = 20;
const ROUND_CHARACTERS = 2_000;
const DELETED_CHARACTERS = 12_000;
const BATCH_CHARACTERS = 12_000;
const MESSAGES_PER_READ = 500;
const OUTPUT_TOKENS_BASE = 300;
const OUTPUT_TOKENS_PER_ROUND = 120;
const EXCERPT_CHARACTERS = 80;
const RESPONSE_INVALID = "CHAT_MENTIONS_RESPONSE_INVALID";

export interface ChatMention {
  readonly threadId: string;
  readonly messageIds: readonly string[];
  readonly saidAt: string;
  readonly quote: string;
}

export interface ProductionChatMentionsOptions {
  readonly configuration: Pick<ProductThreadMessage, "ownerId" | "agentId">;
  readonly store: Pick<ChatDeletionStorePort, "evidence">;
  readonly threads: Pick<ThreadRepositoryPort, "listMessages">;
  readonly turns: Pick<ConversationTurnService, "search">;
  readonly readText: (ref: string) => Promise<string | undefined>;
  readonly model: Pick<BudgetedModel, "ask">;
  readonly embedOutsideRun: ProductionMemorySearchOptions["embedOutsideRun"];
  readonly requestTimeoutMs: number;
  readonly newId: () => string;
  readonly clock: ClockPort;
}

interface LaterRound {
  readonly id: string;
  readonly text: string;
}

interface FoundRound extends LaterRound {
  readonly threadId: string;
  readonly messageIds: readonly string[];
  readonly saidAt: string;
}

export function chatMentionsPrompt(
  deleted: readonly string[],
  later: readonly LaterRound[],
): string {
  return [CHAT_MENTIONS.text, JSON.stringify({ deleted, later })].join("\n");
}

export function parseChatMentions(
  output: string,
  later: readonly LaterRound[],
): ReadonlyMap<string, string> {
  const answer = jsonAnswer(output, RESPONSE_INVALID) as { readonly mentions?: unknown };
  if (!Array.isArray(answer.mentions)) throw new Error(RESPONSE_INVALID);
  const texts = new Map(later.map(({ id, text }) => [id, text]));
  const found = new Map<string, string>();
  for (const mention of answer.mentions) {
    if (typeof mention !== "object" || mention === null) continue;
    const { id, quote } = mention as Record<string, unknown>;
    const text = typeof id === "string" ? texts.get(id) : undefined;
    if (typeof id !== "string" || text === undefined || found.has(id)) continue;
    const said = typeof quote === "string" ? quote.trim() : "";
    found.set(id, excerpt(said !== "" && text.includes(said) ? said : text));
  }
  return found;
}

function excerpt(text: string): string {
  const characters = [...text.replaceAll(/\s+/gu, " ").trim()];
  return characters.length <= EXCERPT_CHARACTERS
    ? characters.join("")
    : `${characters.slice(0, EXCERPT_CHARACTERS).join("")}…`;
}

function clipped(text: string, maximum: number): string {
  const characters = [...text];
  return characters.length <= maximum ? text : characters.slice(0, maximum).join("");
}

export class ProductionChatMentions {
  readonly #options: ProductionChatMentionsOptions;

  constructor(options: ProductionChatMentionsOptions) {
    this.#options = options;
  }

  async find(threadId: string, messageIds: readonly string[]): Promise<readonly ChatMention[]> {
    const { ownerId, agentId } = this.#options.configuration;
    const { scope } = await this.#options.store.evidence({ ownerId, agentId, messageIds });
    if (scope.threadId !== threadId)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_FOUND,
        CHAT_DELETION_ERROR_CODES.NOT_FOUND,
      );
    const removed = new Set(scope.messageIds);
    const places = [{ threadId: scope.threadId, sequences: scope.sequences }, ...scope.elsewhere];
    const deleted: ProductThreadMessage[] = [];
    for (const place of places)
      for (const message of await this.#messages(
        place.threadId as ThreadId,
        Math.min(...place.sequences),
        Math.max(...place.sequences),
      ))
        if (removed.has(message.id)) deleted.push(message);
    const said: string[] = [];
    for (const round of byRound(deleted)) {
      const text = clipped(await this.#text(round), ROUND_CHARACTERS);
      if (text !== "") said.push(text);
    }
    if (said.length === 0) return [];
    const from = deleted.map(({ committedAt }) => committedAt).reduce((a, b) => (a < b ? a : b));
    const later = await this.#later(said, from, removed);
    const found: ChatMention[] = [];
    const invocation = this.#options.newId();
    for (const [index, batch] of batches(later).entries()) {
      const quotes = await judgeWithModel({
        ask: (attempt) =>
          this.#options.model.ask(
            chatMentionsPrompt(
              within(said, DELETED_CHARACTERS),
              batch.map(({ id, text }) => ({ id, text })),
            ),
            OUTPUT_TOKENS_BASE + batch.length * OUTPUT_TOKENS_PER_ROUND,
            `${invocation}:${index}:${attempt}`,
          ),
        parse: (output) => parseChatMentions(output, batch),
      });
      for (const { id, threadId, messageIds, saidAt } of batch) {
        const quote = quotes.get(id);
        if (quote !== undefined) found.push({ threadId, messageIds, saidAt, quote });
      }
    }
    return found.sort((left, right) => (left.saidAt < right.saidAt ? -1 : 1));
  }

  async #later(
    said: readonly string[],
    from: string,
    removed: ReadonlySet<string>,
  ): Promise<readonly FoundRound[]> {
    const { configuration, turns } = this.#options;
    const rounds = new Map<string, FoundRound>();
    for (const query of said)
      for (const { turn } of await turns.search({
        ...configuration,
        query,
        from,
        to: null,
        excludeThreadId: null,
        allowedClassifications: modelVisibleClassifications(),
        limit: HITS_PER_ROUND,
        within: (_classification, operation) => this.#embed(operation),
      }))
        for (const messages of byRound(
          await this.#messages(turn.threadId, turn.firstSequence, turn.lastSequence),
        )) {
          const [first] = messages;
          if (first === undefined || removed.has(first.id) || rounds.has(first.id)) continue;
          const text = clipped(await this.#text(messages), ROUND_CHARACTERS);
          if (text === "") continue;
          rounds.set(first.id, {
            id: String(rounds.size + 1),
            text,
            threadId: first.threadId,
            messageIds: [first.id],
            saidAt: first.committedAt,
          });
        }
    return [...rounds.values()];
  }

  #embed<T>(operation: () => Promise<T>): Promise<T> {
    const { clock, embedOutsideRun, requestTimeoutMs } = this.#options;
    return embedOutsideRun(
      {
        deadlineAt: new Date(Date.parse(clock.now()) + requestTimeoutMs).toISOString(),
        signal: AbortSignal.timeout(requestTimeoutMs),
        costMicros: 0,
      },
      operation,
    );
  }

  async #messages(
    threadId: ThreadId,
    first: number,
    last: number,
  ): Promise<readonly ProductThreadMessage[]> {
    const { ownerId, agentId } = this.#options.configuration;
    const messages: ProductThreadMessage[] = [];
    for (let after = first - 1; after < last; ) {
      const page = await this.#options.threads.listMessages(
        ownerId,
        agentId,
        threadId,
        after,
        Math.min(MESSAGES_PER_READ, last - after),
      );
      messages.push(...page.filter(({ sequence }) => sequence <= last));
      const end = page.at(-1);
      if (end === undefined) break;
      after = end.sequence;
    }
    return messages;
  }

  async #text(messages: readonly ProductThreadMessage[]): Promise<string> {
    const lines: string[] = [];
    for (const { role, internal, contentRef, dataClassification } of messages) {
      if (role === "system" || internal) continue;
      if (!modelVisibleClassifications().includes(dataClassification)) continue;
      const text = (await this.#options.readText(contentRef)) ?? "";
      lines.push(...text.split(/\r?\n/u).filter((line) => !looksLikeCredential(line)));
    }
    return lines.join("\n").trim();
  }
}

function byRound(messages: readonly ProductThreadMessage[]): readonly ProductThreadMessage[][] {
  const rounds = new Map<string, ProductThreadMessage[]>();
  for (const message of messages) {
    const round = message.runId ?? message.id;
    rounds.set(round, [...(rounds.get(round) ?? []), message]);
  }
  return [...rounds.values()];
}

function within(texts: readonly string[], maximum: number): readonly string[] {
  let left = maximum;
  return texts.filter((text) => {
    left -= [...text].length;
    return left >= 0;
  });
}

function batches(rounds: readonly FoundRound[]): readonly (readonly FoundRound[])[] {
  const all: FoundRound[][] = [];
  let size = Number.POSITIVE_INFINITY;
  for (const round of rounds) {
    const length = [...round.text].length;
    if (size + length > BATCH_CHARACTERS) {
      all.push([]);
      size = 0;
    }
    all.at(-1)?.push(round);
    size += length;
  }
  return all;
}
