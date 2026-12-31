import { randomUUID } from "node:crypto";
import {
  ApplicationPortError,
  type AttachedFileEvidence,
  CHAT_DELETION_ERROR_CODES,
  type ChatDeletionErrorCode,
  type ChatDeletionEvidence,
  type ChatDeletionMemoryChange,
  type ChatDeletionRecord,
  type ChatDeletionStorePort,
  type ClockPort,
  type ComputerFileRemoval,
  copyFinder,
  type DeletedFile,
  type DurableMemoryService,
  type FileDeletionPlan,
  type HeldQuote,
  type ListedChatDeletion,
  type MemoryBookStorePort,
  type MemoryDeletionPlan,
  NO_FILE_CHANGES,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ProductMemoryRecord,
  type ProductMemoryStatePort,
  planFileDeletion,
  planMemoryDeletion,
  type QuoteDeletionPlan,
  type QuoteHolder,
  type RemovedQuotes,
  type RewrittenQuotes,
  type SkillTrialSelection,
  type ThreadCreateInput,
  textHoldsQuote,
  withoutQuotesOf,
  withQuotesBack,
} from "@himawari-agent/application";
import type { ChatDeletionList } from "./chat-deletion-list-file.js";
import { type ProductionChatFiles, placedPathsOfCard } from "./production-chat-files.js";
import type { ProductionComputerTrash } from "./production-computer-tools.js";
import type { ProductionSkillTrials } from "./production-skill-trials.js";
import { uploadedArtifact, uploadedFiles } from "./production-uploaded-files.js";

export const CHAT_TRASH_RETENTION_DAYS = 7;
const RETENTION_MS = CHAT_TRASH_RETENTION_DAYS * 24 * 3_600_000;
const EMPTY_REF = "chat-deletion:deleted-content";
const STOP_LIMIT_MS = 30_000;
const STOP_POLL_MS = 200;
const CHANGED_ATTEMPTS = 3;
const CHANGED_MEANWHILE: ReadonlySet<string> = new Set([
  CHAT_DELETION_ERROR_CODES.CHANGED,
  CHAT_DELETION_ERROR_CODES.ROUND_RUNNING,
]);
const COPIES_READ_AT_ONCE = 32;
const SWEEP_INTERVAL_MS = 10 * 60_000;

export interface ChatDeletionStops {
  pause(): { stillWriting(runIds: readonly string[]): boolean; end(): void };
  run(runId: string, reasonRef: string): Promise<void>;
  tasks(threadId: string): Promise<void>;
}

export interface ProductionChatDeletionOptions {
  readonly configuration: Pick<ProductMemoryRecord, "ownerId" | "agentId">;
  readonly store: ChatDeletionStorePort;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: PayloadProtectorPort;
  readonly memory: Pick<DurableMemoryService, "trash" | "recover" | "archive" | "withdrawWording">;
  readonly state: Pick<ProductMemoryStatePort, "read">;
  readonly book: Pick<MemoryBookStorePort, "directGeneration">;
  readonly uploads: Pick<ProductionChatFiles, "stored" | "forget">;
  readonly computer?: () => ProductionComputerTrash;
  readonly authority: () => ThreadCreateInput["authority"];
  readonly stops?: ChatDeletionStops;
  readonly skillTrials?: Pick<ProductionSkillTrials, "holding" | "letGo">;
  readonly list?: ChatDeletionList;
  readonly clock: ClockPort;
  readonly warn?: (event: Record<string, unknown>) => void;
}

export interface ChatDeletionPreview {
  readonly threadId: string;
  readonly rounds: number;
  readonly running: boolean;
  readonly memories: readonly { readonly memoryId: string; readonly text: string }[];
  readonly files: readonly DeletedFile[];
  readonly kept: readonly {
    readonly kind: "reminder" | "rule" | "timer" | "project";
    readonly text: string;
  }[];
}

export interface DeleteRoundsInput {
  readonly deletionId: string;
  readonly threadId?: string;
  readonly messageIds: readonly string[];
  readonly forgetMemories: boolean;
  readonly deleteFiles: boolean;
}

type SelectedRounds = DeleteRoundsInput & {
  readonly copyRefs: readonly string[];
  readonly skillTrials: SkillTrialSelection;
};

const EXCHANGE_TEXT_PREFIX = "subthread-exchange:";

interface QuotingDocument extends Readonly<Record<string, unknown>> {
  readonly quotes: readonly HeldQuote[];
}

