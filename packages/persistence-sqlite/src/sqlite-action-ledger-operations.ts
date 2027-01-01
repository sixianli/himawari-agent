import {
  ACTION_LEDGER_BASES,
  ACTION_LEDGER_LOCALES,
  ACTION_WITHDRAWN_ERROR_CODE,
  type ActionLedgerEntry,
  type ActionLedgerStorePort,
} from "@himawari-agent/application/action-ledger";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof ActionLedgerStorePort> = Parameters<ActionLedgerStorePort[TName]>[0];

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const LIST_LIMIT = 200;
const SETTLED = new Set(["done", "not_done", "unknown"]);
const UNDO = new Set(["program", "assisted", "none"]);

interface Row {
  readonly id: string;
  readonly owner_id: string;
  readonly agent_id: string;
  readonly run_id: string;
  readonly tool_call_id: string;
  readonly step: string | null;
  readonly thread_id: string;
  readonly tool: string;
  readonly capability_ref: string;
  readonly detail: string;
  readonly title: string | null;
  readonly preview: string | null;
  readonly undo: ActionLedgerEntry["undo"];
  readonly state: ActionLedgerEntry["state"];
  readonly basis: ActionLedgerEntry["basis"];
  readonly basis_ref: string | null;
  readonly error_code: string | null;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly settled_at: string | null;
  readonly hold_until: string | null;
  readonly undo_of: string | null;
  readonly reason: string | null;
}

function entry(row: Row): ActionLedgerEntry {
  return Object.freeze({
    id: row.id,
    ownerId: row.owner_id,
    agentId: row.agent_id,
    runId: row.run_id,
    toolCallId: row.tool_call_id,
    step: row.step,
    threadId: row.thread_id,
    tool: row.tool,
    capabilityRef: row.capability_ref,
    detail: Object.freeze(JSON.parse(row.detail) as ActionLedgerEntry["detail"]),
    title: row.title,
    preview: row.preview,
    reason: row.reason,
    undo: row.undo,
    state: row.state,
    basis: row.basis,
    basisRef: row.basis_ref,
    errorCode: row.error_code,
    createdAt: row.created_at,
    startedAt: row.started_at,
    settledAt: row.settled_at,
    holdUntil: row.hold_until,
    undoOf: row.undo_of,
  });
}

const ROUND_DELETED = `EXISTS (
  SELECT 1 FROM chat_deletion_rounds round
  JOIN chat_deletions deletion ON deletion.id = round.deletion_id AND deletion.state <> 'restored'
  WHERE round.owner_id = action_ledger.owner_id AND round.agent_id = action_ledger.agent_id
    AND round.run_id = action_ledger.run_id
)`;

export class SqliteActionLedgerOperations {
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

  readonly operations = {
    "actionLedger.record": (payload: Input<"record">) => this.record(payload),
    "actionLedger.start": (payload: Input<"start">) => this.start(payload),
    "actionLedger.settle": (payload: Input<"settle">) => this.settle(payload),
    "actionLedger.confirm": (payload: Input<"confirm">) => this.confirm(payload),
    "actionLedger.withdraw": (payload: Input<"withdraw">) => this.withdraw(payload),
    "actionLedger.putAway": (payload: Input<"putAway">) => this.putAway(payload),
    "actionLedger.get": (payload: Input<"get">) => this.get(payload),
    "actionLedger.latestUndo": (payload: Input<"latestUndo">) => this.latestUndo(payload),
    "actionLedger.list": (payload: Input<"list">) => this.list(payload),
  };

  private invalid(message: string): never {
    return this.fail("PORT_INVALID_OPERATION", message) as never;
  }

  private time(value: unknown): string {
    if (typeof value !== "string" || !TIME.test(value) || Number.isNaN(Date.parse(value)))
      this.invalid("Action ledger time is invalid");
    return value as string;
  }

  private read(ownerId: string, agentId: string, id: string): ActionLedgerEntry | undefined {
    const row = this.database
      .prepare("SELECT * FROM action_ledger WHERE owner_id = ? AND agent_id = ? AND id = ?")
      .get(ownerId, agentId, id) as Row | undefined;
    return row ? entry(row) : undefined;
  }

