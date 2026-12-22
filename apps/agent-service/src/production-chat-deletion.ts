import {
  ApplicationPortError,
  type ChatDeletionErrorCode,
  type ChatDeletionEvidence,
  type ChatDeletionMemoryChange,
  type ChatDeletionRecord,
  type ChatDeletionStorePort,
  type ClockPort,
  type DurableMemoryService,
  type MemoryBookStorePort,
  type MemoryDeletionPlan,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ProductMemoryStatePort,
  planMemoryDeletion,
} from "@himawari-agent/application";
import type { AgentId, MemoryId, OwnerId } from "@himawari-agent/domain";
import { quoteFromOwnerMessage } from "./production-memory-candidates.js";

export const CHAT_TRASH_RETENTION_DAYS = 7;
const RETENTION_MS = CHAT_TRASH_RETENTION_DAYS * 24 * 3_600_000;
const EMPTY_REF = "chat-deletion:deleted-content";

export interface ProductionChatDeletionOptions {
  readonly configuration: { readonly ownerId: OwnerId; readonly agentId: AgentId };
  readonly store: ChatDeletionStorePort;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: PayloadProtectorPort;
  readonly memory: Pick<DurableMemoryService, "trash" | "recover" | "archive" | "withdrawWording">;
  readonly state: Pick<ProductMemoryStatePort, "read">;
  readonly book: Pick<MemoryBookStorePort, "directGeneration">;
  readonly clock: ClockPort;
}

export interface ChatDeletionPreview {
  readonly rounds: number;
  readonly memories: readonly { readonly memoryId: string; readonly text: string }[];
  readonly stays: MemoryDeletionPlan["stays"];
}

export class ProductionChatDeletion {
  readonly #options: ProductionChatDeletionOptions;

  constructor(options: ProductionChatDeletionOptions) {
    this.#options = options;
  }

  async preview(messageIds: readonly string[]): Promise<ChatDeletionPreview> {
    const { evidence, plan } = await this.#plan(messageIds, true);
    const memories: { memoryId: string; text: string }[] = [];
    for (const memoryId of [...plan.forget, ...plan.reword.map((item) => item.memoryId)]) {
      const record = evidence.memories.find((memory) => memory.memoryId === memoryId);
      const text = record ? await this.#read(record.contentRef) : undefined;
      if (record && ["active", "archived"].includes(record.status) && text !== undefined)
        memories.push({ memoryId, text });
    }
    return {
      rounds: evidence.scope.roundCount,
      memories,
      stays: plan.stays,
    };
  }

