import { createHash } from "node:crypto";
import {
  type AgentId,
  ApplicationPortError,
  type ClockPort,
  OPEN_OWED_STATUSES,
  type OwedAsk,
  type OwedRequest,
  type OwedStorePort,
  type OwedThing,
  type OwnerId,
  type PayloadProtectorPort,
  type PayloadStorePort,
  PORT_ERROR_CODES,
  type ThreadRepositoryPort,
  tappedOption,
} from "@himawari-agent/application";
import {
  type GatewayV2Command,
  type GatewayV2Query,
  type GatewayV2Snapshot,
  type MessageOwedNoticeV3,
  OWED_REQUEST_TEXT_LIMIT,
} from "@himawari-agent/gateway-contracts";
import type { ProductionMessageOptions } from "./production-message-options.js";
import type { ProductionOwed } from "./production-owed.js";
import type { ProductionToolRecovery } from "./production-tool-recovery.js";

export const PRODUCTION_OWED_OPERATIONS = Object.freeze(["owed.read", "owed.change"] as const);

const OPEN_LIMIT = 500;
const CLOSED_STATUSES = ["done", "dropped", "outdated"] as const;
const RUNS_PER_LOOKUP = 200;

type ProductThreadMessage = Awaited<ReturnType<ThreadRepositoryPort["listMessages"]>>[number];
type ThreadId = ProductThreadMessage["threadId"];
type OwedChange = Extract<GatewayV2Command, { type: "owed.change" }>;

export interface ProductionOwedControlOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly store: Pick<
    OwedStorePort,
    "list" | "requests" | "asks" | "read" | "change" | "restore" | "recordedInRuns"
  >;
  readonly owed: Pick<ProductionOwed, "content">;
  readonly waits: Pick<ProductionToolRecovery, "shown" | "drop">;
  readonly threads: Pick<ThreadRepositoryPort, "readCommittedMessagesByIds">;
  readonly messageOptions: Pick<ProductionMessageOptions, "decorate">;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
}

function clipped(text: string, limit: number): string {
  const characters = [...text];
  return characters.length <= limit ? text : `${characters.slice(0, limit).join("")}…`;
}

function groupedBy<TValue extends { readonly owedId: string }>(
  values: readonly TValue[],
): ReadonlyMap<string, readonly TValue[]> {
  const groups = new Map<string, TValue[]>();
  for (const value of values)
    groups.set(value.owedId, [...(groups.get(value.owedId) ?? []), value]);
  return groups;
}

export class ProductionOwedControl {
  readonly #options: ProductionOwedControlOptions;

  constructor(options: ProductionOwedControlOptions) {
    this.#options = options;
  }

