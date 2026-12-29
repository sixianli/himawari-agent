import type {
  AbilityRecord,
  OwedAsk,
  OwedAskResult,
  OwedChangeRecord,
  OwedKeepResult,
  OwedRecordedInRun,
  OwedRequest,
  OwedReviewRecord,
  OwedSettleResult,
  OwedStatus,
  OwedStorePort,
  OwedThing,
  OwedUndoResult,
  OwedWriteResult,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof OwedStorePort> = Parameters<OwedStorePort[TName]>[0];

const MAX_LIMIT = 500;
const MAX_ABILITIES = 20_000;
const STATUSES: readonly OwedStatus[] = ["owed", "asked", "doing", "done", "dropped", "outdated"];
const OPEN: readonly OwedStatus[] = ["owed", "asked", "doing"];
const TERMINAL_RUNS = "('completed', 'failed', 'cancelled')";
const UNDO_KEY_PREFIX = "undo:";

const columns = `t.id, t.status, c.content_ref AS contentRef, t.seen_seq AS seenSeq, t.revision,
  (SELECT COUNT(*) FROM owed_requests r WHERE r.owed_id = t.id) AS timesRequested,
  t.created_at AS createdAt, t.updated_at AS updatedAt`;
const things = "owed_things t JOIN owed_changes c ON c.owed_id = t.id AND c.revision = t.revision";

interface ChangeRow {
  readonly owedId: string;
  readonly revision: number;
  readonly changeKey: string;
  readonly status: OwedStatus;
  readonly contentRef: string;
}

function valid(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function marks(values: readonly unknown[]): string {
  return values.map(() => "?").join(", ");
}

export class SqliteOwedOperations {
  private readonly database: Database.Database;
  private readonly fail: SqliteApplicationFailure;
  private readonly assertDiskHeadroom: () => void;

  constructor(
    database: Database.Database,
    fail: SqliteApplicationFailure,
    assertDiskHeadroom: () => void,
  ) {
    this.database = database;
    this.fail = fail;
    this.assertDiskHeadroom = assertDiskHeadroom;
  }

  execute(operation: string, payload: unknown): unknown {
    switch (operation) {
      case "owed.syncAbilities":
        return this.syncAbilities(payload as Input<"syncAbilities">);
      case "owed.record":
        return this.record(payload as Input<"record">);
      case "owed.keep":
        return this.keep(payload as Input<"keep">);
      case "owed.change":
        return this.change(payload as Input<"change">);
      case "owed.undo":
        return this.undo(payload as Input<"undo">);
      case "owed.readChange":
        return this.readChange(payload as Input<"readChange">);
      case "owed.read":
        return this.read(payload as Input<"read">);
      case "owed.list":
        return this.list(payload as Input<"list">);
      case "owed.requests":
        return this.requests(payload as Input<"requests">);
      case "owed.asks":
        return this.asks(payload as Input<"asks">);
      case "owed.ask":
        return this.ask(payload as Input<"ask">);
      case "owed.askedInRun":
        return this.askedInRun(payload as Input<"askedInRun">);
      case "owed.releaseUnsaid":
        return this.releaseUnsaid(payload as Input<"releaseUnsaid">);
      case "owed.restore":
        return this.restore(payload as Input<"restore">);
      case "owed.recordedInRuns":
        return this.recordedInRuns(payload as Input<"recordedInRuns">);
      case "owed.chose":
        return this.chose(payload as Input<"chose">);
      case "owed.markSeen":
        return this.markSeen(payload as Input<"markSeen">);
      case "owed.spokeBeforeKeeping":
        return this.spokeBeforeKeeping(payload as Input<"spokeBeforeKeeping">);
      case "owed.readReview":
        return this.readReview(payload as Input<"readReview">);
      case "owed.lastReviewedAt":
        return this.lastReviewedAt(payload as Input<"lastReviewedAt">);
      case "owed.unchecked":
        return this.unchecked(payload as Input<"unchecked">);
      case "owed.settleReview":
        return this.settleReview(payload as Input<"settleReview">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown owed operation ${operation}`);
    }
  }

  private invalid(message: string): never {
    return this.fail("PORT_INVALID_OPERATION", message);
  }

  private time(value: unknown): string {
    return valid(value) ? value : this.invalid("Owed time is invalid");
  }

  private ids(value: readonly string[]): readonly string[] {
    if (!Array.isArray(value) || value.length > MAX_LIMIT) this.invalid("Owed ids are invalid");
    return value;
  }

  private latestSeq(ownerId: string, agentId: string): number {
    const row = this.database
      .prepare(
        "SELECT COALESCE(MAX(changed_seq), 0) AS seq FROM abilities WHERE owner_id = ? AND agent_id = ?",
      )
      .get(ownerId, agentId) as { seq: number };
    return row.seq;
  }

  private abilities(ownerId: string, agentId: string): readonly AbilityRecord[] {
    return this.database
      .prepare(
        `SELECT ability_key AS key, seq, changed_seq AS changedSeq FROM abilities
         WHERE owner_id = ? AND agent_id = ? ORDER BY seq, ability_key`,
      )
      .all(ownerId, agentId) as AbilityRecord[];
  }

  private syncAbilities(input: Input<"syncAbilities">): readonly AbilityRecord[] {
    const now = this.time(input.now);
    if (!Array.isArray(input.abilities) || input.abilities.length > MAX_ABILITIES)
      this.invalid("Abilities are invalid");
    const { ownerId, agentId } = input;
    return this.database.transaction(() => {
      const known = new Map(
        (
          this.database
            .prepare(
              `SELECT ability_key AS key, fingerprint, seq FROM abilities
               WHERE owner_id = ? AND agent_id = ?`,
            )
            .all(ownerId, agentId) as { key: string; fingerprint: string; seq: number }[]
        ).map((row) => [row.key, row]),
      );
      const next = this.latestSeq(ownerId, agentId) + 1;
      const insert = this.database.prepare(
        `INSERT INTO abilities (owner_id, agent_id, ability_key, fingerprint, seq, changed_seq,
           first_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      const update = this.database.prepare(
        `UPDATE abilities SET fingerprint = ?, changed_seq = ?
         WHERE owner_id = ? AND agent_id = ? AND ability_key = ?`,
      );
      for (const { key, fingerprint, partOf } of input.abilities) {
        const existing = known.get(key);
        if (existing) {
          if (existing.fingerprint !== fingerprint)
            update.run(fingerprint, next, ownerId, agentId, key);
          continue;
        }
        const seq = (partOf === undefined ? undefined : known.get(partOf)?.seq) ?? next;
        insert.run(ownerId, agentId, key, fingerprint, seq, seq, now);
      }
      return this.abilities(ownerId, agentId);
    })();
  }

  private fetch(ownerId: string, agentId: string, id: string): OwedThing | undefined {
    return this.database
      .prepare(
        `SELECT ${columns} FROM ${things} WHERE t.owner_id = ? AND t.agent_id = ? AND t.id = ?`,
      )
      .get(ownerId, agentId, id) as OwedThing | undefined;
  }

  private required(ownerId: string, agentId: string, id: string): OwedThing {
    return this.fetch(ownerId, agentId, id) ?? this.invalid("Owed thing was not stored");
  }

  private ownersMessages(ownerId: string, agentId: string, messageIds: readonly string[]): boolean {
    const read = this.database.prepare(
      `SELECT 1 FROM thread_messages WHERE id = ? AND owner_id = ? AND agent_id = ?
         AND role = 'owner' AND internal = 0 AND message_status = 'committed'
         AND thread_id NOT IN (SELECT thread_id FROM subthreads)`,
    );
    return messageIds.every((id) => read.get(id, ownerId, agentId) !== undefined);
  }

  private append(input: {
    readonly owedId: string;
    readonly revision: number;
    readonly changeKey: string;
    readonly runId: string | null;
    readonly status: OwedStatus;
    readonly contentRef: string;
    readonly ownerMessageId: string | null;
    readonly now: string;
  }): void {
    this.database
      .prepare(
        `INSERT INTO owed_changes (owed_id, revision, change_key, run_id, status, content_ref,
           owner_message_id, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.owedId,
        input.revision,
        input.changeKey,
        input.runId,
        input.status,
        input.contentRef,
        input.ownerMessageId,
        input.now,
      );
    this.database
      .prepare("UPDATE owed_things SET status = ?, revision = ?, updated_at = ? WHERE id = ?")
      .run(input.status, input.revision, input.now, input.owedId);
  }

  private applied(owedId: string, changeKey: string): boolean {
    return (
      this.database
        .prepare("SELECT 1 FROM owed_changes WHERE owed_id = ? AND change_key = ?")
        .get(owedId, changeKey) !== undefined
    );
  }

  private record(input: Input<"record">): OwedWriteResult {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    const messageIds = this.ids(input.messageIds);
    if (messageIds.length === 0) this.invalid("Owed thing cites no message");
    const { ownerId, agentId, id } = input;
    return this.database.transaction((): OwedWriteResult => {
      const current = this.fetch(ownerId, agentId, id);
      if (current && this.applied(id, input.changeKey))
        return { outcome: "written", thing: current };
      if (input.existing !== (current !== undefined)) return { outcome: "not_found" };
      if (!this.ownersMessages(ownerId, agentId, messageIds))
        return { outcome: "message_not_owners" };
      const closed = current !== undefined && !OPEN.includes(current.status);
      if (!current)
        this.database
          .prepare(
            `INSERT INTO owed_things (id, owner_id, agent_id, status, seen_seq, revision,
               created_at, updated_at) VALUES (?, ?, ?, 'owed', ?, 1, ?, ?)`,
          )
          .run(id, ownerId, agentId, this.latestSeq(ownerId, agentId), now, now);
      else if (closed)
        this.database
          .prepare("UPDATE owed_things SET seen_seq = ? WHERE id = ?")
          .run(this.latestSeq(ownerId, agentId), id);
      this.append({
        owedId: id,
        revision: (current?.revision ?? 0) + 1,
        changeKey: input.changeKey,
        runId: input.runId,
        status: current && !closed ? current.status : "owed",
        contentRef: input.contentRef,
        ownerMessageId: null,
        now,
      });
      const request = this.database.prepare(
        `INSERT OR IGNORE INTO owed_requests (owed_id, message_id, change_key, run_id, recorded_at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (const messageId of messageIds)
        request.run(id, messageId, input.changeKey, input.runId, now);
      return { outcome: "written", thing: this.required(ownerId, agentId, id) };
    })();
  }

  private keep(input: Input<"keep">): OwedKeepResult {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    const { ownerId, agentId, id, changeKey, approvalId } = input;
    return this.database.transaction((): OwedKeepResult => {
      const current = this.fetch(ownerId, agentId, id);
      if (current) return { outcome: "written", thing: current };
      const approval = this.database
        .prepare(
          `SELECT run_id AS runId FROM approval_requests
           WHERE id = ? AND owner_id = ? AND agent_id = ? AND status = 'approved'`,
        )
        .get(approvalId, ownerId, agentId) as { runId: string } | undefined;
      if (!approval) return { outcome: "not_agreed" };
      this.database
        .prepare(
          `INSERT INTO owed_things (id, owner_id, agent_id, status, seen_seq, revision,
             created_at, updated_at) VALUES (?, ?, ?, 'owed', ?, 1, ?, ?)`,
        )
        .run(id, ownerId, agentId, this.latestSeq(ownerId, agentId), now, now);
      this.append({
        owedId: id,
        revision: 1,
        changeKey,
        runId: approval.runId,
        status: "owed",
        contentRef: input.contentRef,
        ownerMessageId: null,
        now,
      });
      this.database
        .prepare(
          `INSERT INTO owed_requests (owed_id, message_id, change_key, run_id, recorded_at)
           SELECT ?, id, ?, run_id, ? FROM thread_messages
           WHERE run_id = ? AND owner_id = ? AND agent_id = ? AND role = 'owner' AND internal = 0
             AND message_status = 'committed'
             AND thread_id NOT IN (SELECT thread_id FROM subthreads)`,
        )
        .run(id, changeKey, now, approval.runId, ownerId, agentId);
      return { outcome: "written", thing: this.required(ownerId, agentId, id) };
    })();
  }

  private change(input: Input<"change">): OwedWriteResult {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    if (!STATUSES.includes(input.to)) this.invalid("Owed status is invalid");
    const { ownerId, agentId, id } = input;
    return this.database.transaction((): OwedWriteResult => {
      const current = this.fetch(ownerId, agentId, id);
      if (!current) return { outcome: "not_found" };
      if (this.applied(id, input.changeKey)) return { outcome: "written", thing: current };
      if (
        input.ownerMessageId !== null &&
        !this.ownersMessages(ownerId, agentId, [input.ownerMessageId])
      )
        return { outcome: "message_not_owners" };
      this.append({
        owedId: id,
        revision: current.revision + 1,
        changeKey: input.changeKey,
        runId: input.runId,
        status: input.to,
        contentRef: input.contentRef,
        ownerMessageId: input.ownerMessageId,
        now,
      });
      return { outcome: "written", thing: this.required(ownerId, agentId, id) };
    })();
  }

  private changeAt(owedId: string, revision: number): ChangeRow | undefined {
    return this.database
      .prepare(
        `SELECT owed_id AS owedId, revision, change_key AS changeKey, status,
           content_ref AS contentRef FROM owed_changes WHERE owed_id = ? AND revision = ?`,
      )
      .get(owedId, revision) as ChangeRow | undefined;
  }

  private changesBy(ownerId: string, agentId: string, changeKey: string): readonly ChangeRow[] {
    return this.database
      .prepare(
        `SELECT c.owed_id AS owedId, c.revision, c.change_key AS changeKey, c.status,
           c.content_ref AS contentRef
         FROM owed_changes c JOIN owed_things t ON t.id = c.owed_id
         WHERE c.change_key = ? AND t.owner_id = ? AND t.agent_id = ?`,
      )
      .all(changeKey, ownerId, agentId) as ChangeRow[];
  }

  private readChange(input: Input<"readChange">): OwedChangeRecord | undefined {
    const [made] = this.changesBy(input.ownerId, input.agentId, input.changeKey);
    if (!made) return undefined;
    const before = this.changeAt(made.owedId, made.revision - 1);
    return {
      owedId: made.owedId,
      status: made.status,
      contentRef: made.contentRef,
      before: before ? { status: before.status, contentRef: before.contentRef } : null,
      takenBack: this.applied(made.owedId, `${UNDO_KEY_PREFIX}${input.changeKey}`),
      latest: this.required(input.ownerId, input.agentId, made.owedId).revision === made.revision,
    };
  }

  private undo(input: Input<"undo">): OwedUndoResult {
    const now = this.time(input.now);
    const { ownerId, agentId, changeKey } = input;
    const undoKey = `${UNDO_KEY_PREFIX}${changeKey}`;
    return this.database.transaction((): OwedUndoResult => {
      const made = this.changesBy(ownerId, agentId, changeKey);
      if (made.length === 0) return "gone";
      if (made.every(({ owedId }) => this.applied(owedId, undoKey))) return "undone";
      const current = new Map(
        made.map(({ owedId }) => [owedId, this.required(ownerId, agentId, owedId)]),
      );
      if (made.some(({ owedId, revision }) => current.get(owedId)?.revision !== revision))
        return "changed";
      for (const row of made) {
        const before = this.changeAt(row.owedId, row.revision - 1);
        this.append({
          owedId: row.owedId,
          revision: row.revision + 1,
          changeKey: undoKey,
          runId: null,
          status: before?.status ?? "dropped",
          contentRef: before?.contentRef ?? row.contentRef,
          ownerMessageId: null,
          now,
        });
        if (before)
          this.database
            .prepare("DELETE FROM owed_requests WHERE owed_id = ? AND change_key = ?")
            .run(row.owedId, changeKey);
      }
      return "undone";
    })();
  }

  private restore(input: Input<"restore">): OwedWriteResult {
    const now = this.time(input.now);
    const { ownerId, agentId, id, changeKey } = input;
    return this.database.transaction((): OwedWriteResult => {
      const current = this.fetch(ownerId, agentId, id);
      if (!current) return { outcome: "not_found" };
      if (this.applied(id, changeKey) || OPEN.includes(current.status))
        return { outcome: "written", thing: current };
      if (current.status === "done") return { outcome: "not_found" };
      const before = this.database
        .prepare(
          `SELECT status FROM owed_changes WHERE owed_id = ? AND status IN (${marks(OPEN)})
           ORDER BY revision DESC LIMIT 1`,
        )
        .get(id, ...OPEN) as { status: OwedStatus } | undefined;
      this.append({
        owedId: id,
        revision: current.revision + 1,
        changeKey,
        runId: null,
        status: before?.status === "asked" ? "asked" : "owed",
        contentRef: current.contentRef,
        ownerMessageId: null,
        now,
      });
      return { outcome: "written", thing: this.required(ownerId, agentId, id) };
    })();
  }

  private recordedInRuns(input: Input<"recordedInRuns">): readonly OwedRecordedInRun[] {
    const runIds = this.ids(input.runIds);
    if (runIds.length === 0) return [];
    return this.database
      .prepare(
        `SELECT DISTINCT t.id AS owedId, r.run_id AS runId, c.content_ref AS contentRef,
           t.created_at AS createdAt
         FROM owed_requests r JOIN owed_things t ON t.id = r.owed_id
         JOIN owed_changes c ON c.owed_id = t.id AND c.revision = t.revision
         WHERE t.owner_id = ? AND t.agent_id = ? AND t.status IN (${marks(OPEN)})
           AND r.run_id IN (${marks(runIds)})
         ORDER BY createdAt, owedId`,
      )
      .all(input.ownerId, input.agentId, ...OPEN, ...runIds) as OwedRecordedInRun[];
  }

  private read(input: Input<"read">): OwedThing | undefined {
    return this.fetch(input.ownerId, input.agentId, input.id);
  }

  private list(input: Input<"list">): readonly OwedThing[] {
    if (
      !Array.isArray(input.statuses) ||
      input.statuses.length === 0 ||
      !input.statuses.every((status) => STATUSES.includes(status))
    )
      this.invalid("Owed statuses are invalid");
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > MAX_LIMIT)
      this.invalid("Owed limit is invalid");
    return this.database
      .prepare(
        `SELECT ${columns} FROM ${things}
         WHERE t.owner_id = ? AND t.agent_id = ? AND t.status IN (${marks(input.statuses)})
         ORDER BY t.created_at, t.id LIMIT ?`,
      )
      .all(input.ownerId, input.agentId, ...input.statuses, input.limit) as OwedThing[];
  }

  private requests(input: Input<"requests">): readonly OwedRequest[] {
    const ids = this.ids(input.ids);
    if (ids.length === 0) return [];
    return this.database
      .prepare(
        `SELECT r.owed_id AS owedId, r.message_id AS messageId, m.thread_id AS threadId,
           m.content_ref AS contentRef, m.committed_at AS saidAt
         FROM owed_requests r
         JOIN owed_things t ON t.id = r.owed_id
         JOIN thread_messages m ON m.id = r.message_id
         WHERE t.owner_id = ? AND t.agent_id = ? AND r.owed_id IN (${marks(ids)})
         ORDER BY m.committed_at, m.thread_id, m.sequence`,
      )
      .all(input.ownerId, input.agentId, ...ids) as OwedRequest[];
  }

  private asks(input: Input<"asks">): readonly OwedAsk[] {
    const ids = this.ids(input.ids);
    if (ids.length === 0) return [];
    return this.database
      .prepare(
        `SELECT a.owed_id AS owedId, a.ability_key AS abilityKey, a.run_id AS runId,
           a.set_id AS setId, a.option_id AS optionId, a.asked_at AS askedAt,
           m.thread_id AS threadId, m.id AS messageId
         FROM owed_asks a JOIN owed_things t ON t.id = a.owed_id
         LEFT JOIN thread_messages m ON m.id = (SELECT s.id FROM thread_messages s
           WHERE s.run_id = a.run_id AND s.role = 'agent' AND s.internal = 0
             AND s.message_status = 'committed'
           ORDER BY s.sequence DESC LIMIT 1)
         WHERE t.owner_id = ? AND t.agent_id = ? AND a.owed_id IN (${marks(ids)})
         ORDER BY a.asked_at, a.owed_id, a.ability_key`,
      )
      .all(input.ownerId, input.agentId, ...ids) as OwedAsk[];
  }

  private ask(input: Input<"ask">): OwedAskResult {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    const { ownerId, agentId, runId, setId } = input;
    return this.database.transaction((): OwedAskResult => {
      for (const { owedId, abilityKey } of input.asks) {
        const thing = this.fetch(ownerId, agentId, owedId);
        if (!thing) return { outcome: "not_found", owedId };
        const ability = this.database
          .prepare(
            "SELECT 1 FROM abilities WHERE owner_id = ? AND agent_id = ? AND ability_key = ?",
          )
          .get(ownerId, agentId, abilityKey);
        if (!ability) return { outcome: "ability_unknown", owedId };
        const earlier = this.database
          .prepare("SELECT run_id AS runId FROM owed_asks WHERE owed_id = ? AND ability_key = ?")
          .get(owedId, abilityKey) as { runId: string } | undefined;
        if (earlier && earlier.runId !== runId) return { outcome: "already_asked", owedId };
        const askedHere =
          thing.status === "asked" &&
          this.database
            .prepare("SELECT 1 FROM owed_asks WHERE owed_id = ? AND run_id = ?")
            .get(owedId, runId) !== undefined;
        if (thing.status !== "owed" && !askedHere) return { outcome: "not_waiting", owedId };
      }
      const write = this.database.prepare(
        `INSERT INTO owed_asks (owed_id, ability_key, run_id, set_id, option_id, asked_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (owed_id, ability_key) DO UPDATE SET set_id = excluded.set_id,
           option_id = excluded.option_id, asked_at = excluded.asked_at`,
      );
      for (const { owedId, abilityKey, optionId } of input.asks) {
        write.run(owedId, abilityKey, runId, setId, optionId, now);
        const thing = this.required(ownerId, agentId, owedId);
        if (thing.status === "asked") continue;
        this.append({
          owedId,
          revision: thing.revision + 1,
          changeKey: `ask:${setId}:${owedId}`,
          runId,
          status: "asked",
          contentRef: thing.contentRef,
          ownerMessageId: null,
          now,
        });
      }
      return { outcome: "asked" };
    })();
  }

  private askedInRun(input: Input<"askedInRun">): boolean {
    return (
      this.database
        .prepare(
          `SELECT 1 FROM owed_asks a JOIN owed_things t ON t.id = a.owed_id
           WHERE t.owner_id = ? AND t.agent_id = ? AND a.run_id = ?`,
        )
        .get(input.ownerId, input.agentId, input.runId) !== undefined
    );
  }

  private releaseUnsaid(input: Input<"releaseUnsaid">): number {
    const now = this.time(input.now);
    const { ownerId, agentId } = input;
    return this.database.transaction(() => {
      const unsaid = this.database
        .prepare(
          `SELECT a.owed_id AS owedId, a.set_id AS setId, a.run_id AS runId
           FROM owed_asks a JOIN owed_things t ON t.id = a.owed_id JOIN runs r ON r.id = a.run_id
           WHERE t.owner_id = ? AND t.agent_id = ? AND t.status = 'asked'
             AND r.status IN ${TERMINAL_RUNS}
             AND NOT EXISTS (SELECT 1 FROM thread_messages m WHERE m.run_id = a.run_id
               AND m.role = 'agent' AND m.internal = 0)`,
        )
        .all(ownerId, agentId) as { owedId: string; setId: string; runId: string }[];
      for (const { owedId, setId, runId } of unsaid) {
        this.database
          .prepare("DELETE FROM owed_asks WHERE owed_id = ? AND run_id = ?")
          .run(owedId, runId);
        const thing = this.required(ownerId, agentId, owedId);
        if (thing.status !== "asked") continue;
        this.append({
          owedId,
          revision: thing.revision + 1,
          changeKey: `unsaid:${setId}:${owedId}`,
          runId,
          status: "owed",
          contentRef: thing.contentRef,
          ownerMessageId: null,
          now,
        });
      }
      return new Set(unsaid.map(({ owedId }) => owedId)).size;
    })();
  }

  private chose(input: Input<"chose">): readonly string[] {
    const now = this.time(input.now);
    const { ownerId, agentId, setId, optionId } = input;
    return this.database.transaction(() => {
      const waiting = this.database
        .prepare(
          `SELECT DISTINCT a.owed_id AS owedId FROM owed_asks a
           JOIN owed_things t ON t.id = a.owed_id
           WHERE t.owner_id = ? AND t.agent_id = ? AND t.status = 'asked' AND a.set_id = ?
             AND (? IS NULL OR a.option_id = ?)
           ORDER BY a.owed_id`,
        )
        .all(ownerId, agentId, setId, optionId, optionId) as { owedId: string }[];
      for (const { owedId } of waiting) {
        const thing = this.required(ownerId, agentId, owedId);
        this.append({
          owedId,
          revision: thing.revision + 1,
          changeKey: input.changeKey,
          runId: null,
          status: optionId === null ? "dropped" : "doing",
          contentRef: thing.contentRef,
          ownerMessageId: null,
          now,
        });
      }
      return waiting.map(({ owedId }) => owedId);
    })();
  }

  private markSeen(input: Input<"markSeen">): void {
    const ids = this.ids(input.ids);
    if (ids.length === 0) return;
    this.database
      .prepare(
        `UPDATE owed_things SET seen_seq = ? WHERE owner_id = ? AND agent_id = ?
           AND seen_seq < ? AND id IN (${marks(ids)})`,
      )
      .run(input.seq, input.ownerId, input.agentId, input.seq, ...ids);
  }

  private spokeBeforeKeeping(input: Input<"spokeBeforeKeeping">): boolean {
    return (
      this.database
        .prepare(
          `SELECT 1 FROM thread_messages WHERE owner_id = @ownerId AND agent_id = @agentId
             AND role = 'owner' AND internal = 0 AND message_status = 'committed'
             AND committed_at < (SELECT MIN(first_seen_at) FROM abilities
               WHERE owner_id = @ownerId AND agent_id = @agentId)
             AND thread_id NOT IN (SELECT thread_id FROM subthreads)
           LIMIT 1`,
        )
        .get({ ownerId: input.ownerId, agentId: input.agentId }) !== undefined
    );
  }

  private readReview(input: Input<"readReview">): OwedReviewRecord | undefined {
    return this.database
      .prepare(
        `SELECT reviewed_seq AS reviewedSeq, first_reviewed_at AS firstReviewedAt,
           last_reviewed_at AS lastReviewedAt, settled_by_run AS settledByRun FROM owed_reviews
         WHERE owner_id = ? AND agent_id = ? AND settled_by_run IS NOT NULL`,
      )
      .get(input.ownerId, input.agentId) as OwedReviewRecord | undefined;
  }

  private lastReviewedAt(input: Input<"lastReviewedAt">): string | undefined {
    const row = this.database
      .prepare(
        "SELECT last_reviewed_at AS at FROM owed_reviews WHERE owner_id = ? AND agent_id = ?",
      )
      .get(input.ownerId, input.agentId) as { at: string } | undefined;
    return row?.at;
  }

  private unchecked(input: Input<"unchecked">): readonly OwedThing[] {
    const since = input.since === null ? "" : this.time(input.since);
    return this.database
      .prepare(
        `SELECT ${columns} FROM ${things}
         WHERE t.owner_id = ? AND t.agent_id = ? AND t.status = 'owed' AND t.updated_at > ?
           AND NOT EXISTS (
             SELECT 1 FROM owed_changes back
             JOIN owed_changes away ON away.owed_id = back.owed_id
               AND away.revision = back.revision - 1
             WHERE back.owed_id = t.id AND back.status = 'owed'
               AND away.status IN ('dropped', 'outdated')
               AND (back.run_id IS NULL OR back.owner_message_id IS NOT NULL))
         ORDER BY t.created_at, t.id`,
      )
      .all(input.ownerId, input.agentId, since) as OwedThing[];
  }

  private settleReview(input: Input<"settleReview">): OwedSettleResult {
    const reviewedAt = this.time(input.reviewedAt);
    const recorded = this.ids(input.recorded);
    return this.database.transaction((): OwedSettleResult => {
      const written = this.database
        .prepare(
          `SELECT DISTINCT c.owed_id AS id FROM owed_changes c
             JOIN owed_things t ON t.id = c.owed_id
           WHERE t.owner_id = ? AND t.agent_id = ? AND c.run_id = ?`,
        )
        .all(input.ownerId, input.agentId, input.runId) as { id: string }[];
      const known = new Set(written.map(({ id }) => id));
      if (recorded.some((id) => !known.has(id))) return "not_recorded";
      this.database
        .prepare(
          `INSERT INTO owed_reviews (owner_id, agent_id, reviewed_seq, first_reviewed_at,
             last_reviewed_at, settled_by_run) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (owner_id, agent_id) DO UPDATE SET
             reviewed_seq = CASE WHEN settled_by_run IS NULL THEN excluded.reviewed_seq
               ELSE MAX(reviewed_seq, excluded.reviewed_seq) END,
             first_reviewed_at = CASE WHEN settled_by_run IS NULL THEN excluded.first_reviewed_at
               ELSE first_reviewed_at END,
             last_reviewed_at = CASE WHEN settled_by_run IS NULL THEN excluded.last_reviewed_at
               ELSE MAX(last_reviewed_at, excluded.last_reviewed_at) END,
             settled_by_run = excluded.settled_by_run`,
        )
        .run(input.ownerId, input.agentId, input.seq, reviewedAt, reviewedAt, input.runId);
      return "settled";
    })();
  }
}