const NO_SKILL_TRIALS: SkillTrialSelection = Object.freeze({
  ids: [],
  threadIds: [],
  payloadRefs: [],
});

export class ProductionChatDeletion {
  readonly #options: ProductionChatDeletionOptions;
  #last: Promise<unknown> = Promise.resolve();
  #timer: ReturnType<typeof setInterval> | undefined;
  #sweeping: Promise<void> | undefined;
  #listApplied = false;

  constructor(options: ProductionChatDeletionOptions) {
    this.#options = options;
  }

  async preview(messageIds: readonly string[]): Promise<ChatDeletionPreview> {
    const { evidence, plan, files } = await this.#plan(messageIds, {
      forgetMemories: true,
      deleteFiles: true,
    });
    const refs = new Map(evidence.memories.map((memory) => [memory.memoryId, memory.contentRef]));
    const textOf = async (memoryId: string) => {
      const ref = refs.get(memoryId);
      return ref === undefined ? undefined : this.#read(ref);
    };
    const memories: { memoryId: string; text: string }[] = [];
    for (const memoryId of shownMemories(evidence, plan)) {
      const text = await textOf(memoryId);
      if (text) memories.push({ memoryId, text });
    }
    const kept: { kind: "reminder" | "rule" | "timer" | "project"; text: string }[] = [];
    for (const { memoryId, as } of plan.stays) {
      const text = await textOf(memoryId);
      if (text) kept.push({ kind: as, text });
    }
    for (const { kind, matter } of evidence.standing) kept.push({ kind, text: matter });
    return {
      threadId: evidence.scope.threadId,
      rounds: evidence.scope.roundCount,
      running: evidence.scope.unfinishedRunIds.length > 0,
      memories,
      files,
      kept,
    };
  }

  delete(input: DeleteRoundsInput): Promise<ChatDeletionRecord> {
    return this.#inTurn(() => this.#delete(input));
  }

  restore(deletionId: string): Promise<ChatDeletionRecord> {
    return this.#inTurn(async () => {
      const restored = await this.#restore(deletionId);
      await this.#saveList();
      return restored;
    });
  }

  purge(deletionId: string): Promise<ChatDeletionRecord> {
    return this.#inTurn(async () => {
      const purged = await this.#purge(deletionId);
      await this.#saveList();
      return purged;
    });
  }

  purgeDue(): Promise<number> {
    return this.#inTurn(() => this.#purgeDue());
  }

  settle(): Promise<void> {
    return this.#inTurn(() => this.#settle());
  }

  trashed(): Promise<readonly ChatDeletionRecord[]> {
    return this.#options.store.trashed(this.#scope());
  }

  sweep(): Promise<void> {
    return this.#inTurn(async () => {
      await this.#applyList();
      await this.#settle();
      await this.#purgeDue();
      await this.#saveList();
    });
  }

  async redoListed(): Promise<void> {
    await this.#inTurn(() => this.#applyList()).catch((error: unknown) =>
      this.#warn("chat.deletion.list_not_applied", null, error),
    );
  }

  start(): void {
    if (this.#timer) return;
    const tick = () => {
      this.#sweeping ??= this.sweep()
        .catch((error: unknown) => this.#warn("chat.deletion.sweep_failed", null, error))
        .finally(() => {
          this.#sweeping = undefined;
        });
    };
    tick();
    this.#timer = setInterval(tick, SWEEP_INTERVAL_MS);
    this.#timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#sweeping;
    await this.#last;
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.#last.then(work);
    this.#last = turn.catch(() => undefined);
    return turn;
  }

  async #delete(
    input: DeleteRoundsInput,
    times?: Pick<ListedChatDeletion, "requestedAt" | "purgeAt">,
  ): Promise<ChatDeletionRecord> {
    const scope = this.#scope();
    const { deletionId } = input;
    if ((await this.#options.store.read({ ...scope, deletionId })) === undefined) {
      const until = Date.now() + STOP_LIMIT_MS;
      const pause = this.#options.stops?.pause();
      try {
        for (let attempt = 1; ; attempt += 1)
          try {
            const selected = { ...input, ...(await this.#copies(input)) };
            if (selected.skillTrials.ids.length > 0)
              await this.#options.skillTrials?.letGo(selected.skillTrials.ids);
            await this.#stopRounds(selected, until, pause?.stillWriting);
            await this.#moveToTrash(selected, times);
            break;
          } catch (error) {
            if (
              attempt === CHANGED_ATTEMPTS ||
              Date.now() >= until ||
              !(error instanceof ApplicationPortError) ||
              !CHANGED_MEANWHILE.has(error.message)
            )
              throw error;
          }
      } finally {
        pause?.end();
      }
    }
    await this.#saveList();
    await this.#settle();
    const saved = await this.#options.store.read({ ...scope, deletionId });
    if (saved === undefined) throw deletionFailure("CHAT_DELETION_NOT_FOUND");
    return saved;
  }

  async #copies(
    input: DeleteRoundsInput,
  ): Promise<Pick<SelectedRounds, "copyRefs" | "skillTrials">> {
    const { store } = this.#options;
    const { evidence, skillTrials, plan, deletedMessages } = await this.#plan(
      input.messageIds,
      input,
    );
    const selection = { ...this.#scope(), messageIds: input.messageIds, skillTrials };
    const { threadId, elsewhere, dispatchedThreadIds, messageIds } = evidence.scope;
    const reworded = new Map(
      plan.reword.map(({ memoryId, contentRef }) => [memoryId, contentRef] as const),
    );
    const forgotten = new Set(plan.forget);
    const memories = evidence.memories.filter(({ memoryId, contentRef }) =>
      reworded.has(memoryId) ? reworded.get(memoryId) !== contentRef : forgotten.has(memoryId),
    );
    const isCopy = copyFinder({
      sourceIds: [
        threadId,
        ...elsewhere.map((place) => place.threadId),
        ...dispatchedThreadIds,
        ...messageIds,
      ],
      messages: deletedMessages,
      memories: (
        await Promise.all(memories.map(({ contentRef }) => this.#read(contentRef)))
      ).filter((text) => text !== undefined),
    });
    const possible = await store.possibleCopies(selection);
    const copies: string[] = [];
    for (let at = 0; at < possible.length; at += COPIES_READ_AT_ONCE) {
      const refs = possible.slice(at, at + COPIES_READ_AT_ONCE);
      const texts = await Promise.all(
        refs.map((ref) =>
          this.#read(ref).catch((error: unknown) => {
            this.#warn("chat.deletion.copy_unreadable", input.deletionId, error);
            return undefined;
          }),
        ),
      );
      copies.push(
        ...refs.filter((ref, index) => {
          const text = texts[index] ?? "";
          return isCopy(ref.startsWith(EXCHANGE_TEXT_PREFIX) ? `${threadId}\n${text}` : text);
        }),
      );
    }
    return { copyRefs: copies, skillTrials };
  }

  async #moveToTrash(
    input: SelectedRounds,
    times?: Pick<ListedChatDeletion, "requestedAt" | "purgeAt">,
  ): Promise<void> {
    const { deletionId, messageIds, copyRefs, forgetMemories, deleteFiles } = input;
    const { evidence, skillTrials, plan, files, filePlan, uploadRefs } = await this.#plan(
      messageIds,
      input,
    );
    const requestedAt = times?.requestedAt ?? this.#options.clock.now();
    const { skills, skillEvidence } = await this.#withoutQuotes(evidence, requestedAt);
    const selection = {
      ...this.#scope(),
      messageIds,
      copyRefs,
      skillTrials,
      memories: plan,
      files: filePlan,
      skills,
    };
    const { bundle, digest } = await this.#options.store.collect(selection);
    await this.#options.uploads.forget(uploadRefs);
    await this.#options.store.trash({
      ...selection,
      deletionId,
      authority: this.#options.authority(),
      forgetMemories,
      deleteFiles,
      memoryCount: forgetMemories ? shownMemories(evidence, plan).length : 0,
      fileCount: files.length,
      digest,
      bundle: await this.#seal(`chat-deletion:${deletionId}`, bundle, requestedAt),
      skillEvidence,
      emptyPayload: await this.#seal(EMPTY_REF, "", requestedAt),
      requestedAt,
      purgeAt: times?.purgeAt ?? new Date(Date.parse(requestedAt) + RETENTION_MS).toISOString(),
    });
  }

  async #withoutQuotes(
    { scope, skills: versions, saidAt }: ChatDeletionEvidence,
    at: string,
  ): Promise<{
    readonly skills: QuoteDeletionPlan;
    readonly skillEvidence: readonly RewrittenQuotes[];
  }> {
    const deleted = { ids: new Set(scope.messageIds), saidAt: new Set(saidAt) };
    const removed: RemovedQuotes[] = [];
    const skillEvidence: RewrittenQuotes[] = [];
    for (const version of versions) {
      const evidence = await this.#skillEvidence(version);
      const { quotes, kept } = withoutQuotesOf(evidence?.quotes ?? [], deleted);
      if (!evidence || quotes.length === 0) continue;
      removed.push({
        holder: version.holder,
        holderId: version.holderId,
        version: version.version,
        quotes,
      });
      skillEvidence.push(await this.#rewritten(version, { ...evidence, quotes: kept }, at));
    }
    return { skills: { versions, removed }, skillEvidence };
  }

  async #withQuotes(bundle: string, at: string): Promise<readonly RewrittenQuotes[]> {
    const { skills } = JSON.parse(bundle) as { readonly skills: QuoteDeletionPlan["removed"] };
    if (skills.length === 0) return [];
    const versions = await this.#options.store.quoteHolders({ ...this.#scope(), since: null });
    const skillEvidence: RewrittenQuotes[] = [];
    for (const { holder, holderId, version, quotes } of skills) {
      const current = versions.find(
        (each) => each.holder === holder && each.holderId === holderId && each.version === version,
      );
      const evidence = current && (await this.#skillEvidence(current));
      if (current && evidence)
        skillEvidence.push(
          await this.#rewritten(
            current,
            { ...evidence, quotes: withQuotesBack(evidence.quotes, quotes) },
            at,
          ),
        );
    }
    return skillEvidence;
  }

  async #skillEvidence({ evidenceRef }: QuoteHolder): Promise<QuotingDocument | undefined> {
    const stored = await this.#read(evidenceRef);
    return stored === undefined ? undefined : (JSON.parse(stored) as QuotingDocument);
  }

  async #rewritten(
    version: QuoteHolder,
    evidence: QuotingDocument,
    at: string,
  ): Promise<RewrittenQuotes> {
    const ref = `${version.holder}-evidence:${randomUUID()}`;
    return { ...version, payload: await this.#seal(ref, JSON.stringify(evidence), at) };
  }

  async #stopRounds(
    { messageIds, copyRefs, skillTrials, threadId }: SelectedRounds,
    until: number,
    stillWriting: (runIds: readonly string[]) => boolean = () => false,
  ): Promise<void> {
    const { stops, store } = this.#options;
    const stopped = new Set<string>();
    for (;;) {
      const { scope, deletedMessageRefs } = await store.evidence({
        ...this.#scope(),
        messageIds,
        copyRefs,
        skillTrials,
      });
      if (threadId !== undefined && scope.threadId !== threadId)
        throw deletionFailure("CHAT_DELETION_NOT_FOUND");
      if (
        scope.unfinishedRunIds.length + scope.unfinishedTrialThreadIds.length === 0 &&
        !stillWriting([...scope.runIds, ...scope.laterRunIds])
      )
        return;
      const [reasonRef] = deletedMessageRefs;
      if (!stops || reasonRef === undefined || Date.now() >= until)
        throw deletionFailure("CHAT_DELETION_ROUND_RUNNING");
      const once = async (id: string, stop: () => Promise<void>) => {
        if (stopped.has(id)) return;
        try {
          await stop();
          stopped.add(id);
        } catch (error) {
          this.#warn("chat.deletion.stop_retries", null, error);
        }
      };
      for (const threadId of scope.dispatchedThreadIds)
        await once(threadId, () => stops.tasks(threadId));
      for (const runId of scope.unfinishedRunIds)
        await once(runId, () => stops.run(runId, reasonRef));
      await new Promise((resolve) => setTimeout(resolve, STOP_POLL_MS));
    }
  }

  async #restore(deletionId: string): Promise<ChatDeletionRecord> {
    const scope = this.#scope();
    const record = await this.#options.store.read({ ...scope, deletionId });
    if (record === undefined) throw deletionFailure("CHAT_DELETION_NOT_FOUND");
    if (record.state === "purged") throw deletionFailure("CHAT_DELETION_NOT_IN_TRASH");
    if (record.state === "restored") {
      await this.#settle();
      return record;
    }
    await this.settleMemories();
    const bundle = record.bundleRef === null ? undefined : await this.#read(record.bundleRef);
    if (bundle === undefined) throw deletionFailure("CHAT_DELETION_NOT_IN_TRASH");
    const settledAt = this.#options.clock.now();
    const restored = await this.#options.store.restore({
      ...scope,
      deletionId,
      authority: this.#options.authority(),
      bundle,
      skillEvidence: await this.#withQuotes(bundle, settledAt),
      settledAt,
    });
    await this.#settle();
    return restored;
  }

  async #purge(deletionId: string): Promise<ChatDeletionRecord> {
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

  async #purgeDue(): Promise<number> {
    const due = await this.#options.store.due({
      ...this.#scope(),
      at: this.#options.clock.now(),
    });
    let purged = 0;
    for (const { id } of due)
      try {
        await this.#purge(id);
        purged += 1;
      } catch (error) {
        this.#warn("chat.deletion.purge_waits", id, error);
      }
    return purged;
  }

  async #applyList(): Promise<void> {
    if (this.#listApplied) return;
    const scope = this.#scope();
    const listed = (await this.#options.list?.read()) ?? [];
    const here = new Map((await this.#options.store.list(scope)).map((item) => [item.id, item]));
    for (const { id: deletionId, state, messageIds, ...wanted } of listed) {
      if (here.get(deletionId)?.state === state) continue;
      if (state === "restored") {
        if (here.get(deletionId)?.state === "trashed") await this.#restore(deletionId);
        continue;
      }
      if (!here.has(deletionId)) {
        const present = await this.#options.store.present({ ...scope, messageIds });
        if (present.length === 0) continue;
        await this.#delete({ deletionId, messageIds: present, ...wanted }, wanted);
      }
      if (state === "purged" && here.get(deletionId)?.state !== "restored")
        await this.#purge(deletionId);
    }
    this.#listApplied = true;
  }

  async #saveList(): Promise<void> {
    if (!this.#options.list || !this.#listApplied) return;
    try {
      await this.#options.list.write(await this.#options.store.list(this.#scope()));
    } catch (error) {
      this.#warn("chat.deletion.list_waits", null, error);
    }
  }

  async #settle(): Promise<void> {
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
    const memoryId = change.memoryId as ProductMemoryRecord["id"];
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

  async #evidence(messageIds: readonly string[]): Promise<{
    readonly evidence: ChatDeletionEvidence;
    readonly skillTrials: SkillTrialSelection;
  }> {
    for (let skillTrials = NO_SKILL_TRIALS; ; ) {
      const evidence = await this.#options.store.evidence({
        ...this.#scope(),
        messageIds,
        skillTrials,
      });
      const held = (await this.#options.skillTrials?.holding(evidence.scope)) ?? NO_SKILL_TRIALS;
      if (held.ids.length === skillTrials.ids.length) return { evidence, skillTrials };
      skillTrials = held;
    }
  }

  async #plan(
    messageIds: readonly string[],
    wanted: { readonly forgetMemories: boolean; readonly deleteFiles: boolean },
  ): Promise<{
    readonly evidence: ChatDeletionEvidence;
    readonly skillTrials: SkillTrialSelection;
    readonly plan: MemoryDeletionPlan;
    readonly deletedMessages: readonly string[];
    readonly files: readonly DeletedFile[];
    readonly filePlan: FileDeletionPlan;
    readonly uploadRefs: readonly string[];
  }> {
    const { evidence, skillTrials } = await this.#evidence(messageIds);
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
        quoteFrom: textHoldsQuote,
      },
      wanted.forgetMemories,
    );
    if (!wanted.deleteFiles)
      return {
        evidence,
        skillTrials,
        plan,
        deletedMessages,
        files: [],
        filePlan: NO_FILE_CHANGES,
        uploadRefs: [],
      };
    const taken = planFileDeletion(evidence.files, deletedMessages.flatMap(attachedFiles));
    const removals = [...taken.plan.removals, ...(await this.#placedUploads(taken.uploadRefs))];
    return {
      evidence,
      skillTrials,
      plan,
      deletedMessages,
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

function shownMemories(
  evidence: ChatDeletionEvidence,
  plan: MemoryDeletionPlan,
): readonly string[] {
  const live = new Set(
    evidence.memories
      .filter(({ status }) => status === "active" || status === "archived")
      .map(({ memoryId }) => memoryId),
  );
  return [...plan.forget, ...plan.reword.map(({ memoryId }) => memoryId)].filter((id) =>
    live.has(id),
  );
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
