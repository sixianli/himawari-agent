import { createHash } from "node:crypto";
import type { OwnerTimeZoneReader } from "@himawari-agent/application";
import {
  type ContextConversationRecall,
  type ContextConversationRecallPort,
  type ContextConversationRecallRequest,
  type FoundConversations,
  modelVisibleClassifications,
  type PayloadProtectorPort,
  type PayloadStorePort,
} from "@himawari-agent/application";
import { sameClassification } from "@himawari-agent/application/runtime-port";
import {
  type ConversationLine,
  type ConversationTurnHit,
  type ConversationTurnService,
  conversationRecallText,
  type EmbedWithin,
  localDay,
  RECALL_CANDIDATES,
} from "@himawari-agent/memory-engine";
import type { MailEmbeddingContext, RunEmbeddingContext } from "./production-run-memory.js";

export const CONVERSATION_RECALL_EMBEDDING_SLOT = "context-conversation-recall:v1";

export interface ProductionConversationRecallOptions {
  readonly turns: Pick<ConversationTurnService, "candidates" | "withNeighbours">;
  readonly payloads: Pick<PayloadStorePort, "get" | "put">;
  readonly protector: PayloadProtectorPort;
  readonly embedWithin: <T>(
    context: RunEmbeddingContext,
    operation: () => Promise<T>,
  ) => Promise<T>;
  readonly embedOutsideRun?: <T>(
    context: MailEmbeddingContext,
    operation: () => Promise<T>,
  ) => Promise<T>;
  readonly maximumTokens: number;
  readonly providerRequestMs: number;
  readonly timeZone: OwnerTimeZoneReader;
  readonly now: () => string;
  readonly onFailure?: (error: unknown) => void;
}

function spokenLine({ role, text }: ConversationLine) {
  return { from: role === "owner" ? ("user" as const) : ("himawari" as const), text };
}

export class ProductionConversationRecall implements ContextConversationRecallPort {
  readonly #options: ProductionConversationRecallOptions;

  constructor(options: ProductionConversationRecallOptions) {
    this.#options = options;
  }

  async find(request: ContextConversationRecallRequest): Promise<FoundConversations | undefined> {
    const within = this.#embedding(request);
    if (!within) return undefined;
    const reachable = {
      ownerId: request.ownerId,
      agentId: request.agentId,
      excludeThreadId: request.threadId,
      excludeEndedFrom: request.threadInContextSince,
      allowedClassifications: modelVisibleClassifications(),
    };
    const found = await this.#orNothing(request, async () => {
      const query = request.queryText ?? (await this.#text(request));
      if (!query?.trim()) return { hits: [], complete: true };
      return this.#options.turns.candidates({
        ...reachable,
        query,
        limit: RECALL_CANDIDATES,
        within,
      });
    });
    const hits = found?.hits ?? [];
    return Object.freeze({
      turns: hits.map(({ turn, lines }) => ({
        id: turn.id,
        day: localDay(turn.startedAt, this.#options.timeZone),
        lines: lines.map(spokenLine),
      })),
      complete: found?.complete ?? false,
      attach: (needed: ReadonlySet<string>, complete: boolean) =>
        this.#orNothing(request, async () => {
          const chosen = hits.filter(({ turn }) => needed.has(turn.id));
          return this.#shown(
            request,
            await this.#options.turns.withNeighbours(chosen, reachable),
            complete,
          );
        }),
    });
  }

  async #orNothing<T>(
    request: ContextConversationRecallRequest,
    work: () => Promise<T>,
  ): Promise<T | undefined> {
    try {
      const done = await work();
      request.signal?.throwIfAborted();
      return done;
    } catch (error) {
      if (request.signal?.aborted) throw error;
      this.#options.onFailure?.(error);
      return undefined;
    }
  }

  #embedding(request: ContextConversationRecallRequest): EmbedWithin | undefined {
    const { executionLease, signal, dataClassification } = request;
    const { embedOutsideRun } = this.#options;
    const deadlineAt =
      request.deadlineAt ??
      new Date(Date.parse(this.#options.now()) + this.#options.providerRequestMs).toISOString();
    if (!executionLease)
      return signal && embedOutsideRun
        ? (_classification, operation) =>
            embedOutsideRun({ deadlineAt, signal, dataClassification, costMicros: 0 }, operation)
        : undefined;
    return (_classification, operation) =>
      this.#options.embedWithin(
        {
          ownerId: request.ownerId,
          agentId: request.agentId,
          runId: request.runId,
          executionLease,
          deadlineAt,
          dataClassification: request.dataClassification,
          ...(request.signal ? { signal: request.signal } : {}),
          slot: CONVERSATION_RECALL_EMBEDDING_SLOT,
          skipWhenSlow: true,
        },
        operation,
      );
  }

  async #shown(
    request: ContextConversationRecallRequest,
    hits: readonly ConversationTurnHit[],
    complete: boolean,
  ): Promise<ContextConversationRecall | undefined> {
    const shown = conversationRecallText(hits, {
      maximumTokens: this.#options.maximumTokens,
      timeZone: this.#options.timeZone,
      unfinished: !complete,
    });
    if (!shown) return undefined;
    const digest = createHash("sha256")
      .update(
        JSON.stringify([
          "conversation-recall",
          request.ownerId,
          request.agentId,
          shown.dataClassification,
          shown.text,
        ]),
      )
      .digest("hex");
    const payloadRef = `conversation-recall:${digest}`;
    if (!(await this.#options.payloads.get(payloadRef)))
      await this.#options.payloads.put(
        await this.#options.protector.protect({
          ownerId: request.ownerId,
          agentId: request.agentId,
          ref: payloadRef,
          contentType: "text/plain",
          dataClassification: shown.dataClassification,
          plaintext: new TextEncoder().encode(shown.text),
          createdAt: this.#options.now(),
        }),
      );
    return Object.freeze({
      payloadRef,
      dataClassification: shown.dataClassification,
      turns: shown.turns,
    });
  }

  async #text(request: ContextConversationRecallRequest): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(request.queryRef);
    if (
      !payload ||
      !payload.contentType.startsWith("text/") ||
      !sameClassification(payload.dataClassification, request.dataClassification)
    )
      return undefined;
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await this.#options.protector.unprotect({
        ownerId: request.ownerId,
        agentId: request.agentId,
        payload,
      }),
    );
  }
}