  private record(input: Input<"record">): ActionLedgerEntry {
    this.assertDiskHeadroom();
    if (!UNDO.has(input.undo)) this.invalid("Action ledger undo mode is invalid");
    if (
      !ACTION_LEDGER_LOCALES.every((locale) => typeof input.detail[locale] === "string") ||
      Object.keys(input.detail).length !== ACTION_LEDGER_LOCALES.length
    )
      this.invalid("Action ledger detail is invalid");
    const createdAt = this.time(input.createdAt);
    const started = input.state === "started";
    if (started && !ACTION_LEDGER_BASES.includes(input.basis))
      this.invalid("Action ledger basis is invalid");
    const holdUntil = started && input.holdUntil !== null ? this.time(input.holdUntil) : null;
    if (input.state !== "asked" && !started) this.invalid("Action ledger state is invalid");
    return this.database.transaction(() => {
      const found = this.read(input.ownerId, input.agentId, input.id);
      if (found) {
        if (started && found.state === "asked")
          this.database
            .prepare(
              `UPDATE action_ledger
               SET state = 'started', basis = ?, basis_ref = ?, started_at = ?, hold_until = ?
               WHERE owner_id = ? AND agent_id = ? AND id = ?`,
            )
            .run(
              input.basis,
              input.basisRef,
              createdAt,
              holdUntil,
              input.ownerId,
              input.agentId,
              input.id,
            );
        return this.read(input.ownerId, input.agentId, input.id) as ActionLedgerEntry;
      }
      this.database
        .prepare(
          `INSERT INTO action_ledger (
             id, owner_id, agent_id, run_id, tool_call_id, step, thread_id, tool, capability_ref,
             detail, title, preview, undo, state, basis, basis_ref, error_code, created_at,
             started_at, settled_at, hold_until, undo_of, reason
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?, ?, ?)`,
        )
        .run(
          input.id,
          input.ownerId,
          input.agentId,
          input.runId,
          input.toolCallId,
          input.step,
          input.threadId,
          input.tool,
          input.capabilityRef,
          JSON.stringify({ zh: input.detail.zh, en: input.detail.en, ja: input.detail.ja }),
          input.title,
          input.preview,
          input.undo,
          input.state,
          started ? input.basis : null,
          started ? input.basisRef : null,
          createdAt,
          started ? createdAt : null,
          holdUntil,
          input.undoOf ?? null,
          input.reason ?? null,
        );
      return this.read(input.ownerId, input.agentId, input.id) as ActionLedgerEntry;
    })();
  }

  private start(input: Input<"start">): ActionLedgerEntry | undefined {
    this.assertDiskHeadroom();
    const at = this.time(input.at);
    if (!ACTION_LEDGER_BASES.includes(input.basis)) this.invalid("Action ledger basis is invalid");
    const holdUntil = input.holdUntil === null ? null : this.time(input.holdUntil);
    return this.database.transaction(() => {
      this.database
        .prepare(
          `UPDATE action_ledger
           SET state = 'started', basis = ?, basis_ref = ?, started_at = ?, hold_until = ?
           WHERE owner_id = ? AND agent_id = ? AND id = ? AND state = 'asked'`,
        )
        .run(input.basis, input.basisRef, at, holdUntil, input.ownerId, input.agentId, input.id);
      return this.read(input.ownerId, input.agentId, input.id);
    })();
  }

  private settle(input: Input<"settle">): readonly ActionLedgerEntry[] {
    this.assertDiskHeadroom();
    const at = this.time(input.at);
    if (!SETTLED.has(input.state)) this.invalid("Action ledger settled state is invalid");
    if (input.state === "done" && input.errorCode !== null)
      this.invalid("Action ledger done entry cannot carry an error");
    const step = input.step === undefined ? null : input.step;
    const rows = this.database
      .prepare(
        `UPDATE action_ledger SET state = ?, error_code = ?, settled_at = ?
         WHERE owner_id = ? AND agent_id = ? AND run_id = ? AND tool_call_id = ?
           AND state = 'started' AND (? IS NULL OR step = ?)
         RETURNING *`,
      )
      .all(
        input.state,
        input.errorCode,
        at,
        input.ownerId,
        input.agentId,
        input.runId,
        input.toolCallId,
        step,
        step,
      ) as Row[];
    return Object.freeze(rows.map(entry));
  }

