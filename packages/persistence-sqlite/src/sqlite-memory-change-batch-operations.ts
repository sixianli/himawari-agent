import type {
  MemoryBatchSourceMessage,
  MemoryCascadeBacklog,
  MemoryCascadeRequest,
  MemoryChangeBatch,
  MemoryChangeBatchFlagRecord,
  MemoryChangeBatchItem,
  MemoryChangeBatchOutcomes,
  MemoryChangeBatchPosition,
  MemoryChangeBatchResumable,
  MemoryChangeBatchRule,
  MemoryChangeBatchRuleAction,
  MemoryChangeBatchStatus,
} from "@himawari-agent/application";
import type { AgentId, MemoryId, OwnerId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,127}$/u;
const FINISHED = new Set(["completed", "failed", "gave_up"]);
const ACTIONS = new Set(["created", "updated", "trashed"]);
const OUTCOMES = new Set(["cascaded", "skipped"]);
const RULE_ACTIONS = new Set<MemoryChangeBatchRuleAction>(["updated", "suspended", "unsure"]);
const RULE_PARAMETERS_MAX = 16_384;

const ruleItemColumns = `batch_id AS batchId, rule_id AS ruleId, action,
  before_revision AS beforeRevision, before_status AS beforeStatus,
  before_parameters AS beforeParameters, after_revision AS afterRevision,
  after_parameters AS afterParameters, recorded_at AS recordedAt,
  undone_revision AS undoneRevision`;

type RuleItemRow = Omit<MemoryChangeBatchRule, "beforeParameters" | "afterParameters"> & {
  readonly beforeParameters: string;
  readonly afterParameters: string | null;
};

type ChangeRuleInput = {
  batchId: string;
  ruleId: string;
  expectedRevision: number;
  action: MemoryChangeBatchRuleAction;
  parameters: Readonly<Record<string, unknown>> | null;
  now: string;
};

function ruleItem(row: RuleItemRow): MemoryChangeBatchRule {
  return Object.freeze({
    ...row,
    beforeParameters: JSON.parse(row.beforeParameters) as unknown,
    afterParameters:
      row.afterParameters === null ? null : (JSON.parse(row.afterParameters) as unknown),
  });
}

const batchColumns = `id, owner_id AS ownerId, agent_id AS agentId, kind, status, attempts,
  charged_attempts AS chargedAttempts,
  source_through_at AS sourceThroughAt, source_through_message_id AS sourceThroughMessageId,
  output_ref AS outputRef, error_code AS errorCode, started_at AS startedAt,
  finished_at AS finishedAt, undone_at AS undoneAt, source_thread_id AS sourceThreadId,
  source_run_id AS sourceRunId, claimed_by AS claimedBy`;

const itemColumns = `batch_id AS batchId, ordinal, memory_id AS memoryId, action,
  before_revision AS beforeRevision, before_content_ref AS beforeContentRef,
  before_stance AS beforeStance, after_revision AS afterRevision,
  undone_revision AS undoneRevision`;

type BatchRow = Omit<MemoryChangeBatch, "sourceThrough"> & {
  readonly sourceThroughAt: string | null;
  readonly sourceThroughMessageId: string | null;
};

type Scope = { ownerId: OwnerId; agentId: AgentId };

type BeginInput = Scope & {
  id: string;
  kind: string;
  startedAt: string;
  claimedBy: string;
  sourceThreadId?: string;
  sourceRunId?: string;
};

type SplitInput = {
  id: string;
  status: Exclude<MemoryChangeBatchStatus, "running">;
  sourceThrough: MemoryChangeBatchPosition;
  nextId: string;
  nextThrough: MemoryChangeBatchPosition;
  errorCode: string | null;
  finishedAt: string;
};

const RUNS_PER_LOOKUP = 200;

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= max;
}

function validPosition(value: unknown): boolean {
  if (value === null) return true;
  const position = value as MemoryChangeBatchPosition;
  return typeof value === "object" && validTime(position.at) && text(position.messageId, 256);
}

function validQueryPosition(value: MemoryChangeBatchPosition | null): boolean {
  return validPosition(value) || (value !== null && validTime(value.at) && value.messageId === "");
}

function fromRow({ sourceThroughAt, sourceThroughMessageId, ...row }: BatchRow): MemoryChangeBatch {
  return Object.freeze({
    ...row,
    sourceThrough:
      sourceThroughAt === null || sourceThroughMessageId === null
        ? null
        : Object.freeze({ at: sourceThroughAt, messageId: sourceThroughMessageId }),
  });
}

