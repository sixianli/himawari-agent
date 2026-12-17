import { createHash } from "node:crypto";
import {
  type ClockPort,
  type MissedRecordStorePort,
  type OwnerTimeZoneReader,
  ownerLocalDay,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ProductMemoryStatePort,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import {
  MISSED_BOARD_HEADER,
  MISSED_BOARD_LINE,
  renderPrompt,
  TOOL_MISSED_RECORD,
} from "@himawari-agent/prompt-catalog";

export const MISSED_RECORD_TOOL = "missed_record";
export const MISSED_RECORD_CAPABILITY_REF = "owner.missed";
const WHAT_LIMIT = 1000;
const WHEN_LIMIT = 200;
const SOURCES_LIMIT = 20;
const BOARD_READ = 10;
const BOARD_CHARACTERS = 3000;
const BOARD_WHAT_LIMIT = 300;
const ARGUMENTS = ["what", "owner_messages", "memories", "should_have_said"];

type Read = Parameters<ThreadRepositoryPort["readCommittedMessagesByIds"]>[0];
type Scope = Parameters<MissedRecordStorePort["latest"]>[0];
type MemoryNumberInput = Parameters<ProductMemoryStatePort["byNumber"]>[0];

interface StoredMissed {
  readonly what: string;
  readonly quotes: readonly string[];
  readonly memories: readonly number[];
  readonly shouldHaveSaid: string;
}

export class MissedRecordInputError extends Error {
  readonly code = "MISSED_RECORD_INPUT_INVALID";

  constructor() {
    super("MISSED_RECORD_INPUT_INVALID");
    this.name = "MissedRecordInputError";
  }
}

export function missedRecordDescriptor(): RuntimeToolDescriptor {
  return {
    name: MISSED_RECORD_TOOL,
    capabilityRef: MISSED_RECORD_CAPABILITY_REF,
    capabilityHandleRef: null,
    description: TOOL_MISSED_RECORD.text,
    parameters: {
      type: "object",
      properties: {
        what: { type: "string", minLength: 1, maxLength: WHAT_LIMIT },
        owner_messages: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 256 },
          maxItems: SOURCES_LIMIT,
          uniqueItems: true,
        },
        memories: {
          type: "array",
          items: { type: "integer", minimum: 1 },
          maxItems: SOURCES_LIMIT,
          uniqueItems: true,
        },
        should_have_said: { type: "string", minLength: 1, maxLength: WHEN_LIMIT },
      },
      required: ["what", "should_have_said"],
      additionalProperties: false,
    },
  };
}

export interface ProductionMissedRecordsOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly store: MissedRecordStorePort;
  readonly mainThread: { readonly read: () => Promise<string | undefined> };
  readonly threads: Pick<ThreadRepositoryPort, "readCommittedMessagesByIds">;
  readonly memories: Pick<ProductMemoryStatePort, "byNumber">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly timeZone: OwnerTimeZoneReader;
}

function text(value: unknown, limit: number): string {
  if (typeof value !== "string") throw new MissedRecordInputError();
  const trimmed = value.trim();
  if (trimmed.length === 0 || [...trimmed].length > limit) throw new MissedRecordInputError();
  return trimmed;
}

function list<T>(value: unknown, item: (entry: unknown) => entry is T): readonly T[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > SOURCES_LIMIT ||
    !value.every(item) ||
    new Set(value).size !== value.length
  )
    throw new MissedRecordInputError();
  return value;
}

function clip(value: string, limit: number): string {
  const characters = [...value.replace(/\s+/gu, " ").trim()];
  return characters.length <= limit
    ? characters.join("")
    : `${characters.slice(0, limit - 1).join("")}…`;
}

export class ProductionMissedRecords {
  readonly #options: ProductionMissedRecordsOptions;

  constructor(options: ProductionMissedRecordsOptions) {
    this.#options = options;
  }

  get #scope(): Scope {
    return { ownerId: this.#options.ownerId, agentId: this.#options.agentId } as Scope;
  }

