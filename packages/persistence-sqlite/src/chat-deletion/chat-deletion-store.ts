import { createHash } from "node:crypto";
import type { PayloadRecord } from "@himawari-agent/application";
import type Database from "better-sqlite3";
import {
  CHAT_CONTENT_REGISTRY,
  type ChatContentHandling,
  type RoundColumn,
} from "./chat-content-registry.js";
import {
  dropEmptyRebuilds,
  joinedRanges,
  reopenSummaryBatches,
  requestRebuild,
  type SequenceRange,
} from "./rebuild-ranges.js";
import { readRoundScope, type RoundScope, type RoundScopeInput } from "./round-scope.js";
import {
  type DetachedReference,
  type RowBundle,
  RowBundleStore,
  type RowSelection,
  type StoredRow,
} from "./row-bundle.js";

export type ChatDeletionState = "trashed" | "restored" | "purged";

export interface ChatDeletionRecord {
  readonly id: string;
  readonly threadId: string;
  readonly state: ChatDeletionState;
  readonly roundCount: number;
  readonly firstSequence: number;
  readonly bundleRef: string | null;
  readonly requestedAt: string;
  readonly purgeAt: string;
  readonly settledAt: string | null;
}

export interface CollectedRounds {
  readonly scope: RoundScope;
  readonly bundle: string;
  readonly digest: string;
}

export interface TrashRoundsInput extends RoundScopeInput {
  readonly deletionId: string;
  readonly digest: string;
  readonly bundle: PayloadRecord;
  readonly emptyPayload: PayloadRecord;
  readonly requestedAt: string;
  readonly purgeAt: string;
}

export class ChatDeletionError extends Error {
  readonly code:
    | "CHAT_DELETION_NOT_FOUND"
    | "CHAT_DELETION_ROUND_RUNNING"
    | "CHAT_DELETION_CHANGED"
    | "CHAT_DELETION_NOT_IN_TRASH";
  constructor(code: ChatDeletionError["code"]) {
    super(code);
    this.name = "ChatDeletionError";
    this.code = code;
  }
}

interface SealedRounds {
  readonly version: 1;
  readonly rows: RowBundle;
  readonly cleared: readonly DetachedReference[];
}

