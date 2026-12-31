import { createHash } from "node:crypto";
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
const SEARCHES_AT_ONCE = 4;
const ANSWER_KEPT_MS = 5 * 60_000;
const RESPONSE_INVALID = "CHAT_MENTIONS_RESPONSE_INVALID";

export interface ChatMention {
  readonly threadId: string;
  readonly messageIds: readonly string[];
  readonly saidAt: string;
  readonly quote: string;
}

export interface ProductionChatMentionsOptions {
  readonly configuration: Pick<ProductThreadMessage, "ownerId" | "agentId">;
  readonly store: Pick<ChatDeletionStorePort, "evidence" | "rounds">;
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

interface SaidRound {
  readonly text: string;
  readonly at: string;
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
  readonly #answers = new Map<string, Promise<readonly ChatMention[]>>();

  constructor(options: ProductionChatMentionsOptions) {
    this.#options = options;
  }

  find(threadId: string | null, messageIds: readonly string[]): Promise<readonly ChatMention[]> {
    const asked = createHash("sha256")
      .update(JSON.stringify([threadId, [...messageIds].sort()]))
      .digest("hex");
    const known = this.#answers.get(asked);
    if (known !== undefined) return known;
    const answer = this.#find(threadId, messageIds);
    this.#answers.set(asked, answer);
    const forget = () => this.#answers.delete(asked);
    answer.then(() => setTimeout(forget, ANSWER_KEPT_MS).unref(), forget);
    return answer;
  }

  async #find(
    threadId: string | null,
    messageIds: readonly string[],
  ): Promise<readonly ChatMention[]> {
    const { ownerId, agentId } = this.#options.configuration;
    const { scope } = await this.#options.store.evidence({ ownerId, agentId, messageIds });
    if (threadId !== null && scope.threadId !== threadId)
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
    const said: SaidRound[] = [];
    for (const round of byRound(deleted)) {
      const text = clipped(await this.#text(round), ROUND_CHARACTERS);
      const [first] = round;
      if (text !== "" && first !== undefined) said.push({ text, at: first.committedAt });
    }
    if (said.length === 0 || !(await this.#anythingAfter(earliest(said), removed))) return [];
    const found = new Map<string, ChatMention>();
    const invocation = this.#options.newId();
    await eachOf(batches(said, DELETED_CHARACTERS), SEARCHES_AT_ONCE, async (gone, group) => {
      const later = batches(await this.#later(gone, removed), BATCH_CHARACTERS);
      for (const [index, batch] of later.entries()) {
        const quotes = await judgeWithModel({
          ask: (attempt) =>
            this.#options.model.ask(
              chatMentionsPrompt(
                gone.map(({ text }) => text),
                batch.map(({ id, text }) => ({ id, text })),
              ),
              OUTPUT_TOKENS_BASE + batch.length * OUTPUT_TOKENS_PER_ROUND,
              `${invocation}:${group}:${index}:${attempt}`,
            ),
          parse: (output) => parseChatMentions(output, batch),
        });
        for (const { id, threadId, messageIds, saidAt } of batch) {
          const quote = quotes.get(id);
          const [first] = messageIds;
          if (quote !== undefined && first !== undefined && !found.has(first))
            found.set(first, { threadId, messageIds, saidAt, quote });
        }
      }
    });
    return [...found.values()].sort((left, right) => (left.saidAt < right.saidAt ? -1 : 1));
  }

  async #anythingAfter(from: string, removed: ReadonlySet<string>): Promise<boolean> {
    const { configuration, clock, store } = this.#options;
    const { ownerId, agentId } = configuration;
    const rounds = await store.rounds({ ownerId, agentId, until: clock.now() });
    return rounds.some(({ messageId, saidAt }) => saidAt >= from && !removed.has(messageId));
  }

  async #later(
    said: readonly SaidRound[],
    removed: ReadonlySet<string>,
  ): Promise<readonly FoundRound[]> {
    const { configuration, turns } = this.#options;
    const rounds = new Map<string, FoundRound>();
    const from = earliest(said);
    for (const { text: query } of said)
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

function earliest(said: readonly SaidRound[]): string {
  return said.map(({ at }) => at).reduce((left, right) => (left < right ? left : right));
}

async function eachOf<T>(
  items: readonly T[],
  atOnce: number,
  work: (item: T, index: number) => Promise<void>,
): Promise<void> {
  const waiting = items.entries();
  await Promise.all(
    Array.from({ length: atOnce }, async () => {
      for (const [index, item] of waiting) await work(item, index);
    }),
  );
}

function batches<T extends { readonly text: string }>(
  rounds: readonly T[],
  maximum: number,
): readonly (readonly T[])[] {
  const all: T[][] = [];
  let size = Number.POSITIVE_INFINITY;
  for (const round of rounds) {
    const length = [...round.text].length;
    if (size + length > maximum) {
      all.push([]);
      size = 0;
    }
    all.at(-1)?.push(round);
    size += length;
  }
  return all;
}
