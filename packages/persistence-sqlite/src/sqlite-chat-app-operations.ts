import type {
  ChatAppConnectionRecord,
  ChatAppConnectionStatus,
  ChatAppDeliveryKind,
  ChatAppDeliveryRecord,
  ChatAppDeliveryState,
  ChatAppMessageCopies,
  ChatAppMessageRecord,
  ChatAppMessageStatus,
  ChatAppOpenTurn,
  ChatAppScope,
  ChatAppStorePort,
  ChatAppTurnAnswer,
} from "@himawari-agent/application";
import { CHAT_APP_NAME } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import { chatAppOfRun } from "./chat-app-origin.ts";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.ts";

type Input<TName extends keyof ChatAppStorePort> = Parameters<ChatAppStorePort[TName]>[0];

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const CONNECTION_STATUSES: readonly ChatAppConnectionStatus[] = [
  "waiting_for_owner",
  "connected",
  "needs_reconnect",
];
const MESSAGE_STATUSES: readonly ChatAppMessageStatus[] = [
  "waiting",
  "admitted",
  "withdrawn",
  "failed",
];
const DELIVERY_KINDS: readonly ChatAppDeliveryKind[] = [
  "answer",
  "still_working",
  "needs_approval",
  "run_failed",
];
const DELIVERY_STATES: readonly ChatAppDeliveryState[] = ["sending", "sent", "failed"];
const MAXIMUM_LISTED = 200;

const CONNECTION_COLUMNS = `app, status, state_ref AS stateRef, connected_at AS connectedAt,
  updated_at AS updatedAt`;
const MESSAGE_COLUMNS = `app, external_id AS externalId, status, content_ref AS contentRef,
  message_id AS messageId, run_id AS runId, attempts, received_at AS receivedAt`;