const DELETED_LABEL = JSON.stringify({
  zh: "内容已随聊天删除",
  en: "Content deleted with the chat",
  ja: "内容はチャットと一緒に削除されました",
});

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

  scope(input: RoundScopeInput): RoundScope {
    const scope = readRoundScope(this.#database, input);
    if (scope === undefined) throw new ChatDeletionError("CHAT_DELETION_NOT_FOUND");
    return scope;
  }

  collect(input: RoundScopeInput): CollectedRounds {
    return this.#database.transaction(() => {
      const scope = this.scope(input);
      if (scope.unfinishedRunIds.length > 0)
        throw new ChatDeletionError("CHAT_DELETION_ROUND_RUNNING");
      const sealed: SealedRounds = {
        version: 1,
        rows: this.#rows.collect(this.#selections(input, scope)),
        cleared: this.#clearedColumns(input, scope),
      };
      const bundle = JSON.stringify(sealed);
      return { scope, bundle, digest: createHash("sha256").update(bundle).digest("hex") };
    })();
  }

  trash(input: TrashRoundsInput): ChatDeletionRecord {
    return this.#database.transaction(() => {
      const existing = this.read(input.ownerId, input.agentId, input.deletionId);
      if (existing) return existing;
      const { scope, bundle, digest } = this.collect(input);
      if (digest !== input.digest) throw new ChatDeletionError("CHAT_DELETION_CHANGED");
      const sealed = JSON.parse(bundle) as SealedRounds;
      this.#addPayload(input, input.bundle);
      this.#addPayload(input, input.emptyPayload);
      this.#database
        .prepare(
          `INSERT INTO chat_deletions (id, owner_id, agent_id, thread_id, state, round_count,
            first_sequence, bundle_ref, requested_at, purge_at, settled_at)
          VALUES (?, ?, ?, ?, 'trashed', ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          input.deletionId,
          input.ownerId,
          input.agentId,
          scope.threadId,
          this.#visibleRounds(scope),
          this.#firstSequence(scope),
          input.bundle.ref,
          input.requestedAt,
          input.purgeAt,
        );
      const addRound = this.#database.prepare(
        `INSERT INTO chat_deletion_rounds (deletion_id, run_id, owner_id, agent_id)
        VALUES (?, ?, ?, ?)`,
      );
      for (const runId of scope.runIds)
        addRound.run(input.deletionId, runId, input.ownerId, input.agentId);
      const mentioned = this.#payloadRefs(sealed);
      this.#rows.remove(sealed.rows);
      for (const { table, key } of sealed.cleared) this.#clear(table, key, input.emptyPayload.ref);
      this.#rebuildDerived({ ...input, threadId: scope.threadId }, scope.sequences);
      const hold = this.#database.prepare(
        "INSERT INTO chat_deletion_payloads (deletion_id, payload_ref) VALUES (?, ?)",
      );
      const mark = this.#database.prepare(
        "UPDATE payloads SET lifecycle_state = 'trashed' WHERE ref = ?",
      );
      for (const ref of mentioned) {
        if (this.#stillUsed(ref)) continue;
        hold.run(input.deletionId, ref);
        mark.run(ref);
      }
      return this.#required(input.ownerId, input.agentId, input.deletionId);
    })();
  }

  restore(input: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly deletionId: string;
    readonly bundle: string;
    readonly settledAt: string;
  }): ChatDeletionRecord {
    return this.#database.transaction(() => {
      const record = this.#inTrash(input.ownerId, input.agentId, input.deletionId);
      const sealed = JSON.parse(input.bundle) as SealedRounds;
      this.#database
        .prepare(
          `UPDATE payloads SET lifecycle_state = 'active' WHERE ref IN (
            SELECT payload_ref FROM chat_deletion_payloads WHERE deletion_id = ?)`,
        )
        .run(input.deletionId);
      this.#rows.restore({
        tables: sealed.rows.tables,
        detached: [...sealed.rows.detached, ...sealed.cleared],
      });
      this.#rebuildDerived(
        { ...input, threadId: record.threadId },
        this.#restoredSequences(sealed, record),
      );
      this.#settle(record, "restored", input.settledAt);
      return this.#required(input.ownerId, input.agentId, input.deletionId);
    })();
  }

  purge(input: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly deletionId: string;
    readonly settledAt: string;
  }): ChatDeletionRecord {
    return this.#database.transaction(() => {
      const record = this.#inTrash(input.ownerId, input.agentId, input.deletionId);
      const refs = this.#database
        .prepare("SELECT payload_ref FROM chat_deletion_payloads WHERE deletion_id = ?")
        .pluck()
        .all(input.deletionId) as string[];
      this.#settle(record, "purged", input.settledAt);
      const remove = this.#database.prepare("DELETE FROM payloads WHERE ref = ?");
      for (const ref of refs) remove.run(ref);
      return this.#required(input.ownerId, input.agentId, input.deletionId);
    })();
  }

  read(ownerId: string, agentId: string, deletionId: string): ChatDeletionRecord | undefined {
    return this.#list("AND id = ?", ownerId, agentId, deletionId)[0];
  }

  trashed(ownerId: string, agentId: string): readonly ChatDeletionRecord[] {
    return this.#list("AND state = 'trashed'", ownerId, agentId);
  }

  due(ownerId: string, agentId: string, at: string): readonly ChatDeletionRecord[] {
    return this.#list("AND state = 'trashed' AND purge_at <= ?", ownerId, agentId, at);
  }

  #list(condition: string, ...parameters: readonly string[]): readonly ChatDeletionRecord[] {
    return this.#database
      .prepare(
        `SELECT id, thread_id AS threadId, state, round_count AS roundCount,
          first_sequence AS firstSequence, bundle_ref AS bundleRef, requested_at AS requestedAt,
          purge_at AS purgeAt, settled_at AS settledAt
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

  #restoredSequences(sealed: SealedRounds, record: ChatDeletionRecord): readonly number[] {
    return sealed.rows.tables
      .filter(({ table }) => table === "thread_messages")
      .flatMap(({ rows }) => rows)
      .filter((row) => row["thread_id"] === record.threadId)
      .map((row) => Number(row["sequence"]));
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

  #visibleRounds(scope: RoundScope): number {
    const visible = this.#database
      .prepare(
        `SELECT COUNT(DISTINCT COALESCE(run_id, id)) FROM thread_messages
        WHERE thread_id = ? AND internal = 0 AND id IN (SELECT value FROM json_each(?))`,
      )
      .pluck()
      .get(scope.threadId, JSON.stringify(scope.messageIds)) as number;
    return Math.max(visible, 1);
  }

  #selections(input: RoundScopeInput, scope: RoundScope): readonly RowSelection[] {
    return Object.entries(this.#registry).flatMap(([table, entry]) =>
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
    input: RoundScopeInput,
    scope: RoundScope,
    table: string,
    found: RoundColumn,
  ): RowSelection {
    const values = {
      run: scope.runIds,
      message: scope.messageIds,
      thread: [scope.threadId],
      "dispatched-thread": scope.dispatchedThreadIds,
    }[found.holds];
    return {
      table,
      where: `owner_id = ? AND agent_id = ?
        AND ${quoted(found.column)} IN (SELECT value FROM json_each(?))`,
      parameters: [input.ownerId, input.agentId, JSON.stringify(values)],
    };
  }

  #laterHistory(input: RoundScopeInput, scope: RoundScope, table: string): RowSelection {
    return {
      table,
      where: `owner_id = ? AND agent_id = ? AND run_id IN (
        SELECT run_id FROM thread_messages
        WHERE thread_id = ? AND sequence >= ? AND run_id IS NOT NULL
      )`,
      parameters: [input.ownerId, input.agentId, scope.threadId, this.#firstSequence(scope)],
    };
  }

  #clearedColumns(input: RoundScopeInput, scope: RoundScope): readonly DetachedReference[] {
    return Object.entries(this.#registry).flatMap(([table, entry]) => {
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
    for (const { ref } of summaries) if (!this.#stillUsed(ref)) removePayload.run(ref);
    const summarized = joinedRanges([
      ...summaries.filter(({ source }) => source === "day_summary"),
      ...changed,
    ]);
    dropEmptyRebuilds(this.#database, place.threadId);
    reopenSummaryBatches(this.#database, place, summarized);
    requestRebuild(this.#database, place, "summary", summarized);
    requestRebuild(this.#database, place, "index", joinedRanges([...turns, ...changed]));
  }

  #payloadRefs(sealed: SealedRounds): readonly string[] {
    const texts = new Set<string>();
    const add = (row: StoredRow) => {
      for (const value of Object.values(row)) if (typeof value === "string") texts.add(value);
    };
    for (const { rows } of sealed.rows.tables) rows.forEach(add);
    for (const { columns } of sealed.cleared) add(columns);
    return this.#database
      .prepare(
        "SELECT ref FROM payloads WHERE ref IN (SELECT value FROM json_each(?)) ORDER BY ref",
      )
      .pluck()
      .all(JSON.stringify([...texts])) as string[];
  }

  #stillUsed(ref: string): boolean {
    return this.#referenceColumns().some(
      ({ table, column }) =>
        this.#database
          .prepare(`SELECT 1 FROM ${quoted(table)} WHERE ${quoted(column)} = ? LIMIT 1`)
          .get(ref) !== undefined,
    );
  }

  #columns: readonly { readonly table: string; readonly column: string }[] | undefined;

  #referenceColumns() {
    this.#columns ??= this.#database
      .prepare(
        `SELECT t.name AS "table", c.name AS "column"
        FROM pragma_table_list t JOIN pragma_table_info(t.name) c
        WHERE t.schema = 'main' AND t.type = 'table'
          AND t.name NOT IN ('payloads', 'chat_deletion_payloads') AND t.name NOT LIKE 'sqlite_%'
          AND c.type = 'TEXT' AND c.name LIKE '%\\_ref' ESCAPE '\\'`,
      )
      .all() as { table: string; column: string }[];
    return this.#columns;
  }

  #addPayload(input: RoundScopeInput, payload: PayloadRecord): void {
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
