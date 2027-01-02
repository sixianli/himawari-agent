import { createHash, randomUUID } from "node:crypto";
import type {
  ChatDeletionErrorCode,
  ChatDeletionEvidence,
  ChatDeletionFileMove,
  ChatDeletionMemoryChange,
  ChatDeletionRecord,
  ChatDeletionScope,
  ChatDeletionSelection,
  ChatDeletionState,
  ChatRoundStart,
  CollectedRounds,
  CollectRoundsInput,
  ComputerFileRemoval,
  ListedChatDeletion,
  PayloadRecord,
  QuoteHolder,
  RemovedQuotes,
  RewrittenQuotes,
  RoundScope,
  TrashRoundsInput,
} from "@himawari-agent/application";
import { createThreadId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import { latestServiceStart } from "../sqlite-service-start.ts";
import { appendThreadGatewayEventInTransaction } from "../sqlite-thread-operations.ts";
import {
  CHAT_CONTENT_REGISTRY,
  type ChatContentHandling,
  type RoundColumn,
} from "./chat-content-registry.ts";
import { keptUploadUses, makeRoomForVersions, readFileEvidence } from "./file-evidence.ts";
import { readMemoryEvidence } from "./memory-evidence.ts";
import { besideWaitingProposal, pointAtQuotes, readQuoteHolders } from "./quote-holders.ts";
import {
  dropEmptyRebuilds,
  joinedRanges,
  reopenSummaryBatches,
  requestRebuild,
  type SequenceRange,
} from "./rebuild-ranges.ts";
import { readRoundScope } from "./round-scope.ts";
import {
  type BundledRows,
  type DetachedReference,
  type RowBundle,
  RowBundleStore,
  type RowSelection,
  type StoredRow,
  type StoredValue,
} from "./row-bundle.ts";

export class ChatDeletionError extends Error {
  readonly code: ChatDeletionErrorCode;
  constructor(code: ChatDeletionError["code"]) {
    super(code);
    this.name = "ChatDeletionError";
    this.code = code;
  }
}

interface ChatTitle {
  readonly threadId: string;
  readonly titleRef: string;
}

interface SealedRounds {
  readonly version: 1;
  readonly rows: RowBundle;
  readonly cleared: readonly DetachedReference[];
  readonly quotes: readonly DetachedReference[];
  readonly pointers: readonly DetachedReference[];
  readonly titles: readonly ChatTitle[];
  readonly skills: readonly RemovedQuotes[];
}

const DELETED_LABEL = JSON.stringify({
  zh: "内容已随聊天删除",
  en: "Content deleted with the chat",
  ja: "内容はチャットと一緒に削除されました",
});

const COPY_TABLES = new Set(["run_payload_artifacts", "trace_events", "subthread_exchanges"]);

const HISTORY_TABLES = new Set([
  "conversation_heads",
  "conversation_segments",
  "conversation_items",
  "conversation_covered_runs",
]);

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

export class ChatDeletionStore {
  readonly #database: Database.Database;
  readonly #registry: Readonly<Record<string, ChatContentHandling>>;
  readonly #rows: RowBundleStore;

  constructor(database: Database.Database, registry = CHAT_CONTENT_REGISTRY) {
    this.#database = database;
    this.#registry = registry;
    this.#rows = new RowBundleStore(database);
  }

  #registeredTables(): readonly [string, ChatContentHandling][] {
    const present = this.#rows.tables;
    return Object.entries(this.#registry).filter(([table]) => present.has(table));
  }

  rounds(ownerId: string, agentId: string, until: string): readonly ChatRoundStart[] {
    const found = this.#database
      .prepare(
        `SELECT id AS messageId, committed_at AS saidAt, seen FROM (
          SELECT id, committed_at,
            ROW_NUMBER() OVER (round ORDER BY sequence) AS place,
            MAX(internal = 0) OVER (round) AS seen
          FROM thread_messages
          WHERE owner_id = ? AND agent_id = ?
            AND thread_id NOT IN (SELECT thread_id FROM subthreads)
          WINDOW round AS (PARTITION BY thread_id, COALESCE(run_id, id))
        ) WHERE place = 1 AND committed_at <= ? ORDER BY committed_at, id`,
      )
      .all(ownerId, agentId, until) as { messageId: string; saidAt: string; seen: number }[];
    return found.map((round) => ({ ...round, seen: round.seen === 1 }));
  }

  scope(input: ChatDeletionSelection): RoundScope {
    const scope = readRoundScope(this.#database, input);
    if (scope === undefined) throw new ChatDeletionError("CHAT_DELETION_NOT_FOUND");
    return scope;
  }

  evidence(input: ChatDeletionSelection): ChatDeletionEvidence {
    return this.#database.transaction(() => {
      const scope = this.scope(input);
      return {
        ...readMemoryEvidence(this.#database, input, scope),
        files: readFileEvidence(this.#database, input, scope),
        standing: this.#standing(scope.standingThreadIds),
        skills: readQuoteHolders(
          this.#database,
          input,
          this.#saidBetween(scope).from,
          scope.runIds,
        ),
        saidAt: this.#database
          .prepare(
            `SELECT DISTINCT committed_at FROM thread_messages
            WHERE id IN (SELECT value FROM json_each(?)) AND role = 'owner' ORDER BY 1`,
          )
          .pluck()
          .all(JSON.stringify(scope.messageIds)) as string[],
      };
    })();
  }

  quoteHolders(
    input: ChatDeletionScope & { readonly since: string | null },
  ): readonly QuoteHolder[] {
    return readQuoteHolders(this.#database, input, input.since);
  }

  collect(input: CollectRoundsInput): CollectedRounds {
    const { scope, bundle, digest } = this.#gather(input);
    return { scope, bundle, digest };
  }

  possibleCopies(input: ChatDeletionSelection): readonly string[] {
    return this.#database.transaction(() => {
      const scope = this.scope(input);
      return this.#database
        .prepare(
          `SELECT ref FROM (
            SELECT payload_ref AS ref, run_id AS runId FROM run_payload_artifacts
            WHERE owner_id = @ownerId AND agent_id = @agentId AND created_at >= @since
              AND (purpose IN ('trace', 'worker_result') OR (purpose = 'runtime_history'
                AND run_id NOT IN (SELECT value FROM json_each(@later))))
            UNION SELECT payload_ref, run_id FROM trace_events
            WHERE owner_id = @ownerId AND agent_id = @agentId AND recorded_at >= @since
              AND payload_ref IS NOT NULL
          ) WHERE runId NOT IN (SELECT value FROM json_each(@deleted))
          UNION SELECT ref FROM payloads
          WHERE owner_id = @ownerId AND agent_id = @agentId AND created_at >= @since
            AND ref >= 'conversation-recall:' AND ref < 'conversation-recall;'
          UNION SELECT text_ref FROM subthread_exchanges
          WHERE owner_id = @ownerId AND agent_id = @agentId AND created_at >= @since
            AND thread_id IN (SELECT value FROM json_each(@besides))
          ORDER BY ref`,
        )
        .pluck()
        .all({
          ownerId: input.ownerId,
          agentId: input.agentId,
          since: this.#saidBetween(scope).from,
          later: JSON.stringify(scope.laterRunIds),
          deleted: JSON.stringify(scope.runIds),
          besides: JSON.stringify([
            ...scope.standingThreadIds,
            ...scope.elsewhere.map(({ threadId }) => threadId),
          ]),
        }) as string[];
    })();
  }

  #gather(input: CollectRoundsInput): CollectedRounds & {
    readonly sealed: SealedRounds;
    readonly copies: readonly string[];
    readonly mentioned: readonly string[];
  } {
    return this.#database.transaction(() => {
      const scope = this.scope(input);
      if (scope.unfinishedRunIds.length + scope.unfinishedTrialThreadIds.length > 0)
        throw new ChatDeletionError("CHAT_DELETION_ROUND_RUNNING");
      this.#checkSkillTrials(input, scope);
      const versions = readQuoteHolders(
        this.#database,
        input,
        this.#saidBetween(scope).from,
        scope.runIds,
      );
      if (JSON.stringify(versions) !== JSON.stringify(input.skills.versions))
        throw new ChatDeletionError("CHAT_DELETION_CHANGED");
      const found: Omit<SealedRounds, "pointers"> = {
        version: 1,
        rows: this.#rows.collect([
          ...this.#selections(input, scope),
          {
            table: "inbox_events",
            where: `owner_id = ? AND agent_id = ? AND run_id IS NULL AND source_kind = 'skill_trial'
              AND source_ref IN (SELECT value FROM json_each(?))`,
            parameters: [
              input.ownerId,
              input.agentId,
              JSON.stringify(input.skillTrials?.ids ?? []),
            ],
          },
          {
            table: "inbox_events",
            where: `owner_id = ? AND agent_id = ? AND run_id IS NULL
              AND source_kind = 'tool_recovered' AND source_ref IN (
                SELECT id FROM tool_recovery_waits
                WHERE message_id IN (SELECT value FROM json_each(?)))`,
            parameters: [input.ownerId, input.agentId, JSON.stringify(scope.messageIds)],
          },
          {
            table: "memory_history_events",
            where: "rowid IN (SELECT value FROM json_each(?))",
            parameters: [JSON.stringify(input.memories.dropEventIds)],
          },
          {
            table: "thread_artifacts",
            where: "owner_id = ? AND agent_id = ? AND id IN (SELECT value FROM json_each(?))",
            parameters: [input.ownerId, input.agentId, JSON.stringify(input.files.artifactIds)],
          },
        ]),
        cleared: this.#clearedColumns(input, scope),
        quotes: [
          ...this.#quotes(input.memories.clearQuoteEventIds),
          ...this.#standingQuotes(scope.standingThreadIds),
        ],
        titles: this.#titlesFrom(scope),
        skills: input.skills.removed,
      };
      const copies = this.#copiesOf(input, scope);
      const mentioned = this.#payloadRefs(found, [
        ...input.files.payloadRefs,
        ...(input.skillTrials?.payloadRefs ?? []),
        ...copies,
      ]);
      const sealed: SealedRounds = { ...found, pointers: this.#pointersTo(mentioned) };
      const bundle = JSON.stringify(sealed);
      const digest = createHash("sha256")
        .update(bundle)
        .update(
          JSON.stringify([
            input.memories,
            input.files,
            input.copyRefs ?? [],
            input.skillTrials?.payloadRefs ?? [],
          ]),
        )
        .digest("hex");
      return { scope, sealed, bundle, digest, copies, mentioned };
    })();
  }

  trash(input: TrashRoundsInput): ChatDeletionRecord {
    return this.#database.transaction(() => {
      const existing = this.read(input.ownerId, input.agentId, input.deletionId);
      if (existing) return existing;
      const { scope, sealed, digest, copies, mentioned } = this.#gather(input);
      if (digest !== input.digest) throw new ChatDeletionError("CHAT_DELETION_CHANGED");
      const said = this.#saidBetween(scope);
      this.#addPayload(input, input.bundle);
      this.#addPayload(input, input.emptyPayload);
      this.#database
        .prepare(
          `INSERT INTO chat_deletions (id, owner_id, agent_id, thread_id, state, round_count,
            first_sequence, memory_count, file_count, said_from, said_until, bundle_ref,
            forget_memories, delete_files, requested_at, purge_at, settled_at)
          VALUES (?, ?, ?, ?, 'trashed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          input.deletionId,
          input.ownerId,
          input.agentId,
          scope.threadId,
          scope.roundCount,
          this.#firstSequence(scope),
          input.memoryCount,
          input.fileCount,
          said.from,
          said.until,
          input.bundle.ref,
          input.forgetMemories ? 1 : 0,
          input.deleteFiles ? 1 : 0,
          input.requestedAt,
          input.purgeAt,
        );
      const addRound = this.#database.prepare(
        `INSERT INTO chat_deletion_rounds (deletion_id, run_id, owner_id, agent_id)
        VALUES (?, ?, ?, ?)`,
      );
      for (const runId of scope.runIds)
        addRound.run(input.deletionId, runId, input.ownerId, input.agentId);
      this.#database
        .prepare(
          `INSERT INTO chat_deletion_messages (deletion_id, message_id, thread_id, cited_as)
          SELECT ?, id, thread_id, content_ref FROM thread_messages
          WHERE id IN (SELECT value FROM json_each(?))`,
        )
        .run(input.deletionId, JSON.stringify(scope.messageIds));
      this.#recordMemories(input);
      this.#recordFiles(input);
      this.#markSources(scope.messageIds, 1);
      this.#dropBatchOutputs(input, said.from);
      this.#dropWaitingPrompts(input);
      this.#announce(
        input,
        "thread.rounds_deleted",
        this.#places(scope).map(({ threadId }) => threadId),
        input.requestedAt,
      );
      this.#rows.remove(sealed.rows);
      for (const { table, key, columns } of sealed.quotes) this.#clearQuote(table, key, columns);
      for (const title of sealed.titles) this.#setTitle({ ...title, titleRef: null });
      this.#rewriteQuotes(input, input.skillEvidence, new Set(mentioned));
      for (const { table, key } of sealed.cleared) this.#clear(table, key, input.emptyPayload.ref);
      for (const { table, key } of sealed.pointers)
        this.#pointElsewhere(table, key, input.emptyPayload.ref);
      for (const place of this.#places(scope))
        this.#rebuildDerived({ ...input, threadId: place.threadId }, place.sequences);
      const hold = this.#database.prepare(
        "INSERT INTO chat_deletion_payloads (deletion_id, payload_ref) VALUES (?, ?)",
      );
      const mark = this.#database.prepare(
        "UPDATE payloads SET lifecycle_state = 'trashed' WHERE ref = ?",
      );
      const used = this.#stillUsed(mentioned, new Set(copies));
      for (const ref of mentioned) {
        if (used.has(ref) || keptUploadUses(this.#database, ref)) continue;
        hold.run(input.deletionId, ref);
        mark.run(ref);
      }
      return this.#required(input.ownerId, input.agentId, input.deletionId);
    })();
  }

  restore(
    input: ChatDeletionScope & {
      readonly deletionId: string;
      readonly bundle: string;
      readonly skillEvidence: readonly RewrittenQuotes[];
      readonly settledAt: string;
    },
  ): ChatDeletionRecord {
    return this.#database.transaction(() => {
      const record = this.#inTrash(input.ownerId, input.agentId, input.deletionId);
      const sealed = JSON.parse(input.bundle) as SealedRounds;
      this.#database
        .prepare(
          `UPDATE payloads SET lifecycle_state = 'active' WHERE ref IN (
            SELECT payload_ref FROM chat_deletion_payloads WHERE deletion_id = @deletionId
            EXCEPT SELECT payload_ref FROM chat_deletion_payloads WHERE deletion_id <> @deletionId)`,
        )
        .run({ deletionId: input.deletionId });
      makeRoomForVersions(
        this.#database,
        sealed.rows.tables
          .filter(({ table }) => table === "thread_artifacts")
          .flatMap(({ rows }) => rows),
      );
      const historyIsWhole = !this.#overlapped(record, input);
      this.#rows.restore({
        tables: sealed.rows.tables
          .filter(({ table }) => historyIsWhole || !HISTORY_TABLES.has(table))
          .map((bundled) => this.#withoutPurgedCopies(bundled))
          .map(({ table, rows }) =>
            table === "soul_proposals"
              ? {
                  table,
                  rows: rows.map((row) =>
                    besideWaitingProposal(this.#database, row, input.settledAt),
                  ),
                }
              : { table, rows },
          ),
        detached: [
          ...sealed.rows.detached,
          ...sealed.cleared,
          ...sealed.quotes,
          ...this.#withPayloadHere(sealed.pointers),
        ],
      });
      for (const title of sealed.titles) this.#setTitle(title);
      this.#rewriteQuotes(input, input.skillEvidence);
      this.#markSources(this.#restoredMessageIds(sealed), 0);
      this.#database
        .prepare("UPDATE chat_deletion_memories SET applied_at = NULL WHERE deletion_id = ?")
        .run(input.deletionId);
      this.#database
        .prepare("UPDATE chat_deletion_files SET moved_at = NULL WHERE deletion_id = ?")
        .run(input.deletionId);
      this.#dropWaitingPrompts(input);
      const restored = this.#restoredSequences(sealed);
      for (const [threadId, sequences] of restored)
        this.#rebuildDerived({ ...input, threadId }, sequences);
      this.#settle(record, "restored", input.settledAt);
      this.#announce(input, "thread.rounds_restored", [...restored.keys()], input.settledAt);
      return this.#required(input.ownerId, input.agentId, input.deletionId);
    })();
  }

  purge(
    input: ChatDeletionScope & {
      readonly deletionId: string;
      readonly settledAt: string;
    },
  ): ChatDeletionRecord {
    return this.#database.transaction(() => {
      const record = this.#inTrash(input.ownerId, input.agentId, input.deletionId);
      const held = this.#database
        .prepare("SELECT payload_ref FROM chat_deletion_payloads WHERE deletion_id = ?")
        .pluck()
        .all(input.deletionId) as string[];
      const forgotten = this.#purgeMemories(input.deletionId);
      this.#dropBatchOutputs(input, record.requestedAt);
      this.#dropWaitingPrompts(input);
      this.#settle(record, "purged", input.settledAt);
      this.#database
        .prepare("DELETE FROM chat_deletion_files WHERE deletion_id = ?")
        .run(input.deletionId);
      const remove = this.#database.prepare("DELETE FROM payloads WHERE ref = ?");
      this.#letGoOfCopies(held);
      for (const ref of held) remove.run(ref);
      for (const ref of forgotten) this.#detach(ref);
      const used = this.#stillUsed(forgotten);
      for (const ref of forgotten) if (!used.has(ref)) remove.run(ref);
      return this.#required(input.ownerId, input.agentId, input.deletionId);
    })();
  }

  read(ownerId: string, agentId: string, deletionId: string): ChatDeletionRecord | undefined {
    return this.#list("AND id = ?", ownerId, agentId, deletionId)[0];
  }

  trashed(ownerId: string, agentId: string): readonly ChatDeletionRecord[] {
    return this.#list("AND state = 'trashed'", ownerId, agentId);
  }

  list(ownerId: string, agentId: string): readonly ListedChatDeletion[] {
    const messages = this.#database
      .prepare(
        `SELECT m.message_id FROM chat_deletion_messages m JOIN chat_deletions d
          ON d.id = m.deletion_id AND d.thread_id = m.thread_id
        WHERE m.deletion_id = ? ORDER BY m.message_id`,
      )
      .pluck();
    return (
      this.#database
        .prepare(
          `SELECT id, state, forget_memories AS forgetMemories, delete_files AS deleteFiles,
            requested_at AS requestedAt, purge_at AS purgeAt
          FROM chat_deletions WHERE owner_id = ? AND agent_id = ? ORDER BY requested_at, id`,
        )
        .all(ownerId, agentId) as (Omit<
        ListedChatDeletion,
        "messageIds" | "forgetMemories" | "deleteFiles"
      > & { readonly forgetMemories: 0 | 1; readonly deleteFiles: 0 | 1 })[]
    ).map(({ forgetMemories, deleteFiles, ...deletion }) => ({
      ...deletion,
      forgetMemories: forgetMemories === 1,
      deleteFiles: deleteFiles === 1,
      messageIds: messages.all(deletion.id) as string[],
    }));
  }

  present(input: ChatDeletionSelection): readonly string[] {
    return this.#database
      .prepare(
        `SELECT id FROM thread_messages WHERE owner_id = ? AND agent_id = ?
          AND id IN (SELECT value FROM json_each(?)) ORDER BY id`,
      )
      .pluck()
      .all(input.ownerId, input.agentId, JSON.stringify(input.messageIds)) as string[];
  }

  due(ownerId: string, agentId: string, at: string): readonly ChatDeletionRecord[] {
    return this.#list("AND state = 'trashed' AND purge_at <= ?", ownerId, agentId, at);
  }

  memoryChanges(ownerId: string, agentId: string): readonly ChatDeletionMemoryChange[] {
    return this.#database
      .prepare(
        `SELECT m.deletion_id AS deletionId, m.memory_id AS memoryId, m.change,
          CASE d.state WHEN 'trashed' THEN 'delete' ELSE 'put-back' END AS direction,
          m.before_status AS beforeStatus, m.before_content_ref AS beforeContentRef, m.before_stance AS beforeStance,
          m.after_content_ref AS afterContentRef, m.after_stance AS afterStance
        FROM chat_deletion_memories m JOIN chat_deletions d ON d.id = m.deletion_id
        WHERE d.owner_id = ? AND d.agent_id = ? AND m.applied_at IS NULL
          AND d.state IN ('trashed', 'restored')
        ORDER BY d.requested_at, m.memory_id`,
      )
      .all(ownerId, agentId) as ChatDeletionMemoryChange[];
  }

  memoryChanged(input: {
    readonly deletionId: string;
    readonly memoryId: string;
    readonly appliedAt: string;
  }): void {
    this.#database
      .prepare(
        `UPDATE chat_deletion_memories SET applied_at = ?
        WHERE deletion_id = ? AND memory_id = ? AND applied_at IS NULL`,
      )
      .run(input.appliedAt, input.deletionId, input.memoryId);
  }

  fileMoves(ownerId: string, agentId: string): readonly ChatDeletionFileMove[] {
    const waiting = this.#database
      .prepare(
        `SELECT DISTINCT d.id AS deletionId,
          CASE d.state WHEN 'trashed' THEN 'delete' ELSE 'put-back' END AS direction
        FROM chat_deletion_files f JOIN chat_deletions d ON d.id = f.deletion_id
        WHERE d.owner_id = ? AND d.agent_id = ? AND f.moved_at IS NULL
        ORDER BY d.requested_at, d.id`,
      )
      .all(ownerId, agentId) as Omit<ChatDeletionFileMove, "files">[];
    const files = this.#database.prepare(
      `SELECT path, sha256, size_bytes AS sizeBytes FROM chat_deletion_files
      WHERE deletion_id = ? AND moved_at IS NULL ORDER BY path`,
    );
    return waiting.map((move) => ({
      ...move,
      files: files.all(move.deletionId) as ComputerFileRemoval[],
    }));
  }

  filesMoved(input: { readonly deletionId: string; readonly movedAt: string }): void {
    this.#database.transaction(() => {
      this.#database
        .prepare(
          `DELETE FROM chat_deletion_files WHERE deletion_id = @deletionId AND EXISTS (
            SELECT 1 FROM chat_deletions WHERE id = @deletionId AND state = 'restored')`,
        )
        .run({ deletionId: input.deletionId });
      this.#database
        .prepare(
          "UPDATE chat_deletion_files SET moved_at = ? WHERE deletion_id = ? AND moved_at IS NULL",
        )
        .run(input.movedAt, input.deletionId);
    })();
  }

  #recordFiles({ deletionId, files }: TrashRoundsInput): void {
    const add = this.#database.prepare(
      `INSERT OR IGNORE INTO chat_deletion_files (deletion_id, path, sha256, size_bytes, moved_at)
      VALUES (?, ?, ?, ?, NULL)`,
    );
    for (const { path, sha256, sizeBytes } of files.removals)
      add.run(deletionId, path, sha256, sizeBytes);
  }

  #recordMemories({ deletionId, memories }: TrashRoundsInput): void {
    const add = this.#database.prepare(
      `INSERT INTO chat_deletion_memories (deletion_id, memory_id, change, before_status,
        before_content_ref, before_stance, after_content_ref, after_stance, applied_at)
      SELECT @deletionId, id, @change, status, content_ref, stance, COALESCE(@contentRef, content_ref),
        CASE WHEN @contentRef IS NULL THEN stance ELSE @stance END, NULL
      FROM memory_records WHERE id = @memoryId`,
    );
    for (const memoryId of memories.forget)
      add.run({ deletionId, memoryId, change: "forgotten", contentRef: null, stance: null });
    for (const { memoryId, contentRef, stance } of memories.reword)
      add.run({ deletionId, memoryId, change: "reworded", contentRef, stance });
  }

  #quotes(eventIds: readonly number[]): readonly DetachedReference[] {
    return (
      this.#database
        .prepare(
          `SELECT rowid AS id, quote_ref AS quoteRef FROM memory_history_events
          WHERE rowid IN (SELECT value FROM json_each(?)) AND quote_ref IS NOT NULL ORDER BY rowid`,
        )
        .all(JSON.stringify(eventIds)) as { id: number; quoteRef: string }[]
    ).map(({ id, quoteRef }) => ({
      table: "memory_history_events",
      key: { rowid: id },
      columns: { quote_ref: quoteRef },
    }));
  }

  #standingQuotes(threadIds: readonly string[]): readonly DetachedReference[] {
    return ["subthread_timers", "condition_tasks"].flatMap((table) =>
      (
        this.#database
          .prepare(
            `SELECT id, owner_words_ref AS words FROM ${quoted(table)}
            WHERE thread_id IN (SELECT value FROM json_each(?)) AND owner_words_ref IS NOT NULL
            ORDER BY id`,
          )
          .all(JSON.stringify(threadIds)) as { id: string; words: string }[]
      ).map(({ id, words }) => ({ table, key: { id }, columns: { owner_words_ref: words } })),
    );
  }

  #titlesFrom(scope: RoundScope): readonly ChatTitle[] {
    return this.#database
      .prepare(
        `SELECT id AS threadId, title_ref AS titleRef FROM threads
        WHERE id IN (SELECT value FROM json_each(@places))
          AND id NOT IN (SELECT value FROM json_each(@dispatched))
          AND title_source = 'automatic' AND title_ref IS NOT NULL
          AND (
            SELECT id FROM thread_messages
            WHERE thread_id = threads.id AND role = 'owner' AND message_status = 'committed'
            ORDER BY sequence LIMIT 1
          ) IN (SELECT value FROM json_each(@messages))
        ORDER BY id`,
      )
      .all({
        places: JSON.stringify(this.#places(scope).map(({ threadId }) => threadId)),
        dispatched: JSON.stringify(scope.dispatchedThreadIds),
        messages: JSON.stringify(scope.messageIds),
      }) as ChatTitle[];
  }

  #setTitle({
    threadId,
    titleRef,
  }: {
    readonly threadId: string;
    readonly titleRef: string | null;
  }) {
    const current = this.#database
      .prepare("SELECT title_ref AS titleRef, title_source AS source FROM threads WHERE id = ?")
      .get(threadId) as { titleRef: string | null; source: string | null } | undefined;
    if (current?.source !== "owner") {
      this.#database
        .prepare(
          `UPDATE threads SET title_ref = ?, title_source = ?, title_revision = title_revision + 1
          WHERE id = ?`,
        )
        .run(titleRef, titleRef === null ? null : "automatic", threadId);
    }
    const unused =
      titleRef === null ? null : current?.source === "owner" ? titleRef : current?.titleRef;
    if (unused && !this.#stillUsed([unused]).has(unused))
      this.#database.prepare("DELETE FROM payloads WHERE ref = ?").run(unused);
  }

  #rewriteQuotes(
    scope: ChatDeletionScope,
    rewritten: readonly RewrittenQuotes[],
    held: ReadonlySet<string> = new Set(),
  ): void {
    const remove = this.#database.prepare("DELETE FROM payloads WHERE ref = ?");
    for (const { payload, ...version } of rewritten) {
      this.#addPayload(scope, payload);
      if (!pointAtQuotes(this.#database, version, payload.ref))
        throw new ChatDeletionError("CHAT_DELETION_CHANGED");
      if (
        !held.has(version.evidenceRef) &&
        !this.#stillUsed([version.evidenceRef]).has(version.evidenceRef)
      )
        remove.run(version.evidenceRef);
    }
  }

  #checkSkillTrials(input: ChatDeletionSelection, scope: RoundScope): void {
    const chosen = new Set(input.skillTrials?.ids);
    const trials = this.#database
      .prepare(
        `SELECT id, state FROM skill_trials WHERE owner_id = ? AND agent_id = ?
          AND (run_id IN (SELECT value FROM json_each(?)) OR id IN (SELECT value FROM json_each(?)))`,
      )
      .all(
        input.ownerId,
        input.agentId,
        JSON.stringify(scope.runIds),
        JSON.stringify([...chosen]),
      ) as { id: string; state: string }[];
    if (trials.length !== chosen.size || trials.some(({ id }) => !chosen.has(id)))
      throw new ChatDeletionError("CHAT_DELETION_CHANGED");
    if (trials.some(({ state }) => state === "running"))
      throw new ChatDeletionError("CHAT_DELETION_ROUND_RUNNING");
  }

  #clearQuote(table: string, key: StoredRow, columns: StoredRow): void {
    const assign = Object.keys(columns).map((name) => `${quoted(name)} = NULL`);
    const match = Object.keys(key).map((name) => `${quoted(name)} = ?`);
    this.#database
      .prepare(`UPDATE ${quoted(table)} SET ${assign.join(", ")} WHERE ${match.join(" AND ")}`)
      .run(...Object.values(key));
  }

  #markSources(messageIds: readonly string[], deleted: 0 | 1): void {
    this.#database
      .prepare(
        `UPDATE memory_provenance SET source_deleted = ? WHERE source_id IN (
          SELECT content_ref FROM thread_messages WHERE id IN (SELECT value FROM json_each(?)))`,
      )
      .run(deleted, JSON.stringify(messageIds));
  }

  #saidBetween(scope: RoundScope): { readonly from: string; readonly until: string } {
    return this.#database
      .prepare(
        `SELECT min(committed_at) AS "from", max(committed_at) AS "until" FROM thread_messages
        WHERE id IN (SELECT value FROM json_each(?))`,
      )
      .get(JSON.stringify(scope.messageIds)) as { from: string; until: string };
  }

  #standing(threadIds: readonly string[]): ChatDeletionEvidence["standing"] {
    return this.#database
      .prepare(
        `SELECT thread_id AS threadId, matter, CASE
            WHEN thread_id IN (SELECT thread_id FROM project_coordinators) THEN 'project'
            ELSE 'timer' END AS kind
        FROM subthreads
        WHERE thread_id IN (SELECT value FROM json_each(?))
          AND thread_id NOT IN (SELECT thread_id FROM project_lines)
        ORDER BY created_at, thread_id`,
      )
      .all(JSON.stringify(threadIds)) as {
      threadId: string;
      matter: string;
      kind: "timer" | "project";
    }[];
  }

  #announce(
    input: ChatDeletionScope & {
      readonly deletionId: string;
    },
    eventType: string,
    threadIds: readonly string[],
    occurredAt: string,
  ): void {
    const revision = this.#database
      .prepare("UPDATE threads SET revision = revision + 1 WHERE id = ? RETURNING revision")
      .pluck();
    const mark = this.#database.prepare(
      `INSERT INTO chat_deletion_marks (thread_id, revision) VALUES (?, ?)
      ON CONFLICT (thread_id) DO UPDATE SET revision = excluded.revision`,
    );
    const start = latestServiceStart(this.#database, input, () => {
      throw new Error("CHAT_DELETION_DEPLOYMENT_MISSING");
    });
    for (const threadId of threadIds) {
      const threadRevision = Number(revision.get(threadId));
      mark.run(threadId, threadRevision);
      appendThreadGatewayEventInTransaction(this.#database, {
        ownerId: input.ownerId,
        agentId: input.agentId,
        start,
        eventId: `thread-event:${randomUUID()}`,
        threadId: createThreadId(threadId),
        threadRevision,
        commandId: input.deletionId,
        commandType: eventType,
        resultRef: null,
        committedAt: occurredAt,
      });
    }
  }

  #dropBatchOutputs(scope: ChatDeletionScope, since: string): void {
    const outputs = this.#database
      .prepare(
        `SELECT output_ref FROM memory_change_batches
        WHERE owner_id = ? AND agent_id = ? AND output_ref IS NOT NULL
          AND COALESCE(finished_at, started_at) >= ?`,
      )
      .pluck()
      .all(scope.ownerId, scope.agentId, since) as string[];
    const forget = this.#database.prepare(
      "UPDATE memory_change_batches SET output_ref = NULL WHERE output_ref = ?",
    );
    const remove = this.#database.prepare("DELETE FROM payloads WHERE ref = ?");
    for (const ref of outputs) forget.run(ref);
    const used = this.#stillUsed(outputs);
    for (const ref of outputs) if (!used.has(ref)) remove.run(ref);
  }

  #dropWaitingPrompts(scope: ChatDeletionScope): void {
    const refs = this.#registeredTables().flatMap(([table, entry]) => {
      if (entry.handling !== "dropped") return [];
      const rows = this.#database
        .prepare(
          `DELETE FROM ${quoted(table)} WHERE owner_id = ? AND agent_id = ?
          RETURNING ${entry.payloads.map(quoted).join(", ")}`,
        )
        .all(scope.ownerId, scope.agentId) as Record<string, string | null>[];
      return rows.flatMap((row) => Object.values(row).filter((ref) => ref !== null));
    });
    const used = this.#stillUsed(refs);
    const remove = this.#database.prepare("DELETE FROM payloads WHERE ref = ?");
    for (const ref of refs) if (!used.has(ref)) remove.run(ref);
  }

  #purgeMemories(deletionId: string): readonly string[] {
    const changes = this.#database
      .prepare(
        `SELECT memory_id AS memoryId, change, before_content_ref AS contentRef
        FROM chat_deletion_memories WHERE deletion_id = ?`,
      )
      .all(deletionId) as { memoryId: string; change: string; contentRef: string }[];
    const forgotten = JSON.stringify(
      changes.filter(({ change }) => change === "forgotten").map(({ memoryId }) => memoryId),
    );
    const people = this.#database
      .prepare(
        `SELECT DISTINCT person_id FROM memory_person_mentions
        WHERE memory_id IN (SELECT value FROM json_each(?))`,
      )
      .pluck()
      .all(forgotten) as string[];
    const rows = this.#rows.collect([
      {
        table: "memory_records",
        where: "id IN (SELECT value FROM json_each(?))",
        parameters: [forgotten],
      },
    ]);
    const refs = new Set([
      ...changes.map(({ contentRef }) => contentRef),
      ...this.#payloadRefs({ version: 1, rows, cleared: [], quotes: [], titles: [], skills: [] }),
    ]);
    this.#rows.remove(rows);
    this.#database
      .prepare("DELETE FROM chat_deletion_memories WHERE deletion_id = ?")
      .run(deletionId);
    const removePerson = this.#database.prepare(
      `DELETE FROM memory_people WHERE id = ?
        AND NOT EXISTS (SELECT 1 FROM memory_person_mentions WHERE person_id = memory_people.id)`,
    );
    for (const person of people) removePerson.run(person);
    return [...refs];
  }

  #pointersTo(refs: readonly string[]): readonly DetachedReference[] {
    return this.#registeredTables().flatMap(([table, entry]) =>
      "pointer" in entry && entry.pointer
        ? this.#rows.pointingAt(table, entry.pointer.column, refs)
        : [],
    );
  }

  #pointElsewhere(table: string, key: StoredRow, emptyRef: string): void {
    const entry = this.#registry[table];
    if (!entry || !("pointer" in entry) || !entry.pointer)
      throw new TypeError(`${table} does not point at text`);
    const { column, becomes } = entry.pointer;
    const match = Object.keys(key).map((name) => `${quoted(name)} IS ?`);
    this.#database
      .prepare(`UPDATE ${quoted(table)} SET ${quoted(column)} = ? WHERE ${match.join(" AND ")}`)
      .run(becomes === "null" ? null : emptyRef, ...Object.values(key));
  }

  #withPayloadHere(pointers: readonly DetachedReference[]): readonly DetachedReference[] {
    const here = this.#payloadsHere(pointers.flatMap(({ columns }) => Object.values(columns)));
    return pointers.filter(({ columns }) =>
      Object.values(columns).every((ref) => here.has(String(ref))),
    );
  }

  #payloadsHere(refs: readonly StoredValue[]): ReadonlySet<string> {
    return new Set(
      this.#database
        .prepare("SELECT ref FROM payloads WHERE ref IN (SELECT value FROM json_each(?))")
        .pluck()
        .all(JSON.stringify(refs)) as string[],
    );
  }

  #withoutPurgedCopies({ table, rows }: BundledRows): BundledRows {
    if (!COPY_TABLES.has(table)) return { table, rows };
    const here = this.#payloadsHere(rows.map((row) => row["payload_ref"] ?? null));
    const gone = (row: StoredRow) =>
      row["payload_ref"] !== null && !here.has(String(row["payload_ref"]));
    return {
      table,
      rows:
        table === "trace_events"
          ? rows.map((row) => (gone(row) ? { ...row, payload_ref: null } : row))
          : rows.filter((row) => !gone(row)),
    };
  }

  #letGoOfCopies(refs: readonly string[]): void {
    const wanted = JSON.stringify(refs);
    this.#database
      .prepare(
        `DELETE FROM chat_deletion_payloads
        WHERE payload_ref IN (SELECT value FROM json_each(?))`,
      )
      .run(wanted);
    this.#database
      .prepare(
        `DELETE FROM run_payload_artifacts
        WHERE payload_ref IN (SELECT value FROM json_each(?))`,
      )
      .run(wanted);
    this.#database
      .prepare(
        `DELETE FROM subthread_exchanges
        WHERE text_ref IN (SELECT value FROM json_each(?))`,
      )
      .run(wanted);
    this.#database
      .prepare(
        `UPDATE trace_events SET payload_ref = NULL
        WHERE payload_ref IN (SELECT value FROM json_each(?))`,
      )
      .run(wanted);
  }

  #detach(ref: string): void {
    for (const { table, column, required } of this.#referenceColumns()) {
      if (required === 1) continue;
      const where = `${quoted(table)}.${quoted(column)} = ?`;
      this.#database
        .prepare(`UPDATE OR IGNORE ${quoted(table)} SET ${quoted(column)} = NULL WHERE ${where}`)
        .run(ref);
      this.#database.prepare(`DELETE FROM ${quoted(table)} WHERE ${where}`).run(ref);
    }
  }

  #restoredMessageIds(sealed: SealedRounds): readonly string[] {
    return sealed.rows.tables
      .filter(({ table }) => table === "thread_messages")
      .flatMap(({ rows }) => rows.map((row) => String(row["id"])));
  }

  #list(condition: string, ...parameters: readonly string[]): readonly ChatDeletionRecord[] {
    return this.#database
      .prepare(
        `SELECT id, thread_id AS threadId, state, round_count AS roundCount,
          first_sequence AS firstSequence, memory_count AS memoryCount, file_count AS fileCount,
          said_from AS saidFrom, said_until AS saidUntil, bundle_ref AS bundleRef, requested_at AS requestedAt,
          purge_at AS purgeAt, settled_at AS settledAt,
          (SELECT count(*) FROM chat_deletion_files f WHERE f.deletion_id = chat_deletions.id)
            AS computerFiles
        FROM chat_deletions WHERE owner_id = ? AND agent_id = ? ${condition}
        ORDER BY requested_at DESC, id`,
      )
      .all(...parameters) as ChatDeletionRecord[];
  }

  #required(ownerId: string, agentId: string, deletionId: string): ChatDeletionRecord {
    const record = this.read(ownerId, agentId, deletionId);
    if (record === undefined) throw new ChatDeletionError("CHAT_DELETION_NOT_FOUND");
    return record;
  }

  #inTrash(ownerId: string, agentId: string, deletionId: string): ChatDeletionRecord {
    const record = this.#required(ownerId, agentId, deletionId);
    if (record.state !== "trashed") throw new ChatDeletionError("CHAT_DELETION_NOT_IN_TRASH");
    return record;
  }

  #restoredSequences(sealed: SealedRounds): ReadonlyMap<string, readonly number[]> {
    const sequences = new Map<string, number[]>();
    for (const { table, rows } of sealed.rows.tables) {
      if (table !== "thread_messages") continue;
      for (const row of rows) {
        const threadId = String(row["thread_id"]);
        sequences.set(threadId, [...(sequences.get(threadId) ?? []), Number(row["sequence"])]);
      }
    }
    return sequences;
  }

  #places(scope: RoundScope): RoundScope["elsewhere"] {
    return [{ threadId: scope.threadId, sequences: scope.sequences }, ...scope.elsewhere];
  }

  #settle(record: ChatDeletionRecord, state: ChatDeletionState, settledAt: string): void {
    this.#database
      .prepare("DELETE FROM chat_deletion_payloads WHERE deletion_id = ?")
      .run(record.id);
    this.#database
      .prepare(
        "UPDATE chat_deletions SET state = ?, settled_at = ?, bundle_ref = NULL WHERE id = ?",
      )
      .run(state, settledAt, record.id);
    if (record.bundleRef !== null)
      this.#database.prepare("DELETE FROM payloads WHERE ref = ?").run(record.bundleRef);
  }

  #firstSequence(scope: RoundScope): number {
    const [first] = scope.sequences;
    if (first === undefined) throw new ChatDeletionError("CHAT_DELETION_NOT_FOUND");
    return first;
  }

  #selections(input: ChatDeletionSelection, scope: RoundScope): readonly RowSelection[] {
    return this.#registeredTables().flatMap(([table, entry]) =>
      entry.handling === "taken"
        ? [
            ...entry.found.map((found) => this.#selection(input, scope, table, found)),
            ...(table === "conversation_heads" || table === "conversation_segments"
              ? [this.#laterHistory(input, scope, table)]
              : []),
          ]
        : [],
    );
  }

  #selection(
    input: ChatDeletionSelection,
    scope: RoundScope,
    table: string,
    found: RoundColumn,
  ): RowSelection {
    const values = {
      run: scope.runIds,
      message: scope.messageIds,
      "dispatched-thread": scope.dispatchedThreadIds,
      "skill-trial": input.skillTrials?.ids ?? [],
    }[found.holds];
    const where = found.at === undefined ? quoted(found.column) : `${quoted(found.column)} ->> ?`;
    const owned =
      found.ownerFrom === "run"
        ? `${quoted(found.column)} IN (SELECT id FROM runs WHERE owner_id = ? AND agent_id = ?)`
        : "owner_id = ? AND agent_id = ?";
    return {
      table,
      where: `${owned}
        AND ${where} IN (SELECT value FROM json_each(?))`,
      parameters: [
        input.ownerId,
        input.agentId,
        ...(found.at === undefined ? [] : [found.at]),
        JSON.stringify(values),
      ],
    };
  }

  #laterHistory(input: ChatDeletionSelection, scope: RoundScope, table: string): RowSelection {
    return {
      table,
      where: `owner_id = ? AND agent_id = ? AND run_id IN (SELECT value FROM json_each(?))`,
      parameters: [input.ownerId, input.agentId, JSON.stringify(scope.laterRunIds)],
    };
  }

  #overlapped(record: ChatDeletionRecord, scope: ChatDeletionScope): boolean {
    return (
      this.#database
        .prepare(
          `SELECT 1 FROM chat_deletions WHERE owner_id = ? AND agent_id = ? AND id <> ?
            AND (state = 'trashed' OR (state = 'purged' AND settled_at >= ?)) LIMIT 1`,
        )
        .get(scope.ownerId, scope.agentId, record.id, record.requestedAt) !== undefined
    );
  }

  #copiesOf(input: ChatDeletionSelection, scope: RoundScope): readonly string[] {
    const inLaterHistory = this.#database
      .prepare(
        `SELECT payload_ref FROM run_payload_artifacts
        WHERE owner_id = ? AND agent_id = ? AND run_id IN (SELECT value FROM json_each(?))
          AND (purpose = 'runtime_history' OR operation_key LIKE 'compaction:%')`,
      )
      .pluck()
      .all(input.ownerId, input.agentId, JSON.stringify(scope.laterRunIds)) as string[];
    return [...new Set([...inLaterHistory, ...(input.copyRefs ?? [])])];
  }

  #clearedColumns(input: ChatDeletionSelection, scope: RoundScope): readonly DetachedReference[] {
    return this.#registeredTables().flatMap(([table, entry]) => {
      if (entry.handling !== "cleared") return [];
      const columns = Object.keys(entry.columns);
      return entry.found.flatMap((found) => {
        const selection =
          table === "triggers"
            ? {
                table,
                where: `owner_id = ? AND agent_id = ? AND id IN (
                  SELECT trigger_id FROM runs WHERE id IN (SELECT value FROM json_each(?)))`,
                parameters: [input.ownerId, input.agentId, JSON.stringify(scope.runIds)],
              }
            : this.#selection(input, scope, table, found);
        return (
          this.#database
            .prepare(
              `SELECT id, ${columns.map(quoted).join(", ")} FROM ${quoted(table)}
              WHERE ${selection.where} ORDER BY id`,
            )
            .all(...selection.parameters) as Record<string, string | null>[]
        ).map(({ id, ...values }) => ({ table, key: { id: id ?? null }, columns: values }));
      });
    });
  }

  #clear(table: string, key: StoredRow, emptyRef: string): void {
    const entry = this.#registry[table];
    if (entry?.handling !== "cleared") throw new TypeError(`${table} is not cleared`);
    const names = Object.keys(entry.columns);
    const replacements = { null: null, "blank-payload": emptyRef, "deleted-label": DELETED_LABEL };
    this.#database
      .prepare(
        `UPDATE ${quoted(table)} SET ${names.map((name) => `${quoted(name)} = ?`).join(", ")}
        WHERE id = ?`,
      )
      .run(
        ...names.map((name) => replacements[entry.columns[name] as keyof typeof replacements]),
        key["id"],
      );
  }

  #rebuildDerived(
    place: { readonly ownerId: string; readonly agentId: string; readonly threadId: string },
    sequences: readonly number[],
  ): void {
    const overlapping = `thread_id = ? AND EXISTS (
      SELECT 1 FROM json_each(?) changed
      WHERE changed.value BETWEEN first_sequence AND last_sequence)`;
    const parameters = [place.threadId, JSON.stringify(sequences)];
    const changed = sequences.map((sequence) => ({ first: sequence, last: sequence }));
    const summaries = this.#database
      .prepare(
        `DELETE FROM memory_episodes WHERE ${overlapping}
        RETURNING content_ref AS ref, source, first_sequence AS "first", last_sequence AS "last"`,
      )
      .all(...parameters) as (SequenceRange & { ref: string; source: string })[];
    const turns = this.#database
      .prepare(
        `DELETE FROM conversation_turns WHERE ${overlapping}
        RETURNING first_sequence AS "first", last_sequence AS "last"`,
      )
      .all(...parameters) as SequenceRange[];
    const removePayload = this.#database.prepare("DELETE FROM payloads WHERE ref = ?");
    const used = this.#stillUsed(summaries.map(({ ref }) => ref));
    for (const { ref } of summaries) if (!used.has(ref)) removePayload.run(ref);
    const summarized = joinedRanges([
      ...summaries.filter(({ source }) => source === "day_summary"),
      ...changed,
    ]);
    dropEmptyRebuilds(this.#database, place.threadId);
    reopenSummaryBatches(this.#database, place, summarized);
    requestRebuild(this.#database, place, "summary", summarized);
    requestRebuild(this.#database, place, "index", joinedRanges([...turns, ...changed]));
  }

  #payloadRefs(
    sealed: Omit<SealedRounds, "pointers">,
    others: readonly string[] = [],
  ): readonly string[] {
    const texts = new Set(others);
    const add = (row: StoredRow) => {
      for (const value of Object.values(row)) if (typeof value === "string") texts.add(value);
    };
    for (const { rows } of sealed.rows.tables) rows.forEach(add);
    for (const { columns } of [...sealed.cleared, ...sealed.quotes]) add(columns);
    for (const { titleRef } of sealed.titles) texts.add(titleRef);
    return this.#database
      .prepare(
        "SELECT ref FROM payloads WHERE ref IN (SELECT value FROM json_each(?)) ORDER BY ref",
      )
      .pluck()
      .all(JSON.stringify([...texts])) as string[];
  }

  #stillUsed(
    refs: readonly string[],
    copies: ReadonlySet<string> = new Set(),
  ): ReadonlySet<string> {
    const used = new Set<string>();
    if (refs.length === 0) return used;
    const wanted = JSON.stringify(refs);
    const sizes = new Map<string, number>();
    for (const { table, column } of this.#referenceColumns()) {
      const size =
        sizes.get(table) ??
        (this.#database
          .prepare(`SELECT count(*) FROM ${quoted(table)}`)
          .pluck()
          .get() as number);
      sizes.set(table, size);
      if (size === 0) continue;
      const compared = refs.length > size ? `+${quoted(column)}` : quoted(column);
      const found = this.#database
        .prepare(
          `SELECT DISTINCT ${quoted(column)} FROM ${quoted(table)}
          WHERE ${compared} IN (SELECT value FROM json_each(?))`,
        )
        .pluck()
        .iterate(wanted) as IterableIterator<string>;
      const holdsCopies = COPY_TABLES.has(table);
      for (const ref of found) if (!holdsCopies || !copies.has(ref)) used.add(ref);
    }
    return used;
  }

  #columns:
    | readonly { readonly table: string; readonly column: string; readonly required: 0 | 1 }[]
    | undefined;

  #referenceColumns() {
    this.#columns ??= this.#database
      .prepare(
        `SELECT t.name AS "table", c.name AS "column", c."notnull" AS required
        FROM pragma_table_list t JOIN pragma_table_info(t.name) c
        WHERE t.schema = 'main' AND t.type = 'table'
          AND t.name NOT IN ('payloads', 'chat_deletion_payloads') AND t.name NOT LIKE 'sqlite_%'
          AND c.type = 'TEXT' AND c.name LIKE '%\\_ref' ESCAPE '\\'`,
      )
      .all() as { table: string; column: string; required: 0 | 1 }[];
    return this.#columns;
  }

  #addPayload(input: ChatDeletionScope, payload: PayloadRecord): void {
    this.#database
      .prepare(
        `INSERT OR IGNORE INTO payloads (
          ref, owner_id, agent_id, classification, storage_kind, ciphertext, ciphertext_path,
          content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at,
          content_type, encryption_metadata_json
        ) VALUES (?, ?, ?, ?, 'sqlite_blob', ?, NULL, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run(
        payload.ref,
        input.ownerId,
        input.agentId,
        payload.dataClassification,
        payload.ciphertext,
        payload.contentDigest,
        payload.encryption.algorithm,
        payload.encryption.keyRef,
        payload.createdAt,
        payload.contentType,
        JSON.stringify(payload.encryption),
      );
  }
}