  async delete(input: {
    readonly deletionId: string;
    readonly messageIds: readonly string[];
    readonly forgetMemories: boolean;
  }): Promise<ChatDeletionRecord> {
    const scope = this.#scope();
    const { deletionId, messageIds } = input;
    const existing = await this.#options.store.read({ ...scope, deletionId });
    if (existing === undefined) {
      const { plan } = await this.#plan(messageIds, input.forgetMemories);
      const selection = { ...scope, messageIds, memories: plan };
      const { bundle, digest } = await this.#options.store.collect(selection);
      const requestedAt = this.#options.clock.now();
      await this.#options.store.trash({
        ...selection,
        deletionId,
        digest,
        bundle: await this.#seal(`chat-deletion:${deletionId}`, bundle, requestedAt),
        emptyPayload: await this.#seal(EMPTY_REF, "", requestedAt),
        requestedAt,
        purgeAt: new Date(Date.parse(requestedAt) + RETENTION_MS).toISOString(),
      });
    }
    await this.settleMemories();
    const saved = await this.#options.store.read({ ...scope, deletionId });
    if (saved === undefined) throw deletionFailure("CHAT_DELETION_NOT_FOUND");
    return saved;
  }

  async restore(deletionId: string): Promise<ChatDeletionRecord> {
    const scope = this.#scope();
    const record = await this.#options.store.read({ ...scope, deletionId });
    if (record === undefined) throw deletionFailure("CHAT_DELETION_NOT_FOUND");
    if (record.state === "purged") throw deletionFailure("CHAT_DELETION_NOT_IN_TRASH");
    await this.settleMemories();
    if (record.state === "restored") return record;
    const bundle = record.bundleRef === null ? undefined : await this.#read(record.bundleRef);
    if (bundle === undefined) throw deletionFailure("CHAT_DELETION_NOT_IN_TRASH");
    const restored = await this.#options.store.restore({
      ...scope,
      deletionId,
      bundle,
      settledAt: this.#options.clock.now(),
    });
    await this.settleMemories();
    return restored;
  }

  async purge(deletionId: string): Promise<ChatDeletionRecord> {
    await this.settleMemories();
    return this.#options.store.purge({
      ...this.#scope(),
      deletionId,
      settledAt: this.#options.clock.now(),
    });
  }

  async purgeDue(): Promise<number> {
    const due = await this.#options.store.due({
      ...this.#scope(),
      at: this.#options.clock.now(),
    });
    for (const { id } of due) await this.purge(id);
    return due.length;
  }

  trashed(): Promise<readonly ChatDeletionRecord[]> {
    return this.#options.store.trashed(this.#scope());
  }

  async settleMemories(): Promise<void> {
    for (const change of await this.#options.store.memoryChanges(this.#scope())) {
      await this.#apply(change);
      await this.#options.store.memoryChanged({
        deletionId: change.deletionId,
        memoryId: change.memoryId,
        appliedAt: this.#options.clock.now(),
      });
    }
  }

  async #apply(change: ChatDeletionMemoryChange): Promise<void> {
    const memoryId = change.memoryId as MemoryId;
    const current = await this.#options.state.read(memoryId);
    if (!current) return;
    const live = current.status === "active" || current.status === "archived";
    const generation = await this.#options.book.directGeneration(this.#scope());
    if (change.change === "forgotten") {
      if (change.direction === "delete") {
        if (live) await this.#options.memory.trash(memoryId, generation);
        return;
      }
      if (current.status !== "trashed" || change.beforeStatus === "trashed") return;
      await this.#options.memory.recover(memoryId, generation);
      if (change.beforeStatus === "archived")
        await this.#options.memory.archive(memoryId, generation);
      return;
    }
    const [expected, wanted, stance] =
      change.direction === "delete"
        ? [change.beforeContentRef, change.afterContentRef, change.afterStance]
        : [change.afterContentRef, change.beforeContentRef, change.beforeStance];
    if (!live || current.contentRef !== expected) return;
    await this.#options.memory.withdrawWording({
      memoryId,
      contentRef: wanted,
      stance,
      generationId: generation,
    });
  }

  async #plan(
    messageIds: readonly string[],
    forgetMemories: boolean,
  ): Promise<{ readonly evidence: ChatDeletionEvidence; readonly plan: MemoryDeletionPlan }> {
    const evidence = await this.#options.store.evidence({ ...this.#scope(), messageIds });
    const texts = new Map<string, string>();
    const wanted = new Set([
      ...evidence.deletedMessageRefs,
      ...evidence.memories.flatMap(({ keptMessageRefs, versions }) => [
        ...keptMessageRefs,
        ...versions.flatMap(({ quoteRef }) => (quoteRef === null ? [] : [quoteRef])),
      ]),
    ]);
    for (const ref of wanted) {
      const text = await this.#read(ref);
      if (text !== undefined) texts.set(ref, text);
    }
    const plan = planMemoryDeletion(
      evidence.memories,
      {
        deletedMessages: evidence.deletedMessageRefs.flatMap((ref) => texts.get(ref) ?? []),
        read: (ref) => texts.get(ref),
        quoteFrom: quoteFromOwnerMessage,
      },
      forgetMemories,
    );
    return { evidence, plan };
  }

  #scope() {
    const { ownerId, agentId } = this.#options.configuration;
    return { ownerId, agentId };
  }

  async #read(ref: string): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref);
    if (!payload) return undefined;
    return new TextDecoder().decode(
      await this.#options.protector.unprotect({ ...this.#scope(), payload }),
    );
  }

  #seal(ref: string, text: string, createdAt: string) {
    return this.#options.protector.protect({
      ...this.#scope(),
      ref,
      contentType: "application/json",
      dataClassification: "private",
      plaintext: new TextEncoder().encode(text),
      createdAt,
    });
  }
}

function deletionFailure(code: ChatDeletionErrorCode): ApplicationPortError {
  return new ApplicationPortError(
    code === "CHAT_DELETION_NOT_FOUND" ? "PORT_NOT_FOUND" : "PORT_CONFLICT",
    code,
  );
}