  private confirm(input: Input<"confirm">): ActionLedgerEntry | undefined {
    this.assertDiskHeadroom();
    const at = this.time(input.at);
    if (input.state !== "done" && input.state !== "not_done")
      this.invalid("Action ledger confirmed state is invalid");
    const row = this.database
      .prepare(
        `UPDATE action_ledger
         SET state = ?, error_code = NULL, settled_at = ?,
           title = CASE WHEN ${ROUND_DELETED} THEN title ELSE ? END,
           preview = CASE WHEN ${ROUND_DELETED} THEN preview ELSE ? END
         WHERE owner_id = ? AND agent_id = ? AND run_id = ? AND tool_call_id = ? AND step = ?
           AND state = 'unknown'
         RETURNING *`,
      )
      .get(
        input.state,
        at,
        input.title,
        input.preview,
        input.ownerId,
        input.agentId,
        input.runId,
        input.toolCallId,
        input.step,
      ) as Row | undefined;
    return row ? entry(row) : undefined;
  }

  private withdraw(input: Input<"withdraw">): ActionLedgerEntry | undefined {
    this.assertDiskHeadroom();
    const at = this.time(input.at);
    return this.database.transaction(() => {
      this.database
        .prepare(
          `UPDATE action_ledger SET state = 'not_done', error_code = ?, settled_at = ?
           WHERE owner_id = ? AND agent_id = ? AND id = ? AND state = 'started'
             AND hold_until IS NOT NULL AND hold_until > ?`,
        )
        .run(ACTION_WITHDRAWN_ERROR_CODE, at, input.ownerId, input.agentId, input.id, at);
      return this.read(input.ownerId, input.agentId, input.id);
    })();
  }

  private putAway(input: Input<"putAway">): void {
    this.assertDiskHeadroom();
    const at = this.time(input.at);
    this.database
      .prepare(
        `INSERT INTO action_ledger_put_away (entry_id, put_away_at)
         SELECT id, @at FROM action_ledger
         WHERE owner_id = @ownerId AND agent_id = @agentId
           AND id IN (SELECT value FROM json_each(@ids))
         ON CONFLICT (entry_id) DO NOTHING`,
      )
      .run({
        at,
        ownerId: input.ownerId,
        agentId: input.agentId,
        ids: JSON.stringify(input.ids),
      });
  }

  private get(input: Input<"get">): ActionLedgerEntry | undefined {
    return this.read(input.ownerId, input.agentId, input.id);
  }

  private latestUndo(input: Input<"latestUndo">): ActionLedgerEntry | undefined {
    const row = this.database
      .prepare(
        `SELECT * FROM action_ledger
         WHERE owner_id = ? AND agent_id = ? AND undo_of = ?
         ORDER BY rowid DESC LIMIT 1`,
      )
      .get(input.ownerId, input.agentId, input.undoOf) as Row | undefined;
    return row ? entry(row) : undefined;
  }

  private list(input: Input<"list">): readonly ActionLedgerEntry[] {
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > LIST_LIMIT)
      this.invalid("Action ledger list limit is invalid");
    const before = input.before;
    if (before) this.time(before.createdAt);
    const rows = this.database
      .prepare(
        `SELECT * FROM action_ledger
         WHERE owner_id = ? AND agent_id = ? AND state <> 'asked'
           AND NOT EXISTS (
             SELECT 1 FROM action_ledger_put_away aside WHERE aside.entry_id = action_ledger.id
           )
           AND (? IS NULL OR run_id = ?)
           AND (? IS NULL OR substr(step, 1, length(?)) = ?)
           AND (? IS NULL OR created_at < ? OR (created_at = ? AND id < ?))
         ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(
        input.ownerId,
        input.agentId,
        input.runId ?? null,
        input.runId ?? null,
        input.stepPrefix ?? null,
        input.stepPrefix ?? null,
        input.stepPrefix ?? null,
        before?.createdAt ?? null,
        before?.createdAt ?? null,
        before?.createdAt ?? null,
        before?.id ?? null,
        input.limit,
      ) as Row[];
    return Object.freeze(rows.map(entry));
  }
}