export class SqliteChatAppOperations {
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
      case "chatApps.listConnections":
        return this.listConnections(payload as ChatAppScope);
      case "chatApps.saveConnection":
        return this.saveConnection(payload as Input<"saveConnection">);
      case "chatApps.removeConnection":
        return this.removeConnection(payload as Input<"removeConnection">);
      case "chatApps.receive":
        return this.receive(payload as Input<"receive">);
      case "chatApps.readMessage":
        return this.readMessage(payload as Input<"readMessage">);
      case "chatApps.listWaiting":
        return this.listWaiting(payload as Input<"listWaiting">);
      case "chatApps.settleMessage":
        return this.settleMessage(payload as Input<"settleMessage">);
      case "chatApps.clearContent":
        return this.clearContent(payload as Input<"clearContent">);
      case "chatApps.listOpenTurns":
        return this.listOpenTurns(payload as Input<"listOpenTurns">);
      case "chatApps.recordDelivery":
        return this.recordDelivery(payload as Input<"recordDelivery">);
      case "chatApps.closeTurn":
        return this.closeTurn(payload as Input<"closeTurn">);
      case "chatApps.copiesOfMessage":
        return this.copiesOfMessage(payload as Input<"copiesOfMessage">);
      case "chatApps.replaceCopies":
        return this.replaceCopies(payload as Input<"replaceCopies">);
      case "chatApps.appOfRun":
        return chatAppOfRun(this.database, (payload as Input<"appOfRun">).runId);
      case "chatApps.countReceived":
        return this.countReceived(payload as Input<"countReceived">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown chat app operation ${operation}`);
    }
  }

  private invalid(message: string): never {
    return this.fail("PORT_INVALID_OPERATION", message) as never;
  }

  private app(value: unknown): string {
    if (typeof value !== "string" || !CHAT_APP_NAME.test(value))
      this.invalid("Chat app name is invalid");
    return value as string;
  }

  private time(value: unknown): void {
    if (typeof value !== "string" || !TIME.test(value) || Number.isNaN(Date.parse(value)))
      this.invalid("Chat app time is invalid");
  }

  private oneOf(value: unknown, allowed: readonly string[], what: string): void {
    if (typeof value !== "string" || !allowed.includes(value))
      this.invalid(`Chat app ${what} is invalid`);
  }

  private limit(value: unknown): number {
    if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAXIMUM_LISTED)
      this.invalid("Chat app limit is invalid");
    return value as number;
  }

  private listConnections(scope: ChatAppScope): readonly ChatAppConnectionRecord[] {
    return Object.freeze(
      this.database
        .prepare(
          `SELECT ${CONNECTION_COLUMNS} FROM chat_app_connections
           WHERE owner_id = ? AND agent_id = ? ORDER BY app`,
        )
        .all(scope.ownerId, scope.agentId) as ChatAppConnectionRecord[],
    );
  }

  private saveConnection(input: Input<"saveConnection">): readonly string[] {
    this.assertDiskHeadroom();
    const app = this.app(input.app);
    this.oneOf(input.status, CONNECTION_STATUSES, "connection status");
    this.time(input.now);
    if (input.connectedAt !== null) this.time(input.connectedAt);
    if (typeof input.stateRef !== "string" || input.stateRef.length === 0)
      this.invalid("Chat app state reference is invalid");
    return this.database.transaction(() => {
      const before = this.stateRef(input, app);
      this.database
        .prepare(
          `INSERT INTO chat_app_connections (
             owner_id, agent_id, app, status, state_ref, connected_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (owner_id, agent_id, app) DO UPDATE SET status = excluded.status,
             state_ref = excluded.state_ref, connected_at = excluded.connected_at,
             updated_at = excluded.updated_at`,
        )
        .run(
          input.ownerId,
          input.agentId,
          app,
          input.status,
          input.stateRef,
          input.connectedAt,
          input.now,
          input.now,
        );
      return before !== null && before !== input.stateRef ? [before] : [];
    })();
  }

  private stateRef(scope: ChatAppScope, app: string): string | null {
    const row = this.database
      .prepare(
        `SELECT state_ref AS stateRef FROM chat_app_connections
         WHERE owner_id = ? AND agent_id = ? AND app = ?`,
      )
      .get(scope.ownerId, scope.agentId, app) as { stateRef: string } | undefined;
    return row?.stateRef ?? null;
  }

  private removeConnection(input: Input<"removeConnection">): readonly string[] {
    const app = this.app(input.app);
    return this.database.transaction(() => {
      const state = this.stateRef(input, app);
      const contents = this.database
        .prepare(
          `SELECT content_ref FROM chat_app_messages
           WHERE owner_id = ? AND agent_id = ? AND app = ? AND content_ref IS NOT NULL`,
        )
        .pluck()
        .all(input.ownerId, input.agentId, app) as string[];
      this.database
        .prepare(
          `UPDATE chat_app_messages SET content_ref = NULL,
             status = CASE status WHEN 'waiting' THEN 'failed' ELSE status END
           WHERE owner_id = ? AND agent_id = ? AND app = ?`,
        )
        .run(input.ownerId, input.agentId, app);
      this.database
        .prepare("DELETE FROM chat_app_connections WHERE owner_id = ? AND agent_id = ? AND app = ?")
        .run(input.ownerId, input.agentId, app);
      return state === null ? contents : [state, ...contents];
    })();
  }

  private receive(input: Input<"receive">): boolean {
    this.assertDiskHeadroom();
    const app = this.app(input.app);
    this.time(input.now);
    return (
      this.database
        .prepare(
          `INSERT INTO chat_app_messages (
             owner_id, agent_id, app, external_id, status, content_ref, message_id, run_id,
             attempts, received_at, updated_at
           ) VALUES (?, ?, ?, ?, 'waiting', ?, NULL, NULL, 0, ?, ?)
           ON CONFLICT (owner_id, agent_id, app, external_id) DO NOTHING`,
        )
        .run(
          input.ownerId,
          input.agentId,
          app,
          input.externalId,
          input.contentRef,
          input.now,
          input.now,
        ).changes > 0
    );
  }

  private readMessage(input: Input<"readMessage">): ChatAppMessageRecord | undefined {
    return this.database
      .prepare(
        `SELECT ${MESSAGE_COLUMNS} FROM chat_app_messages
         WHERE owner_id = ? AND agent_id = ? AND app = ? AND external_id = ?`,
      )
      .get(input.ownerId, input.agentId, this.app(input.app), input.externalId) as
      | ChatAppMessageRecord
      | undefined;
  }

  private listWaiting(input: Input<"listWaiting">): readonly ChatAppMessageRecord[] {
    return Object.freeze(
      this.database
        .prepare(
          `SELECT ${MESSAGE_COLUMNS} FROM chat_app_messages
           WHERE owner_id = ? AND agent_id = ? AND status = 'waiting'
           ORDER BY received_at, rowid LIMIT ?`,
        )
        .all(input.ownerId, input.agentId, this.limit(input.limit)) as ChatAppMessageRecord[],
    );
  }

  private settleMessage(input: Input<"settleMessage">): void {
    this.oneOf(input.status, MESSAGE_STATUSES, "message status");
    this.time(input.now);
    this.database
      .prepare(
        `UPDATE chat_app_messages SET status = ?, message_id = COALESCE(?, message_id),
           run_id = COALESCE(?, run_id), attempts = attempts + ?, updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND app = ? AND external_id = ?
           AND (status != 'withdrawn' OR ? = 'withdrawn')`,
      )
      .run(
        input.status,
        input.messageId ?? null,
        input.runId ?? null,
        input.attempted ? 1 : 0,
        input.now,
        input.ownerId,
        input.agentId,
        this.app(input.app),
        input.externalId,
        input.status,
      );
  }

  private clearContent(input: Input<"clearContent">): string | null {
    return this.database.transaction(() => {
      const before = this.readMessage(input)?.contentRef ?? null;
      if (before !== null)
        this.database
          .prepare(
            `UPDATE chat_app_messages SET content_ref = NULL
             WHERE owner_id = ? AND agent_id = ? AND app = ? AND external_id = ?`,
          )
          .run(input.ownerId, input.agentId, input.app, input.externalId);
      return before;
    })();
  }

  private listOpenTurns(input: Input<"listOpenTurns">): readonly ChatAppOpenTurn[] {
    const turns = this.database
      .prepare(
        `SELECT turn.app, turn.run_id AS runId, r.thread_id AS threadId, r.status AS runStatus,
           (SELECT fold.run_id FROM run_message_folds fold
             WHERE fold.folded_run_id = turn.run_id) AS foldedInto,
           turn.created_at AS createdAt
         FROM chat_app_turns turn JOIN runs r ON r.id = turn.run_id
         WHERE turn.owner_id = ? AND turn.agent_id = ? AND turn.closed_at IS NULL
           AND r.thread_id IS NOT NULL
         ORDER BY turn.created_at, turn.run_id LIMIT ?`,
      )
      .all(input.ownerId, input.agentId, this.limit(input.limit)) as Omit<
      ChatAppOpenTurn,
      "questions" | "answers" | "deliveries"
    >[];
    const questions = this.database.prepare(
      `SELECT ${MESSAGE_COLUMNS} FROM chat_app_messages
       WHERE run_id = ?
          OR run_id IN (SELECT folded_run_id FROM run_message_folds WHERE run_id = ?)
       ORDER BY received_at, rowid`,
    );
    const answers = this.database.prepare(
      `SELECT id AS messageId, content_ref AS contentRef FROM thread_messages
       WHERE run_id = ? AND role = 'agent' AND internal = 0
         AND message_status = 'committed'
       ORDER BY sequence`,
    );
    const deliveries = this.database.prepare(
      `SELECT kind, subject, state, attempts, reason_code AS reasonCode,
         updated_at AS updatedAt
       FROM chat_app_deliveries WHERE run_id = ? ORDER BY created_at, kind, subject`,
    );
    return Object.freeze(
      turns.map((turn) =>
        Object.freeze({
          ...turn,
          questions: questions.all(turn.runId, turn.runId) as ChatAppMessageRecord[],
          answers: answers.all(turn.runId) as ChatAppTurnAnswer[],
          deliveries: deliveries.all(turn.runId) as ChatAppDeliveryRecord[],
        }),
      ),
    );
  }

  private recordDelivery(input: Input<"recordDelivery">): void {
    this.assertDiskHeadroom();
    this.oneOf(input.kind, DELIVERY_KINDS, "delivery kind");
    this.oneOf(input.state, DELIVERY_STATES, "delivery state");
    this.time(input.now);
    this.database
      .prepare(
        `INSERT INTO chat_app_deliveries (
           run_id, kind, subject, state, attempts, reason_code, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT (run_id, kind, subject) DO UPDATE SET state = excluded.state,
           attempts = attempts + CASE excluded.state WHEN 'sending' THEN 1 ELSE 0 END,
           reason_code = excluded.reason_code, updated_at = excluded.updated_at`,
      )
      .run(
        input.runId,
        input.kind,
        input.subject,
        input.state,
        input.reasonCode?.slice(0, 64) ?? null,
        input.now,
        input.now,
      );
  }

  private closeTurn(input: Input<"closeTurn">): void {
    this.time(input.now);
    this.database
      .prepare(
        `UPDATE chat_app_turns SET closed_at = ?
         WHERE run_id = ? AND owner_id = ? AND agent_id = ? AND closed_at IS NULL`,
      )
      .run(input.now, input.runId, input.ownerId, input.agentId);
  }

  private copiesOfMessage(input: Input<"copiesOfMessage">): ChatAppMessageCopies | null {
    const message = this.database
      .prepare(
        `SELECT content_ref AS contentRef FROM thread_messages
         WHERE id = ? AND owner_id = ? AND agent_id = ? AND role = 'owner'`,
      )
      .get(input.messageId, input.ownerId, input.agentId) as { contentRef: string } | undefined;
    if (!message) return null;
    const runs = this.database
      .prepare(
        `WITH RECURSIVE heard(run_id) AS (
           SELECT run_id FROM thread_messages WHERE id = @messageId AND run_id IS NOT NULL
           UNION
           SELECT run_id FROM run_carried_words WHERE message_id = @messageId
           UNION
           SELECT fold.run_id FROM heard
           JOIN run_message_folds fold ON fold.folded_run_id = heard.run_id
           UNION
           SELECT again.run_id FROM heard
           JOIN run_retries again ON again.retry_of_run_id = heard.run_id
         )
         SELECT run_id FROM heard`,
      )
      .pluck()
      .all({ messageId: input.messageId }) as string[];
    const history = this.database
      .prepare(
        `SELECT payload_ref FROM run_payload_artifacts
         WHERE owner_id = ? AND agent_id = ? AND run_id = ? AND purpose = 'runtime_history'
         ORDER BY created_at, operation_key`,
      )
      .pluck();
    return {
      contentRef: message.contentRef,
      promptRefs: runs.map((runId) => `fold-prompt:${runId}`),
      historyRefs: runs.flatMap(
        (runId) => history.all(input.ownerId, input.agentId, runId) as string[],
      ),
    };
  }

  private replaceCopies(input: Input<"replaceCopies">): void {
    this.assertDiskHeadroom();
    const scope = [input.ownerId, input.agentId] as const;
    const pointers = [
      "UPDATE thread_messages SET content_ref = ? WHERE content_ref = ? AND owner_id = ? AND agent_id = ?",
      "UPDATE triggers SET payload_ref = ? WHERE payload_ref = ? AND owner_id = ? AND agent_id = ?",
      "UPDATE reliable_events SET payload_ref = ? WHERE payload_ref = ? AND owner_id = ? AND agent_id = ?",
      "UPDATE thread_command_receipts SET result_ref = ? WHERE result_ref = ? AND owner_id = ? AND agent_id = ?",
    ].map((sql) => this.database.prepare(sql));
    const artifact = this.database.prepare(
      `UPDATE run_payload_artifacts SET payload_ref = ?, content_digest = ?
       WHERE payload_ref = ? AND owner_id = ? AND agent_id = ?`,
    );
    const upload = this.database.prepare(
      `DELETE FROM thread_artifacts WHERE owner_id = ? AND agent_id = ? AND source = 'upload'
       AND tool_call_id = ?`,
    );
    this.database.transaction(() => {
      for (const ref of input.uploadRefs) upload.run(...scope, `upload:${ref}`);
      for (const { from, to, contentDigest } of input.replacements) {
        for (const pointer of pointers) pointer.run(to, from, ...scope);
        artifact.run(to, contentDigest, from, ...scope);
      }
      this.database
        .prepare(
          "DELETE FROM thread_search_projection WHERE message_id = ? AND owner_id = ? AND agent_id = ?",
        )
        .run(input.messageId, ...scope);
    })();
  }

  private countReceived(
    input: Input<"countReceived">,
  ): readonly { readonly app: string; readonly messages: number }[] {
    this.time(input.since);
    return this.database
      .prepare(
        `SELECT app, COUNT(*) AS messages FROM chat_app_messages
         WHERE owner_id = ? AND agent_id = ? AND received_at >= ? GROUP BY app ORDER BY app`,
      )
      .all(input.ownerId, input.agentId, input.since) as { app: string; messages: number }[];
  }
}
