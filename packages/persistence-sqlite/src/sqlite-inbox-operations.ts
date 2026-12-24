import type {
  InboxEnqueueOutcome,
  InboxStorePort,
  InboxUnhandled,
  InboxUsage,
  MessageUrgency,
  StoredInboxEvent,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import { chatAppOfReminder, chatAppOfSubthread } from "./chat-app-origin.ts";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof InboxStorePort> = Parameters<InboxStorePort[TName]>[0];

const MAX_LISTED = 200;
const MAX_LIMIT = 100000;
const MAX_BATCH = 1000;
const SETTLED = ["done"];
const REMINDER_KIND = "reminder";
const OUTCOME = /^[a-z][a-z0-9_]{0,31}$/u;
const URGENCIES: readonly string[] = ["low", "normal", "high"] satisfies readonly MessageUrgency[];

const columns = `id, source_kind AS sourceKind, source_ref AS sourceRef,
  source_version AS sourceVersion, external_content AS externalContent,
  from_owner AS fromOwner, priority, thread_id AS threadId, subthread_id AS subthreadId,
  summary_ref AS summaryRef,
  status, outcome, reason_code AS reasonCode, run_id AS runId, attempts, failures,
  not_before AS notBefore, chat_app AS chatApp, created_at AS createdAt, updated_at AS updatedAt`;

const companyOf = (events: string) => `CASE
  WHEN ${events}.source_kind = 'review' THEN 'review'
  WHEN ${events}.thread_id IS NOT NULL OR ${events}.subthread_id IS NULL THEN 'none'
  ELSE coalesce((SELECT s.started_by FROM subthreads s WHERE s.thread_id = ${events}.subthread_id), 'owner')
END`;

type Row = Omit<StoredInboxEvent, "externalContent" | "fromOwner" | "chatApp"> & {
  readonly chatApp: string | null;
  readonly externalContent: number;
  readonly fromOwner: number;
};

function stored({ chatApp, ...row }: Row): StoredInboxEvent {
  return Object.freeze({
    ...row,
    ...(chatApp === null ? {} : { chatApp }),
    externalContent: row.externalContent === 1,
    fromOwner: row.fromOwner === 1,
  });
}

function valid(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export class SqliteInboxOperations {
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
      case "inbox.enqueue":
        return this.enqueue(payload as Input<"enqueue">);
      case "inbox.claimBatch":
        return this.claimBatch(payload as Input<"claimBatch">);
      case "inbox.finish":
        return this.finish(payload as Input<"finish">);
      case "inbox.noteRun":
        return this.noteRun(payload as Input<"noteRun">);
      case "inbox.release":
        return this.release(payload as Input<"release">);
      case "inbox.recoverStalled":
        return this.recoverStalled(payload as Input<"recoverStalled">);
      case "inbox.releaseRunning":
        return this.releaseRunning(payload as Input<"releaseRunning">);
      case "inbox.usage":
        return this.usage(payload as Input<"usage">);
      case "inbox.settledSummaries":
        return this.settledSummaries(payload as Input<"settledSummaries">);
      case "inbox.summaryReferenced":
        return this.summaryReferenced(payload as Input<"summaryReferenced">);
      case "inbox.clearSummary":
        return this.clearSummary(payload as Input<"clearSummary">);
      case "inbox.recordUrgency":
        return this.recordUrgency(payload as Input<"recordUrgency">);
      case "inbox.readUrgency":
        return this.readUrgency(payload as Input<"readUrgency">);
      case "inbox.unhandled":
        return this.unhandled(payload as Input<"unhandled">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown inbox operation ${operation}`);
    }
  }

  private recordUrgency(input: Input<"recordUrgency">): void {
    if (!valid(input.now)) this.invalid("Message urgency time is invalid");
    if (!URGENCIES.includes(input.urgency)) this.invalid("Message urgency is invalid");
    if (typeof input.messageId !== "string" || input.messageId.length < 1)
      this.invalid("Message urgency message is invalid");
    this.assertDiskHeadroom();
    const message = this.database
      .prepare("SELECT 1 FROM thread_messages WHERE id = ? AND owner_id = ? AND agent_id = ?")
      .get(input.messageId, input.ownerId, input.agentId);
    if (!message) this.fail("PORT_NOT_FOUND", "Message urgency message is missing");
    this.database
      .prepare(
        `INSERT INTO message_urgency (message_id, owner_id, agent_id, urgency, recorded_at)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT (message_id) DO NOTHING`,
      )
      .run(input.messageId, input.ownerId, input.agentId, input.urgency, input.now);
  }

  private readUrgency(input: Input<"readUrgency">): Readonly<Record<string, MessageUrgency>> {
    if (input.messageIds.length > MAX_BATCH) this.invalid("Message urgency lookup is too large");
    if (input.messageIds.length === 0) return Object.freeze({});
    const rows = this.database
      .prepare(
        `SELECT message_id AS messageId, urgency FROM message_urgency
         WHERE owner_id = ? AND agent_id = ? AND message_id IN (SELECT value FROM json_each(?))
         ORDER BY message_id`,
      )
      .all(input.ownerId, input.agentId, JSON.stringify([...new Set(input.messageIds)])) as {
      messageId: string;
      urgency: MessageUrgency;
    }[];
    return Object.freeze(
      Object.fromEntries(rows.map(({ messageId, urgency }) => [messageId, urgency])),
    );
  }

  private invalid(message: string): never {
    return this.fail("PORT_INVALID_OPERATION", message);
  }

  private text(value: unknown, maximum: number, what: string): string {
    if (typeof value !== "string" || value.length < 1 || value.length > maximum)
      this.invalid(`Inbox ${what} is invalid`);
    return value;
  }

  private limit(value: unknown, maximum = MAX_LIMIT): number {
    if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > maximum)
      this.invalid("Inbox limit is invalid");
    return value as number;
  }

  private ids(value: unknown, minimum = 1): readonly string[] {
    if (!Array.isArray(value) || value.length < minimum || value.length > MAX_BATCH)
      this.invalid("Inbox ids are invalid");
    const ids = (value as unknown[]).map((id) => this.text(id, 128, "id"));
    if (new Set(ids).size !== ids.length) this.invalid("Inbox ids repeat");
    return ids;
  }

  private fetch(ownerId: string, agentId: string, id: string): StoredInboxEvent | undefined {
    const row = this.database
      .prepare(`SELECT ${columns} FROM inbox_events WHERE owner_id = ? AND agent_id = ? AND id = ?`)
      .get(ownerId, agentId, id) as Row | undefined;
    return row ? stored(row) : undefined;
  }

  private enqueue(input: Input<"enqueue">): InboxEnqueueOutcome {
    this.assertDiskHeadroom();
    const id = this.text(input.id, 128, "id");
    const sourceKind = this.text(input.sourceKind, 64, "source kind");
    const sourceRef = this.text(input.sourceRef, 256, "source reference");
    if (typeof input.sourceVersion !== "string" || input.sourceVersion.length > 256)
      this.invalid("Inbox source version is invalid");
    if (typeof input.externalContent !== "boolean")
      this.invalid("Inbox external content flag is invalid");
    if (typeof input.fromOwner !== "boolean") this.invalid("Inbox owner flag is invalid");
    if (!Number.isInteger(input.priority) || input.priority < 1 || input.priority > 9)
      this.invalid("Inbox priority is invalid");
    const threadId = input.threadId === null ? null : this.text(input.threadId, 256, "thread");
    const subthreadId =
      input.subthreadId === undefined || input.subthreadId === null
        ? null
        : this.text(input.subthreadId, 256, "subthread");
    const summaryRef = this.text(input.summaryRef, 256, "summary reference");
    if (!valid(input.now)) this.invalid("Inbox time is invalid");
    return this.database.transaction((): InboxEnqueueOutcome => {
      const existing = this.database
        .prepare(
          `SELECT ${columns} FROM inbox_events
           WHERE owner_id = ? AND agent_id = ? AND source_kind = ? AND source_ref = ?
             AND source_version = ?`,
        )
        .get(input.ownerId, input.agentId, sourceKind, sourceRef, input.sourceVersion) as
        | Row
        | undefined;
      if (existing) return { outcome: "duplicate", entry: stored(existing) };
      this.database
        .prepare(
          `INSERT INTO inbox_events (
             id, owner_id, agent_id, source_kind, source_ref, source_version, external_content,
             from_owner, priority, thread_id, subthread_id, summary_ref, status, outcome,
             reason_code, run_id, attempts, chat_app, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', NULL, NULL, NULL, 0, ?, ?, ?)`,
        )
        .run(
          id,
          input.ownerId,
          input.agentId,
          sourceKind,
          sourceRef,
          input.sourceVersion,
          input.externalContent ? 1 : 0,
          input.fromOwner ? 1 : 0,
          input.priority,
          threadId,
          subthreadId,
          summaryRef,
          this.chatAppOf(input, sourceKind, sourceRef, subthreadId),
          input.now,
          input.now,
        );
      const entry = this.fetch(input.ownerId, input.agentId, id);
      if (!entry) return this.invalid("Inbox event was not stored");
      return { outcome: "queued", entry };
    })();
  }

  private chatAppOf(
    scope: { readonly ownerId: string; readonly agentId: string },
    sourceKind: string,
    sourceRef: string,
    subthreadId: string | null,
  ): string | null {
    if (subthreadId !== null) return chatAppOfSubthread(this.database, subthreadId);
    return sourceKind === REMINDER_KIND ? chatAppOfReminder(this.database, scope, sourceRef) : null;
  }

  private claimBatch(input: Input<"claimBatch">): readonly StoredInboxEvent[] {
    if (!valid(input.now)) this.invalid("Inbox time is invalid");
    const limit = this.limit(input.limit, MAX_BATCH);
    const skip = input.skip ?? [];
    if (
      !Array.isArray(skip) ||
      skip.length > MAX_BATCH ||
      !skip.every(
        (conversation) =>
          (conversation.threadId === null || typeof conversation.threadId === "string") &&
          typeof conversation.fromOwner === "boolean",
      )
    )
      this.invalid("Inbox conversations to skip are invalid");
    if (input.fromOwnerOnly !== undefined && typeof input.fromOwnerOnly !== "boolean")
      this.invalid("Inbox owner filter is invalid");
    const skipped = `${skip
      .map(() => " AND NOT (queued.thread_id IS ? AND queued.from_owner = ?)")
      .join("")}${input.fromOwnerOnly === true ? " AND queued.from_owner = 1" : ""}`;
    return this.database.transaction(() => {
      const head = this.database
        .prepare(
          `SELECT thread_id AS threadId, from_owner AS fromOwner, source_kind AS sourceKind,
             chat_app AS chatApp, run_id AS runId, ${companyOf("queued")} AS company
           FROM inbox_events AS queued
           WHERE queued.owner_id = ? AND queued.agent_id = ? AND queued.status = 'queued'
             AND (queued.not_before IS NULL OR queued.not_before <= ?)
             AND NOT EXISTS (
               SELECT 1 FROM inbox_events AS busy
               WHERE busy.owner_id = queued.owner_id AND busy.agent_id = queued.agent_id
                 AND busy.status = 'running' AND busy.thread_id IS queued.thread_id
                 AND (busy.run_id IS NULL OR queued.from_owner = 1 OR queued.thread_id IS NULL)
                 AND NOT EXISTS (
                   SELECT 1 FROM run_set_asides AS aside WHERE aside.run_id = busy.run_id
                 )
             )${skipped}
           ORDER BY queued.run_id IS NULL, queued.priority, queued.created_at, queued.rowid
           LIMIT 1`,
        )
        .get(
          input.ownerId,
          input.agentId,
          input.now,
          ...skip.flatMap((conversation) => [
            conversation.threadId,
            conversation.fromOwner ? 1 : 0,
          ]),
        ) as
        | {
            threadId: string | null;
            fromOwner: number;
            sourceKind: string;
            chatApp: string | null;
            runId: string | null;
            company: string;
          }
        | undefined;
      if (!head) return Object.freeze([]);
      const picked = (
        this.database
          .prepare(
            `SELECT id FROM inbox_events AS picked
             WHERE owner_id = ? AND agent_id = ? AND status = 'queued' AND thread_id IS ?
               AND from_owner = ? AND (from_owner = 0 OR source_kind = ?) AND chat_app IS ?
               AND run_id IS ?
               AND (not_before IS NULL OR not_before <= ?)
               AND ${companyOf("picked")} = ?
             ORDER BY created_at, rowid LIMIT ?`,
          )
          .all(
            input.ownerId,
            input.agentId,
            head.threadId,
            head.fromOwner,
            head.sourceKind,
            head.chatApp,
            head.runId,
            input.now,
            head.company,
            limit,
          ) as {
          id: string;
        }[]
      ).map((row) => row.id);
      const claim = this.database.prepare(
        `UPDATE inbox_events SET status = 'running', attempts = attempts + 1, updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND id = ? AND status = 'queued'`,
      );
      for (const id of picked) claim.run(input.now, input.ownerId, input.agentId, id);
      return Object.freeze(
        picked.flatMap((id) => {
          const entry = this.fetch(input.ownerId, input.agentId, id);
          return entry ? [entry] : [];
        }),
      );
    })();
  }

  private finish(input: Input<"finish">): number {
    const ids = this.ids(input.ids);
    const reasonCode = this.text(input.reasonCode, 64, "reason code");
    if (!["done", "failed"].includes(input.to)) this.invalid("Inbox result is invalid");
    if (
      input.outcome !== null &&
      (typeof input.outcome !== "string" || !OUTCOME.test(input.outcome))
    )
      this.invalid("Inbox outcome is invalid");
    const runId = input.runId === null ? null : this.text(input.runId, 256, "run");
    if (!valid(input.now)) this.invalid("Inbox time is invalid");
    return this.database.transaction(() => {
      const update = this.database.prepare(
        `UPDATE inbox_events SET status = ?, outcome = ?, reason_code = ?, run_id = ?,
           failures = failures + (status = 'running' AND ? = 'failed'), not_before = NULL,
           updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND id = ? AND status = 'running'`,
      );
      let changed = 0;
      for (const id of ids)
        changed += update.run(
          input.to,
          input.outcome,
          reasonCode,
          runId,
          input.to,
          input.now,
          input.ownerId,
          input.agentId,
          id,
        ).changes;
      return changed;
    })();
  }

  private noteRun(input: Input<"noteRun">): number {
    const ids = this.ids(input.ids);
    const runId = this.text(input.runId, 256, "run");
    if (!valid(input.now)) this.invalid("Inbox time is invalid");
    return this.database
      .prepare(
        `UPDATE inbox_events SET run_id = ?, updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND status = 'running'
           AND id IN (SELECT value FROM json_each(?))`,
      )
      .run(runId, input.now, input.ownerId, input.agentId, JSON.stringify(ids)).changes;
  }

  private release(input: Input<"release">): number {
    const ids = this.ids(input.ids);
    if (typeof input.failed !== "boolean") this.invalid("Inbox failure flag is invalid");
    if (input.keepRun !== undefined && typeof input.keepRun !== "boolean")
      this.invalid("Inbox run flag is invalid");
    if (input.retryAt !== null && !valid(input.retryAt))
      this.invalid("Inbox retry time is invalid");
    if (!valid(input.now)) this.invalid("Inbox time is invalid");
    return this.database.transaction(() => {
      const update = this.database.prepare(
        `UPDATE inbox_events SET status = 'queued', failures = failures + ?, not_before = ?,
           run_id = CASE ? WHEN 1 THEN run_id END, updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND id = ? AND status = 'running'`,
      );
      let changed = 0;
      for (const id of ids)
        changed += update.run(
          input.failed ? 1 : 0,
          input.retryAt,
          input.keepRun ? 1 : 0,
          input.now,
          input.ownerId,
          input.agentId,
          id,
        ).changes;
      return changed;
    })();
  }

  private unhandled(input: Input<"unhandled">): InboxUnhandled {
    const limit = this.limit(input.limit, MAX_LISTED);
    const groups = this.database
      .prepare(
        `SELECT source_kind AS sourceKind, COALESCE(reason_code, 'unknown') AS reasonCode,
           COUNT(*) AS count, MAX(updated_at) AS latestAt
         FROM inbox_events WHERE owner_id = ? AND agent_id = ? AND status = 'failed'
         GROUP BY source_kind, COALESCE(reason_code, 'unknown')
         ORDER BY latestAt DESC, sourceKind, reasonCode LIMIT ?`,
      )
      .all(input.ownerId, input.agentId, limit) as {
      sourceKind: string;
      reasonCode: string;
      count: number;
      latestAt: string;
    }[];
    const total = this.database
      .prepare(
        `SELECT COUNT(*) AS count FROM inbox_events
         WHERE owner_id = ? AND agent_id = ? AND status = 'failed'`,
      )
      .get(input.ownerId, input.agentId) as { count: number };
    return Object.freeze({
      count: total.count,
      groups: Object.freeze(groups.map((group) => Object.freeze({ ...group }))),
    });
  }

  private releaseRunning(input: Input<"releaseRunning">): number {
    if (!Array.isArray(input.sourceKinds) || input.sourceKinds.length > MAX_BATCH)
      this.invalid("Inbox source kinds are invalid");
    const sourceKinds = input.sourceKinds.map((kind) => this.text(kind, 64, "source kind"));
    if (!valid(input.now)) this.invalid("Inbox time is invalid");
    return this.database
      .prepare(
        `UPDATE inbox_events SET status = 'queued', updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND status = 'running'
           AND (run_id IS NOT NULL OR source_kind IN (SELECT value FROM json_each(?)))`,
      )
      .run(input.now, input.ownerId, input.agentId, JSON.stringify(sourceKinds)).changes;
  }

  private recoverStalled(input: Input<"recoverStalled">): number {
    if (!valid(input.stalledBefore) || !valid(input.now)) this.invalid("Inbox time is invalid");
    const maxAttempts = this.limit(input.maxAttempts);
    const inHand = JSON.stringify(this.ids(input.inHand, 0));
    return this.database.transaction(() => {
      const failed = this.database
        .prepare(
          `UPDATE inbox_events SET status = 'failed', failures = failures + 1,
             reason_code = 'stalled', updated_at = ?
           WHERE owner_id = ? AND agent_id = ? AND status = 'running' AND updated_at <= ?
             AND id NOT IN (SELECT value FROM json_each(?))
             AND failures + 1 >= ?`,
        )
        .run(
          input.now,
          input.ownerId,
          input.agentId,
          input.stalledBefore,
          inHand,
          maxAttempts,
        ).changes;
      const retried = this.database
        .prepare(
          `UPDATE inbox_events SET status = 'queued', failures = failures + 1, updated_at = ?
           WHERE owner_id = ? AND agent_id = ? AND status = 'running' AND updated_at <= ?
             AND id NOT IN (SELECT value FROM json_each(?))
             AND failures + 1 < ?`,
        )
        .run(
          input.now,
          input.ownerId,
          input.agentId,
          input.stalledBefore,
          inHand,
          maxAttempts,
        ).changes;
      return failed + retried;
    })();
  }

  private usage(input: Input<"usage">): InboxUsage {
    const byStatus: Record<string, number> = {};
    for (const row of this.database
      .prepare(
        `SELECT status, COUNT(*) AS count FROM inbox_events
         WHERE owner_id = ? AND agent_id = ? GROUP BY status ORDER BY status`,
      )
      .all(input.ownerId, input.agentId) as { status: string; count: number }[])
      byStatus[row.status] = row.count;
    return Object.freeze({
      queued: byStatus["queued"] ?? 0,
      running: byStatus["running"] ?? 0,
      byStatus: Object.freeze(byStatus),
    });
  }

  private settledSummaries(
    input: Input<"settledSummaries">,
  ): readonly { readonly id: string; readonly summaryRef: string }[] {
    const limit = Math.min(Math.max(1, Math.trunc(input.limit)), MAX_LISTED);
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT id, summary_ref AS summaryRef FROM inbox_events
             WHERE owner_id = ? AND agent_id = ? AND summary_ref IS NOT NULL
               AND status IN (${SETTLED.map(() => "?").join(", ")})
             ORDER BY updated_at, id LIMIT ?`,
          )
          .all(input.ownerId, input.agentId, ...SETTLED, limit) as {
          id: string;
          summaryRef: string;
        }[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private summaryReferenced(input: Input<"summaryReferenced">): boolean {
    const summaryRef = this.text(input.summaryRef, 256, "summary reference");
    return (
      this.database
        .prepare(
          "SELECT 1 FROM inbox_events WHERE owner_id = ? AND agent_id = ? AND summary_ref = ?",
        )
        .get(input.ownerId, input.agentId, summaryRef) !== undefined
    );
  }

  private clearSummary(input: Input<"clearSummary">): boolean {
    const id = this.text(input.id, 128, "id");
    return (
      this.database
        .prepare(
          `UPDATE inbox_events SET summary_ref = NULL
           WHERE owner_id = ? AND agent_id = ? AND id = ? AND summary_ref = ?
             AND status IN (${SETTLED.map(() => "?").join(", ")})`,
        )
        .run(input.ownerId, input.agentId, id, input.summaryRef, ...SETTLED).changes > 0
    );
  }
}