  async run(invocation: RuntimeToolInvocation): Promise<{ readonly value: unknown }> {
    const args = invocation.arguments;
    if (Object.keys(args).some((name) => !ARGUMENTS.includes(name)))
      throw new MissedRecordInputError();
    const what = text(args["what"], WHAT_LIMIT);
    const shouldHaveSaid = text(args["should_have_said"], WHEN_LIMIT);
    const messageIds = list(
      args["owner_messages"],
      (entry): entry is string =>
        typeof entry === "string" && entry.length > 0 && entry.length <= 256,
    );
    const numbers = list(
      args["memories"],
      (entry): entry is number =>
        typeof entry === "number" && Number.isSafeInteger(entry) && entry >= 1,
    );
    if (messageIds.length + numbers.length === 0) throw new MissedRecordInputError();
    const quotes = await this.#quotes(messageIds);
    for (const number of numbers)
      if (
        !(await this.#options.memories.byNumber({
          ...(this.#scope as unknown as Pick<MemoryNumberInput, "ownerId" | "agentId">),
          number,
        }))
      )
        throw new MissedRecordInputError();
    const key = createHash("sha256")
      .update(JSON.stringify([invocation.runId, invocation.toolCallId]))
      .digest("hex")
      .slice(0, 32);
    const recordRef = `missed-record:${key}`;
    const stored: StoredMissed = { what, quotes, memories: [...numbers], shouldHaveSaid };
    await this.#write(recordRef, JSON.stringify(stored));
    const record = await this.#options.store.create({
      ...this.#scope,
      id: `missed:${key}`,
      runId: invocation.runId,
      recordRef,
      quotedMessages: messageIds.length,
      quotedMemories: numbers.length,
      now: this.#options.clock.now(),
    });
    return { value: { recorded: record.id } };
  }

  async #quotes(ids: readonly string[]): Promise<readonly string[]> {
    if (ids.length === 0) return [];
    const main = await this.#options.mainThread.read();
    if (!main) throw new MissedRecordInputError();
    const messages = await this.#options.threads.readCommittedMessagesByIds({
      ...(this.#scope as Pick<Read, "ownerId" | "agentId">),
      threadId: main as Read["threadId"],
      messageIds: ids as Read["messageIds"],
    });
    const owned = messages.filter((message) => message.role === "owner" && !message.internal);
    if (owned.length !== ids.length) throw new MissedRecordInputError();
    const quotes: string[] = [];
    for (const message of [...owned].sort((a, b) => a.sequence - b.sequence)) {
      const said = await this.#text(message.contentRef);
      if (said === undefined) throw new MissedRecordInputError();
      quotes.push(said.replace(/\s+/gu, " ").trim());
    }
    return quotes;
  }

  async board(threadId: string): Promise<string | undefined> {
    const main = await this.#options.mainThread.read();
    if (!main || main !== threadId) return undefined;
    const recent = await this.#options.store.latest({ ...this.#scope, limit: BOARD_READ });
    const lines: string[] = [];
    let used = 0;
    for (const record of recent) {
      const raw = await this.#text(record.recordRef);
      if (raw === undefined) continue;
      const stored = JSON.parse(raw) as StoredMissed;
      const line = renderPrompt(MISSED_BOARD_LINE, {
        date: ownerLocalDay(record.createdAt, this.#options.timeZone.at(record.createdAt)),
        what: clip(stored.what, BOARD_WHAT_LIMIT),
        when: clip(stored.shouldHaveSaid, WHEN_LIMIT),
      });
      if (used + line.length > BOARD_CHARACTERS) break;
      used += line.length;
      lines.push(line);
    }
    return lines.length === 0 ? undefined : [MISSED_BOARD_HEADER.text, ...lines].join("\n");
  }

  async #write(ref: string, value: string): Promise<void> {
    const { payloads, protector, clock } = this.#options;
    if (await payloads.get(ref as never)) return;
    await payloads.put(
      await protector.protect({
        ownerId: this.#options.ownerId as never,
        agentId: this.#options.agentId as never,
        ref,
        contentType: "application/json",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(value),
        createdAt: clock.now(),
      }),
    );
  }

  async #text(ref: string): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref as never);
    if (!payload) return undefined;
    return new TextDecoder("utf-8", { fatal: false }).decode(
      await this.#options.protector.unprotect({
        ownerId: this.#options.ownerId,
        agentId: this.#options.agentId,
        payload,
      } as never),
    );
  }
}
