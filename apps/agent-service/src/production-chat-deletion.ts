import {
  ApplicationPortError,
  type AttachedFileEvidence,
  type ChatDeletionErrorCode,
  type ChatDeletionEvidence,
  type ChatDeletionMemoryChange,
  type ChatDeletionRecord,
  type ChatDeletionStorePort,
  type ClockPort,
  type ComputerFileRemoval,
  type DeletedFile,
  type DurableMemoryService,
  type FileDeletionPlan,
  type MemoryBookStorePort,
  type MemoryDeletionPlan,
  NO_FILE_CHANGES,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ProductMemoryStatePort,
  planFileDeletion,
  planMemoryDeletion,
} from "@himawari-agent/application";
import type { AgentId, MemoryId, OwnerId } from "@himawari-agent/domain";
import { type ProductionChatFiles, placedPathsOfCard } from "./production-chat-files.js";
import type { ProductionComputerTrash } from "./production-computer-tools.js";
import { quoteFromOwnerMessage } from "./production-memory-candidates.js";
import { uploadedArtifact, uploadedFiles } from "./production-uploaded-files.js";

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
  readonly uploads: Pick<ProductionChatFiles, "stored" | "forget">;
  readonly computer?: () => ProductionComputerTrash;
  readonly clock: ClockPort;
  readonly warn?: (event: Record<string, unknown>) => void;
}

export interface ChatDeletionPreview {
  readonly rounds: number;
  readonly memories: readonly { readonly memoryId: string; readonly text: string }[];
  readonly files: readonly DeletedFile[];
  readonly stays: MemoryDeletionPlan["stays"];
}

export class ProductionChatDeletion {
  readonly #options: ProductionChatDeletionOptions;

  constructor(options: ProductionChatDeletionOptions) {
    this.#options = options;
  }