  get #scope(): Parameters<OwedStorePort["readReview"]>[0] {
    return { ownerId: this.#options.ownerId as OwnerId, agentId: this.#options.agentId as AgentId };
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    if (query.type !== "owed.read") throw new Error("OWED_OPERATION_NOT_INSTALLED");
    const { store, owed, clock } = this.#options;
    const [open, closed] = await Promise.all([
      store.list({ ...this.#scope, statuses: OPEN_OWED_STATUSES, limit: OPEN_LIMIT }),
      store.list({ ...this.#scope, statuses: CLOSED_STATUSES, limit: OPEN_LIMIT }),
    ]);
    const things = [...open, ...closed];
    const ids = things.map(({ id }) => id);
    const [requests, asks] = await Promise.all([
      this.#inPages(ids, (page) => store.requests({ ...this.#scope, ids: page })),
      this.#inPages(ids, (page) => store.asks({ ...this.#scope, ids: page })),
    ]);
    const requestsOf = groupedBy(requests);
    const asksOf = groupedBy(asks);
    const items = [];
    for (const thing of things) {
      const content = await owed.content(thing.contentRef);
      if (!content) continue;
      items.push({
        itemId: thing.id,
        status: thing.status,
        ...content,
        requests: await Promise.all(
          (requestsOf.get(thing.id) ?? []).map(async (request) => ({
            messageId: request.messageId,
            threadId: request.threadId,
            saidAt: request.saidAt,
            text: await this.#said(request),
            tapped: tappedOption(request.messageId),
          })),
        ),
        question: await this.#question(thing, asksOf.get(thing.id) ?? []),
        createdAt: thing.createdAt,
        updatedAt: thing.updatedAt,
      });
    }
    return {
      ...query,
      kind: "snapshot",
      type: "owed.snapshot",
      actor: { actorType: "system", actorId: "agent-service" },
      payload: {
        items,
        waits: await this.#options.waits.shown(),
        more: open.length === OPEN_LIMIT || closed.length === OPEN_LIMIT,
        generatedAt: clock.now(),
      },
    } as GatewayV2Snapshot;
  }

  async execute(
    command: GatewayV2Command,
  ): Promise<{ readonly resultRef: string; readonly replayed: boolean }> {
    const { store, clock, ownerId, agentId } = this.#options;
    if (
      command.actor.actorType !== "owner" ||
      command.scope.ownerId !== ownerId ||
      command.scope.agentId !== agentId
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "OWED_OWNER_REQUIRED");
    if (command.type !== "owed.change") throw new Error("OWED_OPERATION_NOT_INSTALLED");
    const { itemId, action } = (command as OwedChange).payload;
    if (action === "drop" && (await this.#options.waits.drop(itemId)))
      return { resultRef: `${itemId}:cancelled`, replayed: false };
    const current = await store.read({ ...this.#scope, id: itemId });
    if (!current)
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "OWED_ITEM_NOT_FOUND");
    const change = {
      ...this.#scope,
      id: itemId,
      changeKey: `page:${createHash("sha256")
        .update((command as OwedChange).idempotencyKey)
        .digest("hex")
        .slice(0, 32)}`,
      now: clock.now(),
    };
    const result =
      action === "restore"
        ? await store.restore(change)
        : OPEN_OWED_STATUSES.includes(current.status as never)
          ? await store.change({
              ...change,
              to: "dropped",
              runId: null,
              contentRef: current.contentRef,
              ownerMessageId: null,
            })
          : ({ outcome: "written", thing: current } as const);
    if (result.outcome !== "written")
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "OWED_ITEM_NOT_CHANGEABLE",
      );
    return { resultRef: `${itemId}:${result.thing.status}`, replayed: false };
  }

  async notices(input: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly messages: readonly ProductThreadMessage[];
  }): Promise<ReadonlyMap<string, readonly MessageOwedNoticeV3[]>> {
    const notices = new Map<string, MessageOwedNoticeV3[]>();
    if (input.ownerId !== this.#options.ownerId || input.agentId !== this.#options.agentId)
      return notices;
    const anchors = new Map<string, string>();
    for (const message of input.messages)
      if (message.role === "agent" && message.runId) anchors.set(message.runId, message.id);
    const runIds = [...anchors.keys()].slice(-RUNS_PER_LOOKUP);
    if (runIds.length === 0) return notices;
    for (const recorded of await this.#options.store.recordedInRuns({ ...this.#scope, runIds })) {
      const anchor = anchors.get(recorded.runId);
      const content = await this.#options.owed.content(recorded.contentRef);
      if (!anchor || !content) continue;
      notices.set(anchor, [
        ...(notices.get(anchor) ?? []),
        { itemId: recorded.owedId, missing: content.missing },
      ]);
    }
    return notices;
  }

  async #inPages<TValue>(
    ids: readonly string[],
    read: (page: readonly string[]) => Promise<readonly TValue[]>,
  ): Promise<readonly TValue[]> {
    const values: TValue[] = [];
    for (let start = 0; start < ids.length; start += OPEN_LIMIT)
      values.push(...(await read(ids.slice(start, start + OPEN_LIMIT))));
    return values;
  }

  async #said(request: OwedRequest): Promise<string | null> {
    const payload = await this.#options.payloads.get(request.contentRef as never);
    if (!payload) return null;
    const plaintext = await this.#options.protector.unprotect({ ...this.#scope, payload } as never);
    const text = new TextDecoder().decode(plaintext).trim();
    return text.length === 0 ? null : clipped(text, OWED_REQUEST_TEXT_LIMIT);
  }

  async #question(thing: OwedThing, asks: readonly OwedAsk[]) {
    const ask = asks.at(-1);
    if (thing.status !== "asked" || !ask?.threadId || !ask.messageId) return null;
    const threadId = ask.threadId as ThreadId;
    const messages = await this.#options.threads.readCommittedMessagesByIds({
      ...this.#scope,
      threadId,
      messageIds: [ask.messageId as never],
    });
    const decorated = await this.#options.messageOptions.decorate({
      ...this.#scope,
      threadId,
      messages,
    });
    const options = decorated.get(ask.messageId)?.options;
    return options?.setId === ask.setId
      ? { threadId, messageId: ask.messageId, optionId: ask.optionId, options }
      : null;
  }
}
