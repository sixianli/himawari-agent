import { createHash } from "node:crypto";
import type {
  WebPushFeedback,
  WebPushFinishedRun,
  WebPushKind,
  WebPushOutboxItem,
  WebPushScope,
  WebPushStorePort,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import { recordDecisionSignal } from "./decision-signals.ts";
import { insertLedgerRow } from "./sqlite-decision-ledger-operations.ts";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof WebPushStorePort> = Parameters<WebPushStorePort[TName]>[0];

const WEB_PUSH_KINDS: readonly WebPushKind[] = ["reminder", "approval", "run"];

type KindsRow = { reminder: number; approval: number; run: number };

function valid(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export class SqliteWebPushOperations {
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
      case "webPush.readKinds":
        return this.readKinds(payload as WebPushScope);
      case "webPush.setKind":
        return this.setKind(payload as Input<"setKind">);
      case "webPush.readCursor":
        return this.readCursor(payload as Input<"readCursor">);
      case "webPush.enqueue":
        return this.enqueue(payload as Input<"enqueue">);
      case "webPush.listRecent":
        return this.listRecent(payload as Input<"listRecent">);
      case "webPush.deferItem":
        return this.deferItem(payload as Input<"deferItem">);
      case "webPush.recordReactions":
        return this.recordReactions(payload as Input<"recordReactions">);
      case "webPush.listFeedback":
        return this.listFeedback(payload as Input<"listFeedback">);
      case "webPush.listFinishedRuns":
        return this.listFinishedRuns(payload as Input<"listFinishedRuns">);
      case "webPush.prune":
        return this.prune(payload as Input<"prune">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown web push operation ${operation}`);
    }
  }

  private time(value: string) {
    if (!valid(value)) this.fail("PORT_INVALID_OPERATION", "Web push time is invalid");
  }

  private limit(value: number) {
    if (!Number.isSafeInteger(value) || value < 1 || value > 500)
      this.fail("PORT_INVALID_OPERATION", "Web push limit is invalid");
  }

  private readKinds(scope: WebPushScope): readonly WebPushKind[] {
    const row = this.database
      .prepare(
        `SELECT notify_reminder AS reminder, notify_approval AS approval, notify_run AS run
         FROM web_push_account_kinds WHERE owner_id = ? AND agent_id = ?`,
      )
      .get(scope.ownerId, scope.agentId) as KindsRow | undefined;
    if (!row) return WEB_PUSH_KINDS;
    const enabled = [row.reminder, row.approval, row.run];
    return WEB_PUSH_KINDS.filter((_, index) => enabled[index] === 1);
  }

  private setKind(input: Input<"setKind">): readonly WebPushKind[] {
    this.assertDiskHeadroom();
    this.time(input.now);
    const index = WEB_PUSH_KINDS.indexOf(input.kind);
    if (index < 0 || typeof input.enabled !== "boolean")
      this.fail("PORT_INVALID_OPERATION", "Web push kind is invalid");
    const column = ["notify_reminder", "notify_approval", "notify_run"][index] as string;
    const flags = [1, 1, 1];
    flags[index] = input.enabled ? 1 : 0;
    this.database
      .prepare(
        `INSERT INTO web_push_account_kinds (
          owner_id, agent_id, notify_reminder, notify_approval, notify_run, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (owner_id, agent_id) DO UPDATE SET ${column} = excluded.${column},
          updated_at = excluded.updated_at`,
      )
      .run(input.ownerId, input.agentId, ...flags, input.now);
    return this.readKinds(input);
  }

  private readCursor(input: Input<"readCursor">): string | null {
    const row = this.database
      .prepare(
        "SELECT cursor FROM web_push_cursors WHERE owner_id = ? AND agent_id = ? AND source = ?",
      )
      .get(input.ownerId, input.agentId, input.source) as { cursor: string } | undefined;
    return row?.cursor ?? null;
  }

  private enqueue(input: Input<"enqueue">): number {
    this.assertDiskHeadroom();
    this.time(input.now);
    for (const item of input.items) this.assertItem(input, item);
    const insert = this.database.prepare(
      `INSERT INTO web_push_outbox (
        owner_id, agent_id, source_key, kind, source_ref, thread_id, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (owner_id, agent_id, source_key) DO NOTHING`,
    );
    return this.database.transaction(() => {
      let added = 0;
      for (const item of input.items)
        added += insert.run(
          input.ownerId,
          input.agentId,
          item.sourceKey,
          item.kind,
          item.sourceRef,
          item.threadId,
          item.createdAt,
          item.expiresAt,
        ).changes;
      if (input.cursor)
        this.database
          .prepare(
            `INSERT INTO web_push_cursors (owner_id, agent_id, source, cursor, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (owner_id, agent_id, source) DO UPDATE SET cursor = excluded.cursor,
               updated_at = excluded.updated_at`,
          )
          .run(input.ownerId, input.agentId, input.cursor.source, input.cursor.value, input.now);
      return added;
    })();
  }

  private assertItem(scope: WebPushScope, item: WebPushOutboxItem) {
    if (
      item.ownerId !== scope.ownerId ||
      item.agentId !== scope.agentId ||
      !["reminder", "approval", "run"].includes(item.kind) ||
      item.sourceKey.length < 1 ||
      item.sourceKey.length > 256 ||
      item.sourceRef.length < 1 ||
      item.sourceRef.length > 256 ||
      !valid(item.createdAt) ||
      !valid(item.expiresAt)
    )
      this.fail("PORT_INVALID_OPERATION", "Web push item is invalid");
  }

  private listRecent(input: Input<"listRecent">): readonly WebPushOutboxItem[] {
    this.time(input.since);
    this.limit(input.limit);
    return this.database
      .prepare(
        `SELECT owner_id AS ownerId, agent_id AS agentId, source_key AS sourceKey, kind,
           source_ref AS sourceRef, thread_id AS threadId, created_at AS createdAt,
           expires_at AS expiresAt
         FROM web_push_outbox
         WHERE owner_id = ? AND agent_id = ? AND created_at >= ?
         ORDER BY created_at DESC, source_key
         LIMIT ?`,
      )
      .all(input.ownerId, input.agentId, input.since, input.limit) as WebPushOutboxItem[];
  }

  private deferItem(input: Input<"deferItem">): boolean {
    this.time(input.now);
    this.time(input.deferUntil);
    this.time(input.expiresAt);
    if (
      input.ruleRefs.length < 1 ||
      input.ruleRefs.length > 16 ||
      input.ruleRefs.some((ref) => ref.length < 1 || ref.length > 256) ||
      new Set(input.ruleRefs).size !== input.ruleRefs.length
    )
      this.fail("PORT_INVALID_OPERATION", "Web push deferral rule references are invalid");
    const refs = [...input.ruleRefs].sort();
    const digest = createHash("sha256")
      .update(JSON.stringify([input.ownerId, input.agentId, input.sourceKey, input.deferUntil]))
      .digest("hex");
    return this.database
      .transaction(() => {
        const current = this.database.prepare(
          `SELECT 1 FROM rule_book_rules
           WHERE owner_id = ? AND agent_id = ? AND rule_id = ? AND revision = ? AND status IN ('active', 'needs_review')`,
        );
        const stale = refs.some((ref) => {
          const at = ref.lastIndexOf("@");
          return (
            at < 1 ||
            current.get(
              input.ownerId,
              input.agentId,
              ref.slice(0, at),
              Number(ref.slice(at + 1)),
            ) === undefined
          );
        });
        if (stale) return true;
        const stored =
          this.database
            .prepare(
              `UPDATE web_push_outbox SET defer_until = ?, defer_rule_refs = ?, expires_at = ?
             WHERE owner_id = ? AND agent_id = ? AND source_key = ?`,
            )
            .run(
              input.deferUntil,
              JSON.stringify(refs),
              input.expiresAt,
              input.ownerId,
              input.agentId,
              input.sourceKey,
            ).changes > 0;
        if (!stored) return false;
        insertLedgerRow(this.database, {
          id: `web-push-${digest}`,
          ownerId: input.ownerId,
          agentId: input.agentId,
          kind: "web_push",
          decidedAt: input.now,
          outcome: "deferred",
          reasonCode: "push_quiet_hours",
          subjectRef: input.sourceKey,
          inputs: { memoryIds: [], ruleIds: refs },
          reasonRef: null,
          contentRef: null,
          costMicros: 0,
          durationMs: 0,
        });
        return true;
      })
      .immediate();
  }

  private recordReactions(input: Input<"recordReactions">): number {
    this.assertDiskHeadroom();
    this.time(input.now);
    if (input.reactions.length > 50)
      this.fail("PORT_INVALID_OPERATION", "Web push reactions are invalid");
    for (const event of input.reactions) {
      this.time(event.occurredAt);
      if (
        !["opened", "dismissed"].includes(event.reaction) ||
        event.tag.length < 1 ||
        event.tag.length > 64
      )
        this.fail("PORT_INVALID_OPERATION", "Web push reaction is invalid");
    }
    const statements = {
      opened: this.database.prepare(
        `UPDATE web_push_feedback SET opened_at = max(first_sent_at, min(?, ?)), updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND tag = ? AND opened_at IS NULL`,
      ),
      dismissed: this.database.prepare(
        `UPDATE web_push_feedback SET dismissed_at = max(first_sent_at, min(?, ?)), updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND tag = ? AND dismissed_at IS NULL`,
      ),
    };
    const openedFeedback = this.database.prepare(
      `SELECT feedback.source_key AS sourceKey, feedback.opened_at AS openedAt,
        feedback.first_sent_at AS firstSentAt, decision.id AS decisionId
       FROM web_push_feedback feedback
       JOIN decision_ledger decision
         ON decision.owner_id = feedback.owner_id AND decision.agent_id = feedback.agent_id
        AND decision.push_source_key = feedback.source_key AND decision.kind = 'proactive'
       WHERE feedback.owner_id = ? AND feedback.agent_id = ? AND feedback.tag = ?`,
    );
    return this.database.transaction(() => {
      let recorded = 0;
      for (const event of input.reactions) {
        const changes = statements[event.reaction].run(
          event.occurredAt,
          input.now,
          input.now,
          input.ownerId,
          input.agentId,
          event.tag,
        ).changes;
        recorded += changes;
        if (event.reaction !== "opened" || changes === 0) continue;
        const opened = openedFeedback.all(input.ownerId, input.agentId, event.tag) as {
          sourceKey: string;
          openedAt: string;
          firstSentAt: string;
          decisionId: string;
        }[];
        for (const row of opened)
          recordDecisionSignal(this.database, {
            ownerId: input.ownerId,
            agentId: input.agentId,
            decisionId: row.decisionId,
            signal: "opened",
            occurredAt: row.openedAt,
            delayMs: Date.parse(row.openedAt) - Date.parse(row.firstSentAt),
            detail: {},
            sourceRef: row.sourceKey,
            recordedAt: input.now,
          });
      }
      return recorded;
    })();
  }

  private listFeedback(input: Input<"listFeedback">): readonly WebPushFeedback[] {
    this.time(input.sentFrom);
    this.limit(input.limit);
    return this.database
      .prepare(
        `SELECT source_key AS sourceKey, tag, kind, source_ref AS sourceRef,
           thread_id AS threadId, channel, first_sent_at AS firstSentAt, devices,
           opened_at AS openedAt, dismissed_at AS dismissedAt
         FROM web_push_feedback
         WHERE owner_id = ? AND agent_id = ? AND first_sent_at >= ?
         ORDER BY first_sent_at, source_key LIMIT ?`,
      )
      .all(input.ownerId, input.agentId, input.sentFrom, input.limit) as WebPushFeedback[];
  }

  private listFinishedRuns(input: Input<"listFinishedRuns">): readonly WebPushFinishedRun[] {
    this.limit(input.limit);
    const separator = input.afterCursor.indexOf("|");
    const after = separator < 0 ? input.afterCursor : input.afterCursor.slice(0, separator);
    const afterId = separator < 0 ? "" : input.afterCursor.slice(separator + 1);
    this.time(after);
    return (
      this.database
        .prepare(
          `SELECT id AS runId, thread_id AS threadId, status, updated_at AS finishedAt,
             (SELECT trigger.source_type FROM triggers trigger
               WHERE trigger.id = runs.trigger_id) AS startedBy,
             runs.answer_visible AS answersOwner,
             (SELECT reply.id FROM thread_messages reply
               WHERE reply.run_id = runs.id AND reply.thread_id = runs.thread_id
                 AND reply.role = 'agent' AND reply.message_status = 'committed'
                 AND reply.internal = 0
               ORDER BY reply.sequence DESC LIMIT 1) AS replyMessageId,
             EXISTS (SELECT 1 FROM run_coordination_checkpoints checkpoint
               WHERE checkpoint.owner_id = runs.owner_id AND checkpoint.agent_id = runs.agent_id
                 AND checkpoint.run_id = runs.id
                 AND checkpoint.diagnostic_code = 'RUNTIME_TOOL_RESULT_UNKNOWN') AS resultUnconfirmed
           FROM runs
           WHERE owner_id = ? AND agent_id = ? AND thread_id IS NOT NULL
             AND status IN ('completed', 'failed')
             AND NOT EXISTS (SELECT 1 FROM threads hidden
               WHERE hidden.id = runs.thread_id AND hidden.origin = 'think')
             AND (runs.answer_visible = 1 OR NOT EXISTS (SELECT 1 FROM triggers trigger
               JOIN thread_messages source ON source.id = trigger.source_id
               WHERE trigger.id = runs.trigger_id AND source.internal = 1))
             AND NOT EXISTS (SELECT 1 FROM chat_app_turns answered_there
               WHERE answered_there.run_id = runs.id
                 AND (runs.status != 'failed' OR EXISTS (SELECT 1 FROM chat_app_messages asked
                   WHERE asked.run_id = runs.id)))
             AND NOT EXISTS (SELECT 1 FROM run_background_holds hold
               WHERE hold.owner_id = runs.owner_id AND hold.agent_id = runs.agent_id
                 AND hold.run_id = runs.id)
             AND (updated_at > ? OR (updated_at = ? AND id > ?))
           ORDER BY updated_at, id LIMIT ?`,
        )
        .all(input.ownerId, input.agentId, after, after, afterId, input.limit) as Array<
        Omit<WebPushFinishedRun, "cursor" | "resultUnconfirmed" | "answersOwner"> & {
          resultUnconfirmed: number;
          answersOwner: number;
        }
      >
    ).map((run) => ({
      ...run,
      answersOwner: run.answersOwner === 1,
      resultUnconfirmed: Boolean(run.resultUnconfirmed),
      cursor: `${run.finishedAt}|${run.runId}`,
    }));
  }

  private prune(input: Input<"prune">): number {
    this.time(input.expiredBefore);
    this.limit(input.limit);
    return this.database
      .prepare(
        `DELETE FROM web_push_outbox WHERE rowid IN (
          SELECT rowid FROM web_push_outbox
          WHERE owner_id = ? AND agent_id = ? AND expires_at < ?
          ORDER BY expires_at LIMIT ?)`,
      )
      .run(input.ownerId, input.agentId, input.expiredBefore, input.limit).changes;
  }
}