export class SqliteMemoryChangeBatchOperations {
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
      case "memoryChangeBatch.position":
        return this.position(payload as Scope & { kind: string });
      case "memoryChangeBatch.resumable":
        return this.resumable(payload as Scope & { kind: string });
      case "memoryChangeBatch.sourceMessagesAfter":
        return this.sourceMessagesAfter(
          payload as Scope & { after: MemoryChangeBatchPosition | null; limit: number },
        );
      case "memoryChangeBatch.begin":
        return this.begin(payload as BeginInput);
      case "memoryChangeBatch.attachOutput":
        return this.attachOutput(payload as { id: string; outputRef: string });
      case "memoryChangeBatch.recordItem":
        return this.recordItem(
          (payload as { item: Omit<MemoryChangeBatchItem, "undoneRevision"> }).item,
        );
      case "memoryChangeBatch.finish":
        return this.finish(
          payload as {
            id: string;
            status: Exclude<MemoryChangeBatchStatus, "running">;
            sourceThrough: MemoryChangeBatchPosition | null;
            errorCode: string | null;
            finishedAt: string;
            charged: boolean;
          },
        );
      case "memoryChangeBatch.split":
        return this.split(payload as SplitInput);
      case "memoryChangeBatch.read":
        return this.read((payload as { id: string }).id);
      case "memoryChangeBatch.listItems":
        return this.listItems((payload as { batchId: string }).batchId);
      case "memoryChangeBatch.list":
        return this.list(payload as Scope & { limit: number });
      case "memoryChangeBatch.listForRuns":
        return this.listForRuns(payload as Scope & { runIds: readonly string[] });
      case "memoryChangeBatch.markItemUndone":
        return this.markItemUndone(
          payload as { batchId: string; ordinal: number; undoneRevision: number },
        );
      case "memoryChangeBatch.markUndone":
        return this.markUndone(payload as { id: string; undoneAt: string });
      case "memoryChangeBatch.pendingCascades":
        return this.pendingCascades(payload as Scope & { limit: number });
      case "memoryChangeBatch.cascadeBacklog":
        return this.cascadeBacklog(payload as Scope);
      case "memoryChangeBatch.cascadeRequest":
        return this.cascadeRequest(payload as Scope & { id: number });
      case "memoryChangeBatch.outcomesSince":
        return this.outcomesSince(payload as Scope & { since: string });
      case "memoryChangeBatch.requestCascadeForNew":
        return this.requestCascadeForNew(
          payload as Scope & { memoryId: string; afterRevision: number; requestedAt: string },
        );
      case "memoryChangeBatch.finishCascade":
        return this.finishCascade(
          payload as {
            id: number;
            batchId: string | null;
            outcome: "cascaded" | "skipped";
            doneAt: string;
          },
        );
      case "memoryChangeBatch.writtenByBatch":
        return this.writtenByBatch(payload as { memoryId: MemoryId; revision: number });
      case "memoryChangeBatch.recordFlag":
        return this.recordFlag(payload as MemoryChangeBatchFlagRecord);
      case "memoryChangeBatch.listFlags":
        return this.listFlags((payload as { batchId: string }).batchId);
      case "memoryChangeBatch.changeRule":
        return this.changeRule(payload as ChangeRuleInput);
      case "memoryChangeBatch.listRules":
        return this.listRules((payload as { batchId: string }).batchId);
      case "memoryChangeBatch.undoRule":
        return this.undoRule(payload as { batchId: string; ruleId: string; now: string });
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown memory batch operation ${operation}`);
    }
  }

  private position(input: Scope & { kind: string }): MemoryChangeBatchPosition | null {
    const row = this.database
      .prepare(
        `SELECT source_through_at AS at, source_through_message_id AS messageId
        FROM memory_change_batches
        WHERE owner_id = ? AND agent_id = ? AND kind = ? AND status IN ('completed', 'gave_up')
          AND source_through_at IS NOT NULL
        ORDER BY source_through_at DESC, source_through_message_id DESC LIMIT 1`,
      )
      .get(input.ownerId, input.agentId, input.kind) as MemoryChangeBatchPosition | undefined;
    return row ? Object.freeze({ ...row }) : null;
  }

  private resumable(input: Scope & { kind: string }): MemoryChangeBatchResumable | null {
    const row = this.database
      .prepare(
        `SELECT ${batchColumns} FROM memory_change_batches
        WHERE owner_id = ? AND agent_id = ? AND kind = ? AND status = 'failed'
          AND source_through_at IS NOT NULL
        ORDER BY source_through_at ASC, source_through_message_id ASC LIMIT 1`,
      )
      .get(input.ownerId, input.agentId, input.kind) as BatchRow | undefined;
    if (!row) return null;
    const batch = fromRow(row);
    const through = batch.sourceThrough as MemoryChangeBatchPosition;
    const before = this.database
      .prepare(
        `SELECT source_through_at AS at, source_through_message_id AS messageId
        FROM memory_change_batches
        WHERE owner_id = @ownerId AND agent_id = @agentId AND kind = @kind
          AND status IN ('completed', 'gave_up') AND source_through_at IS NOT NULL
          AND (source_through_at < @at
            OR (source_through_at = @at AND source_through_message_id < @messageId))
        ORDER BY source_through_at DESC, source_through_message_id DESC LIMIT 1`,
      )
      .get({
        ownerId: input.ownerId,
        agentId: input.agentId,
        kind: input.kind,
        at: through.at,
        messageId: through.messageId,
      }) as MemoryChangeBatchPosition | undefined;
    return Object.freeze({ batch, from: before ? Object.freeze({ ...before }) : null });
  }

  private sourceMessagesAfter(
    input: Scope & { after: MemoryChangeBatchPosition | null; limit: number },
  ): readonly MemoryBatchSourceMessage[] {
    if (
      !validQueryPosition(input.after) ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 2000
    )
      this.fail("PORT_INVALID_OPERATION", "Memory source listing is invalid");
    return (
      this.database
        .prepare(
          `SELECT m.id, m.thread_id AS threadId, m.sequence, m.role, m.content_ref AS contentRef,
            m.classification AS dataClassification, m.committed_at AS committedAt
          FROM thread_messages m
          JOIN threads t ON t.id = m.thread_id
          WHERE m.owner_id = @ownerId AND m.agent_id = @agentId
            AND m.role IN ('owner', 'agent') AND m.internal = 0
            AND m.message_status = 'committed'
            AND t.status = 'open' AND t.origin = 'owner'
            AND (@afterAt IS NULL OR m.committed_at > @afterAt
              OR (m.committed_at = @afterAt AND m.id > @afterId))
          ORDER BY m.committed_at ASC, m.id ASC LIMIT @limit`,
        )
        .all({
          ownerId: input.ownerId,
          agentId: input.agentId,
          afterAt: input.after?.at ?? null,
          afterId: input.after?.messageId ?? null,
          limit: input.limit,
        }) as MemoryBatchSourceMessage[]
    ).map((row) => Object.freeze({ ...row }));
  }

  private begin(input: BeginInput): MemoryChangeBatch {
    this.assertDiskHeadroom();
    if (
      !text(input.id, 128) ||
      !text(input.kind, 40) ||
      !validTime(input.startedAt) ||
      !text(input.claimedBy, 256) ||
      (input.sourceThreadId !== undefined && !text(input.sourceThreadId, 256)) ||
      (input.sourceRunId !== undefined && !text(input.sourceRunId, 256))
    )
      this.fail("PORT_INVALID_OPERATION", "Memory batch is invalid");
    return this.database.transaction(() => {
      const existing = this.read(input.id);
      if (existing) {
        if (
          existing.ownerId !== input.ownerId ||
          existing.agentId !== input.agentId ||
          existing.kind !== input.kind
        )
          this.fail("PORT_CONFLICT", "Memory batch identity conflicts");
        if (existing.status === "running")
          this.database
            .prepare(
              `UPDATE memory_change_batches SET attempts = min(attempts + 1, 100),
                started_at = ?, claimed_by = ?
              WHERE id = ?`,
            )
            .run(input.startedAt, input.claimedBy, input.id);
        if (existing.status === "failed")
          this.database
            .prepare(
              `UPDATE memory_change_batches SET status = 'running', started_at = ?,
                finished_at = NULL, claimed_by = ?
              WHERE id = ?`,
            )
            .run(input.startedAt, input.claimedBy, input.id);
      } else {
        const known = this.database
          .prepare("SELECT 1 FROM memory_change_batch_kinds WHERE kind = ?")
          .get(input.kind);
        if (!known) this.fail("PORT_INVALID_OPERATION", "Memory batch kind is unknown");
        this.database
          .prepare(
            `INSERT INTO memory_change_batches (
              id, owner_id, agent_id, kind, status, attempts, started_at,
              source_thread_id, source_run_id, claimed_by
            ) VALUES (?, ?, ?, ?, 'running', 1, ?, ?, ?, ?)`,
          )
          .run(
            input.id,
            input.ownerId,
            input.agentId,
            input.kind,
            input.startedAt,
            input.sourceThreadId ?? null,
            input.sourceRunId ?? null,
            input.claimedBy,
          );
      }
      const saved = this.read(input.id);
      if (!saved) return this.fail("PORT_NOT_FOUND", "Memory batch not found");
      return saved;
    })();
  }

  private attachOutput(input: { id: string; outputRef: string }): void {
    this.assertDiskHeadroom();
    if (!text(input.outputRef, 400))
      this.fail("PORT_INVALID_OPERATION", "Memory batch output is invalid");
    const changed = this.database
      .prepare(
        "UPDATE memory_change_batches SET output_ref = ? WHERE id = ? AND status = 'running'",
      )
      .run(input.outputRef, input.id).changes;
    if (changed !== 1) this.fail("PORT_CONFLICT", "Memory batch is not running");
  }

  private recordItem(item: Omit<MemoryChangeBatchItem, "undoneRevision">): void {
    this.assertDiskHeadroom();
    const revision = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 1;
    if (
      !ACTIONS.has(item.action) ||
      !Number.isSafeInteger(item.ordinal) ||
      item.ordinal < 0 ||
      item.ordinal >= 10000 ||
      !revision(item.afterRevision) ||
      (item.action === "created") !== (item.beforeRevision === null) ||
      (item.beforeRevision !== null && !revision(item.beforeRevision)) ||
      (item.action === "updated" && !text(item.beforeContentRef, 400))
    )
      this.fail("PORT_INVALID_OPERATION", "Memory batch item is invalid");
    const batch = this.read(item.batchId);
    const memory = this.database
      .prepare("SELECT owner_id AS ownerId, agent_id AS agentId FROM memory_records WHERE id = ?")
      .get(item.memoryId) as { ownerId: string; agentId: string } | undefined;
    if (!batch || !memory || memory.ownerId !== batch.ownerId || memory.agentId !== batch.agentId)
      this.fail("PORT_NOT_FOUND", "Memory batch item scope not found");
    this.database
      .prepare(
        `INSERT INTO memory_change_batch_items (
          batch_id, ordinal, memory_id, action, before_revision, before_content_ref,
          before_stance, after_revision
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (batch_id, ordinal) DO NOTHING`,
      )
      .run(
        item.batchId,
        item.ordinal,
        item.memoryId,
        item.action,
        item.beforeRevision,
        item.beforeContentRef,
        item.beforeStance,
        item.afterRevision,
      );
  }

  private finish(input: {
    id: string;
    status: Exclude<MemoryChangeBatchStatus, "running">;
    sourceThrough: MemoryChangeBatchPosition | null;
    errorCode: string | null;
    finishedAt: string;
    charged: boolean;
  }): void {
    if (
      !FINISHED.has(input.status) ||
      !validPosition(input.sourceThrough) ||
      !validTime(input.finishedAt) ||
      typeof input.charged !== "boolean" ||
      (input.errorCode !== null && !ERROR_CODE.test(input.errorCode))
    )
      this.fail("PORT_INVALID_OPERATION", "Memory batch finish is invalid");
    const charge = input.charged ? 1 : 0;
    this.database
      .prepare(
        `UPDATE memory_change_batches SET status = ?, error_code = ?, finished_at = ?,
          source_through_at = ?, source_through_message_id = ?,
          attempts = min(attempts + ?, 100), charged_attempts = min(charged_attempts + ?, 100)
        WHERE id = ?`,
      )
      .run(
        input.status,
        input.errorCode,
        input.finishedAt,
        input.sourceThrough?.at ?? null,
        input.sourceThrough?.messageId ?? null,
        charge,
        charge,
        input.id,
      );
  }

  private split(input: SplitInput): void {
    this.assertDiskHeadroom();
    if (
      !FINISHED.has(input.status) ||
      !text(input.id, 128) ||
      !text(input.nextId, 128) ||
      input.nextId === input.id ||
      input.sourceThrough === null ||
      input.nextThrough === null ||
      !validPosition(input.sourceThrough) ||
      !validPosition(input.nextThrough) ||
      !validTime(input.finishedAt) ||
      (input.errorCode !== null && !ERROR_CODE.test(input.errorCode))
    )
      this.fail("PORT_INVALID_OPERATION", "Memory batch split is invalid");
    const half = input.sourceThrough;
    const rest = input.nextThrough;
    if (half.at > rest.at || (half.at === rest.at && half.messageId >= rest.messageId))
      this.fail("PORT_INVALID_OPERATION", "Memory batch split must leave a later remainder");
    this.database.transaction(() => {
      const batch = this.read(input.id);
      if (!batch || batch.status !== "running")
        this.fail("PORT_CONFLICT", "Memory batch is not running");
      if (this.read(input.nextId)) this.fail("PORT_CONFLICT", "Memory batch identity conflicts");
      const current = batch as MemoryChangeBatch;
      const narrowing = input.status === "failed";
      this.database
        .prepare(
          `UPDATE memory_change_batches SET status = ?, error_code = ?, finished_at = ?,
            source_through_at = ?, source_through_message_id = ?,
            output_ref = CASE WHEN ? THEN NULL ELSE output_ref END,
            attempts = min(attempts + ?, 100),
            charged_attempts = CASE WHEN ? THEN 0 ELSE charged_attempts END
          WHERE id = ?`,
        )
        .run(
          input.status,
          input.errorCode,
          input.finishedAt,
          half.at,
          half.messageId,
          narrowing ? 1 : 0,
          narrowing ? 1 : 0,
          narrowing ? 1 : 0,
          input.id,
        );
      this.database
        .prepare(
          `INSERT INTO memory_change_batches (
            id, owner_id, agent_id, kind, status, attempts, charged_attempts, error_code,
            started_at, finished_at, source_through_at, source_through_message_id,
            source_thread_id, source_run_id
          ) VALUES (?, ?, ?, ?, 'failed', 1, 0, NULL, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.nextId,
          current.ownerId,
          current.agentId,
          current.kind,
          input.finishedAt,
          input.finishedAt,
          rest.at,
          rest.messageId,
          current.sourceThreadId,
          current.sourceRunId,
        );
    })();
  }

  private read(id: string): MemoryChangeBatch | undefined {
    const row = this.database
      .prepare(`SELECT ${batchColumns} FROM memory_change_batches WHERE id = ?`)
      .get(id) as BatchRow | undefined;
    return row ? fromRow(row) : undefined;
  }

  private listItems(batchId: string): readonly MemoryChangeBatchItem[] {
    return (
      this.database
        .prepare(
          `SELECT ${itemColumns} FROM memory_change_batch_items
          WHERE batch_id = ? ORDER BY ordinal ASC`,
        )
        .all(batchId) as (MemoryChangeBatchItem & { memoryId: MemoryId })[]
    ).map((row) => Object.freeze({ ...row }));
  }

  private list(input: Scope & { limit: number }): readonly MemoryChangeBatch[] {
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 200)
      this.fail("PORT_INVALID_OPERATION", "Memory batch listing is invalid");
    return (
      this.database
        .prepare(
          `SELECT ${batchColumns} FROM memory_change_batches b
          WHERE owner_id = ? AND agent_id = ? AND status IN ('completed', 'gave_up')
            AND (
              EXISTS (SELECT 1 FROM memory_change_batch_items i WHERE i.batch_id = b.id)
              OR EXISTS (SELECT 1 FROM memory_change_batch_flags f WHERE f.batch_id = b.id)
              OR EXISTS (SELECT 1 FROM memory_change_batch_rules r WHERE r.batch_id = b.id)
            )
          ORDER BY coalesce(finished_at, started_at) DESC, id ASC LIMIT ?`,
        )
        .all(input.ownerId, input.agentId, input.limit) as BatchRow[]
    ).map(fromRow);
  }

  private listForRuns(input: Scope & { runIds: readonly string[] }): readonly MemoryChangeBatch[] {
    if (
      !Array.isArray(input.runIds) ||
      input.runIds.length > RUNS_PER_LOOKUP ||
      !input.runIds.every((runId) => text(runId, 256))
    )
      this.fail("PORT_INVALID_OPERATION", "Memory batch run lookup is invalid");
    if (input.runIds.length === 0) return [];
    return (
      this.database
        .prepare(
          `SELECT ${batchColumns} FROM memory_change_batches
          WHERE owner_id = ? AND agent_id = ? AND status = 'completed'
            AND source_run_id IN (${input.runIds.map(() => "?").join(", ")})
          ORDER BY coalesce(finished_at, started_at) ASC, id ASC`,
        )
        .all(input.ownerId, input.agentId, ...input.runIds) as BatchRow[]
    ).map(fromRow);
  }

  private markItemUndone(input: { batchId: string; ordinal: number; undoneRevision: number }) {
    this.assertDiskHeadroom();
    if (!Number.isSafeInteger(input.undoneRevision) || input.undoneRevision < 2)
      this.fail("PORT_INVALID_OPERATION", "Memory batch undo revision is invalid");
    const changed = this.database
      .prepare(
        `UPDATE memory_change_batch_items SET undone_revision = ?
        WHERE batch_id = ? AND ordinal = ? AND after_revision < ?`,
      )
      .run(input.undoneRevision, input.batchId, input.ordinal, input.undoneRevision).changes;
    if (changed !== 1) this.fail("PORT_CONFLICT", "Memory batch item cannot be undone");
  }

  private markUndone(input: { id: string; undoneAt: string }): boolean {
    if (!validTime(input.undoneAt))
      this.fail("PORT_INVALID_OPERATION", "Memory batch undo time is invalid");
    return (
      this.database
        .prepare(
          "UPDATE memory_change_batches SET undone_at = ? WHERE id = ? AND undone_at IS NULL",
        )
        .run(input.undoneAt, input.id).changes === 1
    );
  }

  private pendingCascades(input: Scope & { limit: number }): readonly MemoryCascadeRequest[] {
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 200)
      this.fail("PORT_INVALID_OPERATION", "Memory cascade listing is invalid");
    return (
      this.database
        .prepare(
          `SELECT id, memory_id AS memoryId, before_revision AS beforeRevision,
            before_content_ref AS beforeContentRef, after_revision AS afterRevision, trashed,
            requested_at AS requestedAt
          FROM memory_cascade_requests
          WHERE owner_id = ? AND agent_id = ? AND done_at IS NULL
          ORDER BY id ASC LIMIT ?`,
        )
        .all(input.ownerId, input.agentId, input.limit) as (Omit<
        MemoryCascadeRequest,
        "trashed"
      > & { trashed: number })[]
    ).map((row) => Object.freeze({ ...row, trashed: row.trashed === 1 }));
  }

  private cascadeRequest(input: Scope & { id: number }): MemoryCascadeRequest | undefined {
    if (!Number.isSafeInteger(input.id) || input.id < 1)
      this.fail("PORT_INVALID_OPERATION", "Memory cascade request id is invalid");
    const row = this.database
      .prepare(
        `SELECT id, memory_id AS memoryId, before_revision AS beforeRevision,
          before_content_ref AS beforeContentRef, after_revision AS afterRevision, trashed,
          requested_at AS requestedAt
        FROM memory_cascade_requests
        WHERE owner_id = ? AND agent_id = ? AND id = ?`,
      )
      .get(input.ownerId, input.agentId, input.id) as
      | (Omit<MemoryCascadeRequest, "trashed"> & { trashed: number })
      | undefined;
    return row ? Object.freeze({ ...row, trashed: row.trashed === 1 }) : undefined;
  }

  private cascadeBacklog(input: Scope): MemoryCascadeBacklog {
    const row = this.database
      .prepare(
        `SELECT count(*) AS count, min(requested_at) AS oldestAt
        FROM memory_cascade_requests
        WHERE owner_id = ? AND agent_id = ? AND done_at IS NULL`,
      )
      .get(input.ownerId, input.agentId) as { count: number; oldestAt: string | null };
    return Object.freeze({ count: row.count, oldestAt: row.oldestAt });
  }

  private outcomesSince(input: Scope & { since: string }): MemoryChangeBatchOutcomes {
    if (!validTime(input.since))
      this.fail("PORT_INVALID_OPERATION", "Memory batch outcome window is invalid");
    const outcomes = this.database
      .prepare(
        `SELECT coalesce(sum(status = 'completed'), 0) AS completed,
          coalesce(sum(status = 'gave_up'), 0) AS gaveUp
        FROM memory_change_batches
        WHERE owner_id = ? AND agent_id = ? AND finished_at >= ?
          AND status IN ('completed', 'gave_up')`,
      )
      .get(input.ownerId, input.agentId, input.since) as { completed: number; gaveUp: number };
    const latest = this.database
      .prepare(
        `SELECT kind, max(finished_at) AS at FROM memory_change_batches
        WHERE owner_id = ? AND agent_id = ? AND status = 'completed'
        GROUP BY kind`,
      )
      .all(input.ownerId, input.agentId) as { kind: MemoryChangeBatch["kind"]; at: string }[];
    return Object.freeze({
      completed: outcomes.completed,
      gaveUp: outcomes.gaveUp,
      lastCompletedAt: Object.freeze(Object.fromEntries(latest.map(({ kind, at }) => [kind, at]))),
    });
  }

  private requestCascadeForNew(
    input: Scope & { memoryId: string; afterRevision: number; requestedAt: string },
  ): boolean {
    this.assertDiskHeadroom();
    if (
      !text(input.memoryId, 256) ||
      !Number.isSafeInteger(input.afterRevision) ||
      input.afterRevision < 1 ||
      !validTime(input.requestedAt)
    )
      this.fail("PORT_INVALID_OPERATION", "Memory cascade request is invalid");
    return (
      this.database
        .prepare(
          `INSERT INTO memory_cascade_requests (
            owner_id, agent_id, memory_id, before_revision, before_content_ref, after_revision,
            trashed, requested_at
          )
          SELECT owner_id, agent_id, id, NULL, NULL, revision, 0, ?
          FROM memory_records
          WHERE id = ? AND owner_id = ? AND agent_id = ? AND revision = ? AND status = 'active'
            AND category IS NOT 'rule'
          ON CONFLICT (memory_id, after_revision) DO NOTHING`,
        )
        .run(input.requestedAt, input.memoryId, input.ownerId, input.agentId, input.afterRevision)
        .changes === 1
    );
  }

  private finishCascade(input: {
    id: number;
    batchId: string | null;
    outcome: "cascaded" | "skipped";
    doneAt: string;
  }): void {
    this.assertDiskHeadroom();
    if (
      !Number.isSafeInteger(input.id) ||
      !OUTCOMES.has(input.outcome) ||
      !validTime(input.doneAt) ||
      (input.batchId !== null && !text(input.batchId, 128))
    )
      this.fail("PORT_INVALID_OPERATION", "Memory cascade finish is invalid");
    this.database
      .prepare(
        `UPDATE memory_cascade_requests SET batch_id = ?, outcome = ?, done_at = ?
        WHERE id = ? AND done_at IS NULL`,
      )
      .run(input.batchId, input.outcome, input.doneAt, input.id);
  }

  private writtenByBatch(input: { memoryId: MemoryId; revision: number }): boolean {
    if (!text(input.memoryId, 256) || !Number.isSafeInteger(input.revision))
      this.fail("PORT_INVALID_OPERATION", "Memory batch lookup is invalid");
    return (
      this.database
        .prepare(
          `SELECT 1 FROM memory_change_batch_items i
          JOIN memory_change_batches b ON b.id = i.batch_id
          WHERE i.memory_id = ?
            AND ((b.kind = 'cascade' AND i.after_revision = ?) OR i.undone_revision = ?)
          LIMIT 1`,
        )
        .get(input.memoryId, input.revision, input.revision) !== undefined
    );
  }

  private recordFlag(input: MemoryChangeBatchFlagRecord): void {
    this.assertDiskHeadroom();
    if (!text(input.batchId, 128) || !text(input.flag, 40) || !validTime(input.flaggedAt))
      this.fail("PORT_INVALID_OPERATION", "Memory batch flag is invalid");
    const batch = this.read(input.batchId);
    const memory = this.database
      .prepare("SELECT owner_id AS ownerId, agent_id AS agentId FROM memory_records WHERE id = ?")
      .get(input.memoryId) as { ownerId: string; agentId: string } | undefined;
    if (!batch || !memory || memory.ownerId !== batch.ownerId || memory.agentId !== batch.agentId)
      this.fail("PORT_NOT_FOUND", "Memory batch flag scope not found");
    this.database
      .prepare(
        `INSERT INTO memory_change_batch_flags (batch_id, memory_id, flag, flagged_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT (batch_id, memory_id) DO NOTHING`,
      )
      .run(input.batchId, input.memoryId, input.flag, input.flaggedAt);
  }

  private listFlags(batchId: string): readonly MemoryChangeBatchFlagRecord[] {
    return (
      this.database
        .prepare(
          `SELECT batch_id AS batchId, memory_id AS memoryId, flag, flagged_at AS flaggedAt
          FROM memory_change_batch_flags WHERE batch_id = ? ORDER BY flagged_at, memory_id`,
        )
        .all(batchId) as MemoryChangeBatchFlagRecord[]
    ).map((row) => Object.freeze({ ...row }));
  }

  private changeRule(input: ChangeRuleInput): MemoryChangeBatchRule | undefined {
    this.assertDiskHeadroom();
    const parameters = input.parameters === null ? null : JSON.stringify(input.parameters);
    if (
      !text(input.batchId, 128) ||
      !text(input.ruleId, 64) ||
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision < 1 ||
      !RULE_ACTIONS.has(input.action) ||
      !validTime(input.now) ||
      (input.action === "unsure") !== (parameters === null) ||
      (parameters !== null &&
        (typeof input.parameters !== "object" ||
          Array.isArray(input.parameters) ||
          parameters.length > RULE_PARAMETERS_MAX))
    )
      this.fail("PORT_INVALID_OPERATION", "Memory batch rule change is invalid");
    return this.database.transaction((): MemoryChangeBatchRule | undefined => {
      const batch = this.read(input.batchId);
      if (!batch) this.fail("PORT_NOT_FOUND", "Memory batch not found");
      const kept = this.ruleItem(input.batchId, input.ruleId);
      if (kept) return kept;
      const rule = this.database
        .prepare(
          `SELECT revision, status, parameters FROM rule_book_rules
          WHERE owner_id = ? AND agent_id = ? AND rule_id = ? AND revision = ? AND status = 'active'`,
        )
        .get(batch.ownerId, batch.agentId, input.ruleId, input.expectedRevision) as
        | { revision: number; status: string; parameters: string }
        | undefined;
      if (!rule) return undefined;
      const scope = [batch.ownerId, batch.agentId, input.ruleId, rule.revision] as const;
      if (input.action === "updated")
        this.database
          .prepare(
            `UPDATE rule_book_rules SET parameters = ?, revision = revision + 1, updated_at = ?
            WHERE owner_id = ? AND agent_id = ? AND rule_id = ? AND revision = ?`,
          )
          .run(parameters, input.now, ...scope);
      if (input.action === "suspended")
        this.database
          .prepare(
            `UPDATE rule_book_rules SET status = 'suspended', suspend_reason = 'parameters_changed',
              suggestion = ?, review_after = NULL, review_attempts = 0, review_failure = NULL,
              revision = revision + 1, updated_at = ?
            WHERE owner_id = ? AND agent_id = ? AND rule_id = ? AND revision = ?`,
          )
          .run(parameters, input.now, ...scope);
      const afterRevision = input.action === "unsure" ? rule.revision : rule.revision + 1;
      if (input.action !== "unsure")
        this.ruleHistory(batch.ownerId, batch.agentId, input.ruleId, `cascade_${input.action}`);
      this.database
        .prepare(
          `INSERT INTO memory_change_batch_rules (
            batch_id, owner_id, agent_id, rule_id, action, before_revision, before_status,
            before_parameters, after_revision, after_parameters, recorded_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.batchId,
          batch.ownerId,
          batch.agentId,
          input.ruleId,
          input.action,
          rule.revision,
          rule.status,
          rule.parameters,
          afterRevision,
          parameters,
          input.now,
        );
      return this.ruleItem(input.batchId, input.ruleId);
    })();
  }

  private ruleHistory(ownerId: string, agentId: string, ruleId: string, reason: string): void {
    this.database
      .prepare(
        `INSERT INTO rule_book_history (
          owner_id, agent_id, rule_id, revision, parameters, status, source, source_memory_id,
          change_reason, changed_at
        ) SELECT owner_id, agent_id, rule_id, revision, parameters, status, source,
          source_memory_id, ?, updated_at
        FROM rule_book_rules WHERE owner_id = ? AND agent_id = ? AND rule_id = ?`,
      )
      .run(reason, ownerId, agentId, ruleId);
  }

  private ruleItem(batchId: string, ruleId: string): MemoryChangeBatchRule | undefined {
    const row = this.database
      .prepare(
        `SELECT ${ruleItemColumns} FROM memory_change_batch_rules WHERE batch_id = ? AND rule_id = ?`,
      )
      .get(batchId, ruleId) as RuleItemRow | undefined;
    return row ? ruleItem(row) : undefined;
  }

  private listRules(batchId: string): readonly MemoryChangeBatchRule[] {
    if (!text(batchId, 128)) this.fail("PORT_INVALID_OPERATION", "Memory batch id is invalid");
    return (
      this.database
        .prepare(
          `SELECT ${ruleItemColumns} FROM memory_change_batch_rules
          WHERE batch_id = ? ORDER BY recorded_at, rule_id`,
        )
        .all(batchId) as RuleItemRow[]
    ).map(ruleItem);
  }

  private undoRule(input: { batchId: string; ruleId: string; now: string }): boolean {
    this.assertDiskHeadroom();
    if (!text(input.batchId, 128) || !text(input.ruleId, 64) || !validTime(input.now))
      this.fail("PORT_INVALID_OPERATION", "Memory batch rule undo is invalid");
    return this.database.transaction((): boolean => {
      const item = this.ruleItem(input.batchId, input.ruleId);
      const batch = this.read(input.batchId);
      if (!item || !batch || item.action === "unsure" || item.undoneRevision !== null) return false;
      const restored = this.database
        .prepare(
          `UPDATE rule_book_rules SET parameters = ?, status = ?, suspend_reason = NULL,
            suggestion = NULL, review_after = NULL, review_attempts = 0, review_failure = NULL,
            revision = revision + 1, updated_at = ?
          WHERE owner_id = ? AND agent_id = ? AND rule_id = ? AND revision = ?`,
        )
        .run(
          JSON.stringify(item.beforeParameters),
          item.beforeStatus,
          input.now,
          batch.ownerId,
          batch.agentId,
          input.ruleId,
          item.afterRevision,
        ).changes;
      if (restored !== 1) return false;
      this.ruleHistory(batch.ownerId, batch.agentId, input.ruleId, "batch_undone");
      this.database
        .prepare(
          `UPDATE memory_change_batch_rules SET undone_revision = ?
          WHERE batch_id = ? AND rule_id = ?`,
        )
        .run(item.afterRevision + 1, input.batchId, input.ruleId);
      return true;
    })();
  }
}