  async preview(messageIds: readonly string[]): Promise<ChatDeletionPreview> {
    const { evidence, plan, files } = await this.#plan(messageIds, {
      forgetMemories: true,
      deleteFiles: true,
    });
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
      files,
      stays: plan.stays,
    };
  }

  async delete(input: {
    readonly deletionId: string;
    readonly messageIds: readonly string[];
    readonly forgetMemories: boolean;
    readonly deleteFiles: boolean;
  }): Promise<ChatDeletionRecord> {
    const scope = this.#scope();
    const { deletionId, messageIds } = input;
    const existing = await this.#options.store.read({ ...scope, deletionId });
    if (existing === undefined) {
      const { plan, filePlan, uploadRefs } = await this.#plan(messageIds, input);
      const selection = { ...scope, messageIds, memories: plan, files: filePlan };
      const { bundle, digest } = await this.#options.store.collect(selection);
      const requestedAt = this.#options.clock.now();
      await this.#options.uploads.forget(uploadRefs);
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
    await this.settle();
    const saved = await this.#options.store.read({ ...scope, deletionId });
    if (saved === undefined) throw deletionFailure("CHAT_DELETION_NOT_FOUND");
    return saved;
  }

  async restore(deletionId: string): Promise<ChatDeletionRecord> {
    const scope = this.#scope();
    const record = await this.#options.store.read({ ...scope, deletionId });
    if (record === undefined) throw deletionFailure("CHAT_DELETION_NOT_FOUND");
    if (record.state === "purged") throw deletionFailure("CHAT_DELETION_NOT_IN_TRASH");
    if (record.state === "restored") {
      await this.settle();
      return record;
    }
    await this.settleMemories();
    const bundle = record.bundleRef === null ? undefined : await this.#read(record.bundleRef);
    if (bundle === undefined) throw deletionFailure("CHAT_DELETION_NOT_IN_TRASH");
    const restored = await this.#options.store.restore({
      ...scope,
      deletionId,
      bundle,
      settledAt: this.#options.clock.now(),
    });
    await this.settle();
    return restored;
  }

  async purge(deletionId: string): Promise<ChatDeletionRecord> {
    const scope = this.#scope();
    const record = await this.#options.store.read({ ...scope, deletionId });
    if (record?.state !== "trashed") throw deletionFailure("CHAT_DELETION_NOT_IN_TRASH");
    await this.settleMemories();
    if (record.computerFiles > 0) {
      await this.settleFiles();
      await this.#computer().purge(deletionId);
    }
    return this.#options.store.purge({
      ...scope,
      deletionId,
      settledAt: this.#options.clock.now(),
    });
  }

  async purgeDue(): Promise<number> {
    const due = await this.#options.store.due({
      ...this.#scope(),
      at: this.#options.clock.now(),
    });
    let purged = 0;
    for (const { id } of due)
      try {
        await this.purge(id);
        purged += 1;
      } catch (error) {
        this.#warn("chat.deletion.purge_waits", id, error);
      }
    return purged;
  }

  trashed(): Promise<readonly ChatDeletionRecord[]> {
    return this.#options.store.trashed(this.#scope());
  }

  async settle(): Promise<void> {
    await this.settleMemories();
    try {
      await this.settleFiles();
    } catch (error) {
      this.#warn("chat.deletion.files_wait", null, error);
    }
  }

  async settleFiles(): Promise<void> {
    for (const { deletionId, direction, files } of await this.#options.store.fileMoves(
      this.#scope(),
    )) {
      const trash = this.#computer();
      if (direction === "delete") {
        const changed = await trash.hold(deletionId, files);
        if (changed.length > 0)
          this.#warn("chat.deletion.changed_files_stay", deletionId, undefined, changed.length);
      } else await trash.putBack(deletionId);
      await this.#options.store.filesMoved({ deletionId, movedAt: this.#options.clock.now() });
    }
  }

  #computer(): ProductionComputerTrash {
    if (!this.#options.computer)
      throw new ApplicationPortError("PORT_INVALID_OPERATION", "COMPUTER_NOT_CONFIGURED");
    return this.#options.computer();
  }

  #warn(event: string, deletionId: string | null, error: unknown, files?: number): void {
    const code = (error as { code?: unknown } | undefined)?.code;
    (this.#options.warn ?? ((entry) => console.error(JSON.stringify(entry))))({
      event,
      deletionId,
      ...(files === undefined ? {} : { files }),
      ...(error === undefined ? {} : { code: typeof code === "string" ? code : "UNKNOWN" }),
      at: this.#options.clock.now(),
    });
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
    wanted: { readonly forgetMemories: boolean; readonly deleteFiles: boolean },
  ): Promise<{
    readonly evidence: ChatDeletionEvidence;
    readonly plan: MemoryDeletionPlan;
    readonly files: readonly DeletedFile[];
    readonly filePlan: FileDeletionPlan;
    readonly uploadRefs: readonly string[];
  }> {
    const evidence = await this.#options.store.evidence({ ...this.#scope(), messageIds });
    const texts = new Map<string, string>();
    const refs = new Set([
      ...evidence.deletedMessageRefs,
      ...evidence.memories.flatMap(({ keptMessageRefs, versions }) => [
        ...keptMessageRefs,
        ...versions.flatMap(({ quoteRef }) => (quoteRef === null ? [] : [quoteRef])),
      ]),
    ]);
    for (const ref of refs) {
      const text = await this.#read(ref);
      if (text !== undefined) texts.set(ref, text);
    }
    const deletedMessages = evidence.deletedMessageRefs.flatMap((ref) => texts.get(ref) ?? []);
    const plan = planMemoryDeletion(
      evidence.memories,
      {
        deletedMessages,
        read: (ref) => texts.get(ref),
        quoteFrom: quoteFromOwnerMessage,
      },
      wanted.forgetMemories,
    );
    if (!wanted.deleteFiles)
      return { evidence, plan, files: [], filePlan: NO_FILE_CHANGES, uploadRefs: [] };
    const taken = planFileDeletion(evidence.files, deletedMessages.flatMap(attachedFiles));
    const removals = [...taken.plan.removals, ...(await this.#placedUploads(taken.uploadRefs))];
    return {
      evidence,
      plan,
      files: taken.files,
      filePlan: { ...taken.plan, removals: this.#options.computer ? removals : [] },
      uploadRefs: taken.uploadRefs,
    };
  }

  async #placedUploads(refs: readonly string[]): Promise<readonly ComputerFileRemoval[]> {
    const removals: ComputerFileRemoval[] = [];
    for (const { ref, threadId, bytes, sha256 } of await this.#options.uploads.stored(refs)) {
      const [original, text] = placedPathsOfCard((await this.#read(ref)) ?? "", threadId);
      if (original !== undefined) removals.push({ path: original, sha256, sizeBytes: bytes });
      if (text !== undefined) removals.push({ path: text, sha256: null, sizeBytes: null });
    }
    return removals;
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

function attachedFiles(message: string): readonly AttachedFileEvidence[] {
  return uploadedFiles(message).map((file) => ({
    name: file.name,
    uploadRef: file.ref,
    copyRef: file.original ?? null,
    kind: uploadedArtifact(file).kind,
    sizeBytes: file.bytes,
  }));
}
