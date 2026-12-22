import {
  ApplicationPortError,
  type ChatDeletionScope,
  type ChatDeletionStorePort,
  type ClockPort,
  type OwnerTimeZoneReader,
  PORT_ERROR_CODES,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import { TOOL_CHAT_DELETION_OFFER } from "@himawari-agent/prompt-catalog";
import type { ChosenRounds, ProductionChatDays } from "./production-chat-days.js";
import type { ProductionMessageOptions } from "./production-message-options.js";

export const CHAT_DELETION_OFFER_CAPABILITY_REF = "owner.chat.deletion.offer";

type ThreadId = Parameters<ThreadRepositoryPort["listMessages"]>[2];

export class ChatDeletionOfferInputError extends Error {
  readonly code:
    | "CHAT_DELETION_OFFER_INPUT_INVALID"
    | "CHAT_DELETION_OFFER_NOT_FOUND"
    | "CHAT_DELETION_OFFER_NOT_AVAILABLE";

  constructor(code: ChatDeletionOfferInputError["code"]) {
    super(code);
    this.name = "ChatDeletionOfferInputError";
    this.code = code;
  }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

export function chatDeletionOfferDescriptor(): RuntimeToolDescriptor {
  return {
    name: "chat_deletion_offer",
    capabilityRef: CHAT_DELETION_OFFER_CAPABILITY_REF,
    capabilityHandleRef: null,
    description: TOOL_CHAT_DELETION_OFFER.text,
    parameters: {
      type: "object",
      properties: {
        rounds: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              conversationId: { type: "string", minLength: 1, maxLength: 200 },
              sequence: { type: "integer", minimum: 1 },
            },
            required: ["conversationId", "sequence"],
            additionalProperties: false,
          },
        },
        days: {
          type: "array",
          minItems: 1,
          items: { type: "string", pattern: DAY.source },
        },
      },
      additionalProperties: false,
    },
  };
}

interface RoundPlace {
  readonly conversationId: string;
  readonly sequence: number;
}

function onlyKeys(value: object, allowed: readonly string[]): boolean {
  return Object.keys(value).every((name) => allowed.includes(name));
}

function roundPlace(value: unknown): RoundPlace {
  const { conversationId, sequence } = (value ?? {}) as Partial<RoundPlace>;
  if (
    typeof value !== "object" ||
    value === null ||
    !onlyKeys(value, ["conversationId", "sequence"]) ||
    typeof conversationId !== "string" ||
    conversationId.trim() === "" ||
    typeof sequence !== "number" ||
    !Number.isSafeInteger(sequence) ||
    sequence < 1
  )
    throw new ChatDeletionOfferInputError("CHAT_DELETION_OFFER_INPUT_INVALID");
  return { conversationId, sequence };
}

function day(value: unknown): string {
  if (typeof value !== "string" || !DAY.test(value))
    throw new ChatDeletionOfferInputError("CHAT_DELETION_OFFER_INPUT_INVALID");
  return value;
}

function listed<Item>(value: unknown, read: (item: unknown) => Item): readonly Item[] {
  if (value === undefined) return [];
  if (!Array.isArray(value))
    throw new ChatDeletionOfferInputError("CHAT_DELETION_OFFER_INPUT_INVALID");
  return value.map(read);
}

export interface ProductionChatDeletionOfferOptions {
  readonly configuration: ChatDeletionScope;
  readonly threads: Pick<ThreadRepositoryPort, "listMessages">;
  readonly store: Pick<ChatDeletionStorePort, "evidence">;
  readonly days: Pick<ProductionChatDays, "chosen">;
  readonly buttons: Pick<ProductionMessageOptions, "offerLaunch">;
  readonly timeZone: Pick<OwnerTimeZoneReader, "current">;
  readonly clock: ClockPort;
}

export class ProductionChatDeletionOffer {
  readonly #options: ProductionChatDeletionOfferOptions;

  constructor(options: ProductionChatDeletionOfferOptions) {
    this.#options = options;
  }

  async run(invocation: RuntimeToolInvocation): Promise<{ shown: true; rounds: number }> {
    const args = invocation.arguments;
    const places = listed(args["rounds"], roundPlace);
    const dates = [...new Set(listed(args["days"], day))].sort();
    if (!onlyKeys(args, ["rounds", "days"]) || places.length + dates.length === 0)
      throw new ChatDeletionOfferInputError("CHAT_DELETION_OFFER_INPUT_INVALID");
    const messageIds = [...new Set(await Promise.all(places.map((place) => this.#message(place))))];
    const chats = new Set(places.map(({ conversationId }) => conversationId));
    const [onlyChat] = chats;
    const selection: ChosenRounds = {
      threadId: dates.length === 0 && chats.size === 1 && onlyChat ? onlyChat : null,
      messageIds,
      days:
        dates.length === 0
          ? null
          : {
              dates,
              timeZone: this.#options.timeZone.current(),
              until: this.#options.clock.now(),
            },
    };
    const rounds = await this.#count(selection);
    if (!(await this.#options.buttons.offerLaunch(invocation, "delete_chats", selection)))
      throw new ChatDeletionOfferInputError("CHAT_DELETION_OFFER_NOT_AVAILABLE");
    return { shown: true, rounds };
  }

  async #message({ conversationId, sequence }: RoundPlace): Promise<string> {
    const { ownerId, agentId } = this.#options.configuration;
    const [message] = await this.#options.threads.listMessages(
      ownerId,
      agentId,
      conversationId as ThreadId,
      sequence - 1,
      1,
    );
    if (message?.sequence !== sequence)
      throw new ChatDeletionOfferInputError("CHAT_DELETION_OFFER_NOT_FOUND");
    return message.id;
  }

  async #count(selection: ChosenRounds): Promise<number> {
    try {
      const { scope } = await this.#options.store.evidence({
        ...this.#options.configuration,
        messageIds: await this.#options.days.chosen(selection),
      });
      return scope.roundCount;
    } catch (error) {
      if (error instanceof ApplicationPortError && error.code === PORT_ERROR_CODES.NOT_FOUND)
        throw new ChatDeletionOfferInputError("CHAT_DELETION_OFFER_NOT_FOUND");
      throw error;
    }
  }
}
