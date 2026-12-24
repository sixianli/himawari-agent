import type {
  LapsedMainThreadReviews,
  MainThreadReview,
  MainThreadReviewStatus,
  MainThreadReviewStorePort,
  MissedRecord,
  MissedRecordStorePort,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof MainThreadReviewStorePort> = Parameters<
  MainThreadReviewStorePort[TName]
>[0];
type MissedInput<TName extends keyof MissedRecordStorePort> = Parameters<
  MissedRecordStorePort[TName]
>[0];

const MAX_LIMIT = 200;
const STATUSES: readonly MainThreadReviewStatus[] = ["active", "paused", "cancelled", "fired"];
const FROM: Readonly<Record<MainThreadReviewStatus, readonly MainThreadReviewStatus[]>> = {
  active: ["paused"],
  paused: ["active"],
  cancelled: ["active", "paused"],
  fired: ["active"],
};

const columns = `id, due_at AS dueAt, about_ref AS aboutRef, basis_ref AS basisRef, set_by AS setBy, status,
  created_by_run_id AS createdByRunId, fired_at AS firedAt, created_at AS createdAt,
  updated_at AS updatedAt`;

const missedColumns = `id, run_id AS runId, record_ref AS recordRef, quoted_messages AS quotedMessages,
  quoted_memories AS quotedMemories, created_at AS createdAt`;

function valid(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export class SqliteMainThreadReviewOperations {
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
      case "mainThreadReview.create":
        return this.create(payload as Input<"create">);
      case "mainThreadReview.listDue":
        return this.listDue(payload as Input<"listDue">);
      case "mainThreadReview.listOpen":
        return this.listOpen(payload as Input<"listOpen">);
      case "mainThreadReview.readLapsed":
        return this.readLapsed(payload as Input<"readLapsed">);
      case "mainThreadReview.read":
        return this.read(payload as Input<"read">);
      case "mainThreadReview.change":
        return this.change(payload as Input<"change">);
      case "mainThreadReview.missed.create":
        return this.createMissed(payload as MissedInput<"create">);
      case "mainThreadReview.missed.latest":
        return this.latestMissed(payload as MissedInput<"latest">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown review operation ${operation}`);
    }
  }

  private invalid(message: string): never {
    return this.fail("PORT_INVALID_OPERATION", message);
  }

  private text(value: unknown, maximum: number, what: string): string {
    if (typeof value !== "string" || value.length < 1 || value.length > maximum)
      this.invalid(`Review ${what} is invalid`);
    return value;
  }

  private limit(value: unknown): number {
    if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_LIMIT)
      this.invalid("Review limit is invalid");
    return value as number;
  }

  private fetch(ownerId: string, agentId: string, id: string): MainThreadReview | undefined {
    const row = this.database
      .prepare(
        `SELECT ${columns} FROM main_thread_reviews WHERE owner_id = ? AND agent_id = ? AND id = ?`,
      )
      .get(ownerId, agentId, id) as MainThreadReview | undefined;
    return row ? Object.freeze({ ...row }) : undefined;
  }

  private create(input: Input<"create">): MainThreadReview {
    this.assertDiskHeadroom();
    const id = this.text(input.id, 128, "id");
    if (!valid(input.dueAt) || !valid(input.now)) this.invalid("Review time is invalid");
    const aboutRef = input.aboutRef === null ? null : this.text(input.aboutRef, 256, "about");
    const basisRef = this.text(input.basisRef, 256, "basis");
    const runId =
      input.createdByRunId === null ? null : this.text(input.createdByRunId, 256, "run");
    return this.database.transaction(() => {
      const existing = this.fetch(input.ownerId, input.agentId, id);
      if (existing) return existing;
      this.database
        .prepare(
          `INSERT INTO main_thread_reviews (id, owner_id, agent_id, due_at, about_ref, basis_ref,
             set_by, status, created_by_run_id, fired_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'himawari', 'active', ?, NULL, ?, ?)`,
        )
        .run(
          id,
          input.ownerId,
          input.agentId,
          input.dueAt,
          aboutRef,
          basisRef,
          runId,
          input.now,
          input.now,
        );
      const stored = this.fetch(input.ownerId, input.agentId, id);
      if (!stored) return this.invalid("Review was not stored");
      return stored;
    })();
  }

  private listDue(input: Input<"listDue">): readonly MainThreadReview[] {
    if (!valid(input.now)) this.invalid("Review time is invalid");
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${columns} FROM main_thread_reviews
             WHERE owner_id = ? AND agent_id = ? AND status = 'active' AND due_at <= ?
             ORDER BY due_at, id LIMIT ?`,
          )
          .all(
            input.ownerId,
            input.agentId,
            input.now,
            this.limit(input.limit),
          ) as MainThreadReview[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private listOpen(input: Input<"listOpen">): readonly MainThreadReview[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${columns} FROM main_thread_reviews
             WHERE owner_id = ? AND agent_id = ? AND status IN ('active', 'paused')
             ORDER BY due_at, id LIMIT ?`,
          )
          .all(input.ownerId, input.agentId, this.limit(input.limit)) as MainThreadReview[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private readLapsed(input: Input<"readLapsed">): LapsedMainThreadReviews | undefined {
    const last = this.database
      .prepare(
        `SELECT ${columns} FROM main_thread_reviews AS latest
         WHERE owner_id = ? AND agent_id = ?
           AND NOT EXISTS (
             SELECT 1 FROM main_thread_reviews AS open
             WHERE open.owner_id = latest.owner_id AND open.agent_id = latest.agent_id
               AND open.status IN ('active', 'paused')
           )
           AND NOT EXISTS (
             SELECT 1 FROM inbox_events AS event
             WHERE event.owner_id = latest.owner_id AND event.agent_id = latest.agent_id
               AND event.source_kind = 'review' AND event.status IN ('queued', 'running')
           )
         ORDER BY updated_at DESC, rowid DESC LIMIT 1`,
      )
      .get(input.ownerId, input.agentId) as MainThreadReview | undefined;
    if (last?.status !== "fired") return undefined;
    const pace = this.database
      .prepare(
        `SELECT min(created_at) AS firstCreatedAt,
           max(fired_at) FILTER (WHERE created_by_run_id IS NOT NULL) AS lastOwnFiredAt,
           count(*) FILTER (WHERE created_by_run_id IS NOT NULL) AS ownCount
         FROM main_thread_reviews
         WHERE owner_id = ? AND agent_id = ? AND status = 'fired'`,
      )
      .get(input.ownerId, input.agentId) as Omit<LapsedMainThreadReviews, "last">;
    return Object.freeze({ last: Object.freeze({ ...last }), ...pace });
  }

  private read(input: Input<"read">): MainThreadReview | undefined {
    return this.fetch(input.ownerId, input.agentId, this.text(input.id, 128, "id"));
  }

  private change(input: Input<"change">): MainThreadReview | undefined {
    const id = this.text(input.id, 128, "id");
    if (!STATUSES.includes(input.to)) this.invalid("Review status is invalid");
    if (!valid(input.now)) this.invalid("Review time is invalid");
    const from = FROM[input.to];
    return this.database.transaction(() => {
      this.database
        .prepare(
          `UPDATE main_thread_reviews SET status = ?, updated_at = ?,
             fired_at = CASE WHEN ? = 'fired' THEN ? ELSE fired_at END
           WHERE owner_id = ? AND agent_id = ? AND id = ?
             AND status IN (${from.map(() => "?").join(", ")})`,
        )
        .run(input.to, input.now, input.to, input.now, input.ownerId, input.agentId, id, ...from);
      return this.fetch(input.ownerId, input.agentId, id);
    })();
  }

  private count(value: unknown): number {
    if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > MAX_LIMIT)
      this.invalid("Missed record count is invalid");
    return value as number;
  }

  private fetchMissed(ownerId: string, agentId: string, id: string): MissedRecord | undefined {
    const row = this.database
      .prepare(
        `SELECT ${missedColumns} FROM missed_records WHERE owner_id = ? AND agent_id = ? AND id = ?`,
      )
      .get(ownerId, agentId, id) as MissedRecord | undefined;
    return row ? Object.freeze({ ...row }) : undefined;
  }

  private createMissed(input: MissedInput<"create">): MissedRecord {
    this.assertDiskHeadroom();
    const id = this.text(input.id, 128, "missed id");
    const runId = this.text(input.runId, 256, "run");
    const recordRef = this.text(input.recordRef, 256, "missed record");
    const messages = this.count(input.quotedMessages);
    const memories = this.count(input.quotedMemories);
    if (messages + memories === 0) this.invalid("Missed record cites nothing");
    if (!valid(input.now)) this.invalid("Review time is invalid");
    return this.database.transaction(() => {
      const existing = this.fetchMissed(input.ownerId, input.agentId, id);
      if (existing) return existing;
      this.database
        .prepare(
          `INSERT INTO missed_records (id, owner_id, agent_id, run_id, record_ref, quoted_messages,
             quoted_memories, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, input.ownerId, input.agentId, runId, recordRef, messages, memories, input.now);
      const stored = this.fetchMissed(input.ownerId, input.agentId, id);
      if (!stored) return this.invalid("Missed record was not stored");
      return stored;
    })();
  }

  private latestMissed(input: MissedInput<"latest">): readonly MissedRecord[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${missedColumns} FROM missed_records WHERE owner_id = ? AND agent_id = ?
             ORDER BY created_at DESC, id DESC LIMIT ?`,
          )
          .all(input.ownerId, input.agentId, this.limit(input.limit)) as MissedRecord[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }
}
