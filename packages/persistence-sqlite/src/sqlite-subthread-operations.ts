import { createHash } from "node:crypto";
import type {
  ConditionTaskRecord,
  ResultEntryRecord,
  ResultGoneReason,
  ResultNoticeRecord,
  ResultRecordOutcome,
  ResultWaitOutcome,
  RoundSummaryRecord,
  SubthreadExchangeRecord,
  SubthreadHandOver,
  SubthreadRecord,
  SubthreadStarter,
  SubthreadStorePort,
  SubthreadTimerRecord,
  TaskTreeFacts,
  TaskTreeRoundRunFact,
  TaskTreeRunFact,
  TaskTreeUsageFact,
  ThreadTaskChangeOutcome,
  ThreadTaskChangeRecord,
  ThreadTaskRecord,
  ThreadTaskWrite,
  UntitledRoundRecord,
} from "@himawari-agent/application";
import {
  isDataClassification,
  type RecordedClassification,
  storedClassification,
} from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof SubthreadStorePort> = Parameters<SubthreadStorePort[TName]>[0];

const MAX_TASKS = 200;
const TASK_STATUSES: readonly string[] = ["pending", "in_progress", "completed", "deleted"];
const MAX_CHANGES = 500;
const MAX_BUDGET_MICROS = 1_000_000_000;
const MAX_FOLLOW_UP_WAVES = 64;
const MAX_ROUND_QUERY = 200;
const STARTERS: readonly string[] = ["owner", "self"] satisfies readonly SubthreadStarter[];

const subthreadColumns = `thread_id AS threadId, parent_thread_id AS parentThreadId,
  coalesce(root_thread_id, parent_thread_id) AS rootThreadId, depth, max_layers AS maxLayers, matter,
  open_key AS openKey, opened_by_run_id AS openedByRunId,
  opened_by_tool_call_id AS openedByToolCallId, brief_ref AS briefRef,
  result_ref AS resultRef, classification, status, stuck_at AS stuckAt,
  progress_ref AS progressRef, progress_at AS progressAt, asked_at AS askedAt,
  budget_micros AS budgetMicros, budget_hit_at AS budgetHitAt, title,
  started_by AS startedBy, basis_ref AS basisRef, approval_run_id AS approvalRunId,
  created_at AS createdAt, updated_at AS updatedAt`;

const timerColumns = `id, thread_id AS threadId, schedule, task_ref AS taskRef,
  owner_words_ref AS ownerWordsRef,
  created_by AS createdBy, status, next_at AS nextAt, last_scheduled_at AS lastScheduledAt,
  run_count AS runCount, run_budget_micros AS runBudgetMicros, created_at AS createdAt,
  updated_at AS updatedAt`;
const TIMER_STATUSES: readonly string[] = ["active", "paused", "cancelled", "finished"];
const TIMER_CREATORS: readonly string[] = ["owner", "agreed", "self"];
const MAX_TIMER_LIST = 200;

type TimerRow = Omit<SubthreadTimerRecord, "schedule"> & { readonly schedule: string };

function timer(row: TimerRow): SubthreadTimerRecord {
  return Object.freeze({
    ...row,
    schedule: Object.freeze(JSON.parse(row.schedule) as Record<string, unknown>),
  });
}

const conditionColumns = `id, thread_id AS threadId, title, condition_ref AS conditionRef,
  action_ref AS actionRef, owner_words_ref AS ownerWordsRef, repeat, created_by AS createdBy,
  timer_id AS timerId, status,
  expires_at AS expiresAt, last_checked_at AS lastCheckedAt, met_count AS metCount,
  last_met_at AS lastMetAt, last_met_ref AS lastMetRef, revision, created_at AS createdAt,
  updated_at AS updatedAt`;
const CONDITION_STATUSES: readonly string[] = ["waiting", "done", "stopped", "expired"];
const CONDITION_REPEATS: readonly string[] = ["once", "every"];
const MAX_CONDITION_LIST = 200;

const entryColumns = `e.writer_thread_id AS writerThreadId, e.name, e.version,
  e.summary_ref AS summaryRef, e.body_ref AS bodyRef, e.classification,
  e.external_content AS externalContent, e.created_at AS createdAt`;

const noticeColumns = `id, receiver_thread_id AS receiverThreadId, kind,
  writer_thread_id AS writerThreadId, name, version, reason,
  external_content AS externalContent, created_at AS createdAt`;

type Recorded<T extends { readonly classification: unknown }> = Omit<T, "classification"> & {
  readonly classification: RecordedClassification;
};

type SubthreadRow = Recorded<SubthreadRecord>;

function subthread(row: SubthreadRow): SubthreadRecord {
  return Object.freeze({ ...row, classification: storedClassification(row.classification) });
}

type EntryRow = Omit<Recorded<ResultEntryRecord>, "externalContent"> & {
  readonly externalContent: number;
};
type NoticeRow = Omit<ResultNoticeRecord, "externalContent"> & {
  readonly externalContent: number;
};

function entry(row: EntryRow): ResultEntryRecord {
  return Object.freeze({
    ...row,
    classification: storedClassification(row.classification),
    externalContent: row.externalContent === 1,
  });
}

function noticeId(parts: readonly unknown[]): string {
  return `notice:${createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 48)}`;
}

const taskColumns = `thread_id AS threadId, task_number AS number, status,
  blocked_by AS blockedBy, assignee_thread_id AS assigneeThreadId, content_ref AS contentRef,
  classification, revision, created_at AS createdAt, updated_at AS updatedAt`;

type TaskRow = Omit<Recorded<ThreadTaskRecord>, "blockedBy"> & { readonly blockedBy: string };

function task(row: TaskRow): ThreadTaskRecord {
  return Object.freeze({
    ...row,
    classification: storedClassification(row.classification),
    blockedBy: Object.freeze(JSON.parse(row.blockedBy) as number[]),
  });
}

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function text(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= maximum;
}

function numbers(value: unknown): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_TASKS &&
    value.every((item) => Number.isSafeInteger(item) && item >= 1) &&
    new Set(value).size === value.length
  );
}

const SPENT_COST_MICROS =
  "a.spent_cost_micros + CASE a.status WHEN 'reconcile_required' THEN a.reserved_cost_micros ELSE 0 END";

export class SqliteSubthreadOperations {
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
      case "subthread.open":
        return this.open(payload as Input<"open">);
      case "subthread.read":
        return this.read(payload as Input<"read">);
      case "subthread.readByOpenKey":
        return this.readByOpenKey(payload as Input<"readByOpenKey">);
      case "subthread.list":
        return this.list(payload as Input<"list">);
      case "subthread.settle":
        return this.settle(payload as Input<"settle">);
      case "subthread.stopTree":
        return this.stopTree(payload as Input<"stopTree">);
      case "subthread.countAsOwners":
        return this.countAsOwners(payload as Input<"countAsOwners">);
      case "subthread.reopen":
        return this.reopen(payload as Input<"reopen">);
      case "subthread.branchSpentMicros":
        return this.branchSpentMicros(payload as Input<"branchSpentMicros">);
      case "subthread.listOrphans":
        return this.listOrphans(payload as Input<"listOrphans">);
      case "subthread.taskTreeFacts":
        return this.taskTreeFacts(payload as Input<"taskTreeFacts">);
      case "subthread.recordRoundTitle":
        return this.recordRoundTitle(payload as Input<"recordRoundTitle">);
      case "subthread.untitledRounds":
        return this.untitledRounds(payload as Input<"untitledRounds">);
      case "subthread.roundSummaries":
        return this.roundSummaries(payload as Input<"roundSummaries">);
      case "subthread.createTask":
        return this.createTask(payload as Input<"createTask">);
      case "subthread.updateTask":
        return this.updateTask(payload as Input<"updateTask">);
      case "subthread.listTasks":
        return this.listTasks(payload as Input<"listTasks">);
      case "subthread.listTaskChanges":
        return this.listTaskChanges(payload as Input<"listTaskChanges">);
      case "subthread.noteActivity":
        return this.noteActivity(payload as Input<"noteActivity">);
      case "subthread.listWaiting":
        return this.listWaiting(payload as Input<"listWaiting">);
      case "subthread.listQueued":
        return this.listQueued(payload as Input<"listQueued">);
      case "subthread.listOwnUnread":
        return this.listOwnUnread(payload as Input<"listOwnUnread">);
      case "subthread.lastHandedToMain":
        return this.lastHandedToMain(payload as Input<"lastHandedToMain">);
      case "subthread.spentMicros":
        return this.spentMicros(payload as Input<"spentMicros">);
      case "subthread.recordExchange":
        return this.recordExchange(payload as Input<"recordExchange">);
      case "subthread.listExchanges":
        return this.listExchanges(payload as Input<"listExchanges">);
      case "subthread.listAwaitingApproval":
        return this.listAwaitingApproval(payload as Input<"listAwaitingApproval">);
      case "subthread.createTimer":
        return this.createTimer(payload as Input<"createTimer">);
      case "subthread.readTimer":
        return this.readTimer(payload as Input<"readTimer">);
      case "subthread.listTimers":
        return this.listTimers(payload as Input<"listTimers">);
      case "subthread.listActiveTimers":
        return this.listActiveTimers(payload as Input<"listActiveTimers">);
      case "subthread.listDueTimers":
        return this.listDueTimers(payload as Input<"listDueTimers">);
      case "subthread.advanceTimer":
        return this.advanceTimer(payload as Input<"advanceTimer">);
      case "subthread.setTimerStatus":
        return this.setTimerStatus(payload as Input<"setTimerStatus">);
      case "subthread.createCondition":
        return this.createCondition(payload as Input<"createCondition">);
      case "subthread.readCondition":
        return this.readCondition(payload as Input<"readCondition">);
      case "subthread.listConditions":
        return this.listConditions(payload as Input<"listConditions">);
      case "subthread.changeCondition":
        return this.changeCondition(payload as Input<"changeCondition">);
      case "subthread.noteConditionsChecked":
        return this.noteConditionsChecked(payload as Input<"noteConditionsChecked">);
      case "subthread.markStuck":
        return this.markStuck(payload as Input<"markStuck">);
      case "subthread.recordResult":
        return this.recordResult(payload as Input<"recordResult">);
      case "subthread.listResults":
        return this.listResults(payload as Input<"listResults">);
      case "subthread.readResult":
        return this.readResult(payload as Input<"readResult">);
      case "subthread.waitResult":
        return this.waitResult(payload as Input<"waitResult">);
      case "subthread.listResultNotices":
        return this.listResultNotices(payload as Input<"listResultNotices">);
      case "subthread.deleteResultNotice":
        return this.deleteResultNotice(payload as Input<"deleteResultNotice">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown subthread operation ${operation}`);
    }
  }

  private invalid(message: string): never {
    return this.fail("PORT_INVALID_OPERATION", message);
  }

  private open(input: Input<"open">) {
    if (
      !text(input.threadId, 256) ||
      !text(input.parentThreadId, 256) ||
      !Number.isSafeInteger(input.maxLayers) ||
      input.maxLayers < 2 ||
      input.maxLayers > 21 ||
      !text(input.matter, 128) ||
      (input.title !== undefined && (!text(input.title, 80) || [...input.title].length > 20)) ||
      !text(input.openKey, 128) ||
      !text(input.openedByRunId, 256) ||
      (input.openedByToolCallId !== undefined && !text(input.openedByToolCallId, 256)) ||
      !text(input.briefRef, 256) ||
      (input.startedBy !== undefined && !STARTERS.includes(input.startedBy)) ||
      (input.basisRef !== undefined && !text(input.basisRef, 256)) ||
      !isDataClassification(input.classification) ||
      !validTime(input.now)
    )
      this.invalid("Subthread is invalid");
    this.assertDiskHeadroom();
    return this.database.transaction(() => {
      const existing = this.readByOpenKey(input);
      if (existing) {
        if (
          existing.threadId !== input.threadId ||
          existing.parentThreadId !== input.parentThreadId
        )
          return this.fail("PORT_CONFLICT", "SUBTHREAD_OPEN_KEY_REUSED");
        return Object.freeze({ subthread: existing, created: false });
      }
      const parent = this.read({ ...input, threadId: input.parentThreadId });
      const depth = parent ? parent.depth + 1 : 1;
      const rootThreadId = parent ? parent.rootThreadId : input.parentThreadId;
      const maxLayers = parent ? Math.min(parent.maxLayers, input.maxLayers) : input.maxLayers;
      if (1 + depth > maxLayers) return this.fail("PORT_INVALID_OPERATION", "SUBTHREAD_TOO_DEEP");
      this.database
        .prepare(
          `INSERT INTO subthreads (
            thread_id, owner_id, agent_id, parent_thread_id, root_thread_id, depth, max_layers,
            matter, open_key, opened_by_run_id, opened_by_tool_call_id,
            brief_ref, result_ref, classification, status, title, started_by, basis_ref,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'open', ?, ?, ?, ?, ?)`,
        )
        .run(
          input.threadId,
          input.ownerId,
          input.agentId,
          input.parentThreadId,
          rootThreadId,
          depth,
          maxLayers,
          input.matter,
          input.openKey,
          input.openedByRunId,
          input.openedByToolCallId ?? null,
          input.briefRef,
          input.classification,
          input.title ?? null,
          input.startedBy ?? "owner",
          input.basisRef ?? null,
          input.now,
          input.now,
        );
      const created = this.read(input);
      if (!created) return this.fail("PORT_CONFLICT", "SUBTHREAD_MISSING");
      return Object.freeze({ subthread: created, created: true });
    })();
  }

  private read(input: Input<"read">): SubthreadRecord | undefined {
    const row = this.database
      .prepare(
        `SELECT ${subthreadColumns} FROM subthreads
         WHERE owner_id = ? AND agent_id = ? AND thread_id = ?`,
      )
      .get(input.ownerId, input.agentId, input.threadId) as SubthreadRow | undefined;
    return row ? subthread(row) : undefined;
  }

  private readByOpenKey(input: Input<"readByOpenKey">): SubthreadRecord | undefined {
    const row = this.database
      .prepare(
        `SELECT ${subthreadColumns} FROM subthreads
         WHERE owner_id = ? AND agent_id = ? AND open_key = ?`,
      )
      .get(input.ownerId, input.agentId, input.openKey) as SubthreadRow | undefined;
    return row ? subthread(row) : undefined;
  }

  private list(input: Input<"list">): readonly SubthreadRecord[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${subthreadColumns} FROM subthreads
             WHERE owner_id = ? AND agent_id = ? AND parent_thread_id = ?
             ORDER BY created_at, thread_id`,
          )
          .all(input.ownerId, input.agentId, input.parentThreadId) as SubthreadRow[]
      ).map(subthread),
    );
  }

  private settle(input: Input<"settle">): SubthreadRecord | undefined {
    if (
      (input.to !== "returned" && input.to !== "stopped") ||
      (input.resultRef !== null && !text(input.resultRef, 256)) ||
      !validTime(input.now)
    )
      this.invalid("Subthread settlement is invalid");
    return this.database.transaction(() => {
      this.database
        .prepare(
          `UPDATE subthreads SET status = ?, result_ref = COALESCE(?, result_ref), updated_at = ?
           WHERE owner_id = ? AND agent_id = ? AND thread_id = ? AND status = 'open'`,
        )
        .run(input.to, input.resultRef, input.now, input.ownerId, input.agentId, input.threadId);
      const settled = this.read(input);
      if (settled && settled.status !== "open")
        this.releaseWaits(input, input.threadId, settled.status as ResultGoneReason, input.now);
      return settled;
    })();
  }

  private countAsOwners(input: Input<"countAsOwners">): void {
    if (!text(input.threadId, 256) || !validTime(input.now))
      this.invalid("Subthread origin change is invalid");
    this.database
      .prepare(
        `WITH RECURSIVE tree(thread_id) AS (
           SELECT thread_id FROM subthreads
           WHERE owner_id = ? AND agent_id = ? AND thread_id = ?
           UNION ALL
           SELECT s.thread_id FROM subthreads s
           JOIN tree ON s.parent_thread_id = tree.thread_id
           WHERE s.owner_id = ? AND s.agent_id = ?
         )
         UPDATE subthreads SET started_by = 'owner', updated_at = ?
         WHERE started_by <> 'owner' AND thread_id IN (SELECT thread_id FROM tree)`,
      )
      .run(input.ownerId, input.agentId, input.threadId, input.ownerId, input.agentId, input.now);
  }

  private stopTree(input: Input<"stopTree">): readonly SubthreadRecord[] {
    if (!text(input.threadId, 256) || !validTime(input.now))
      this.invalid("Subthread tree stop is invalid");
    return this.database.transaction(() => {
      const ids = (
        this.database
          .prepare(
            `WITH RECURSIVE tree(thread_id, hops) AS (
               SELECT thread_id, 0 FROM subthreads
               WHERE owner_id = ? AND agent_id = ? AND thread_id = ?
               UNION ALL
               SELECT s.thread_id, tree.hops + 1 FROM subthreads s
               JOIN tree ON s.parent_thread_id = tree.thread_id
               WHERE s.owner_id = ? AND s.agent_id = ?
             )
             SELECT thread_id AS threadId FROM tree ORDER BY hops, thread_id`,
          )
          .all(input.ownerId, input.agentId, input.threadId, input.ownerId, input.agentId) as {
          threadId: string;
        }[]
      ).map((row) => row.threadId);
      const stop = this.database.prepare(
        `UPDATE subthreads SET status = 'stopped', updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND thread_id = ? AND status = 'open'`,
      );
      for (const threadId of ids)
        if (stop.run(input.now, input.ownerId, input.agentId, threadId).changes > 0)
          this.releaseWaits(input, threadId, "stopped", input.now);
      return ids.flatMap((threadId) => {
        const record = this.read({ ...input, threadId });
        return record ? [record] : [];
      });
    })();
  }

  private reopen(input: Input<"reopen">): SubthreadRecord | undefined {
    if (!text(input.threadId, 256) || !validTime(input.now))
      this.invalid("Subthread reopen is invalid");
    this.database
      .prepare(
        `UPDATE subthreads SET status = 'open', updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND thread_id = ? AND status = 'stopped'`,
      )
      .run(input.now, input.ownerId, input.agentId, input.threadId);
    return this.read(input);
  }

  private releaseWaits(
    scope: { readonly ownerId: string; readonly agentId: string },
    writerThreadId: string,
    reason: ResultGoneReason,
    now: string,
  ): void {
    const waits = this.database
      .prepare(
        `SELECT id, waiter_thread_id AS waiterThreadId, name FROM result_board_waits
         WHERE owner_id = ? AND agent_id = ? AND writer_thread_id = ?
         ORDER BY created_at, id`,
      )
      .all(scope.ownerId, scope.agentId, writerThreadId) as {
      id: string;
      waiterThreadId: string;
      name: string;
    }[];
    for (const wait of waits) {
      this.notice(scope, {
        id: noticeId(["gone", wait.id, reason]),
        receiverThreadId: wait.waiterThreadId,
        kind: "gone",
        writerThreadId,
        name: wait.name,
        version: null,
        reason,
        externalContent: false,
        now,
      });
      this.database.prepare("DELETE FROM result_board_waits WHERE id = ?").run(wait.id);
    }
  }

  private notice(
    scope: { readonly ownerId: string; readonly agentId: string },
    notice: {
      readonly id: string;
      readonly receiverThreadId: string;
      readonly kind: ResultNoticeRecord["kind"];
      readonly writerThreadId: string;
      readonly name: string;
      readonly version: number | null;
      readonly reason: ResultGoneReason | null;
      readonly externalContent: boolean;
      readonly now: string;
    },
  ): void {
    this.database
      .prepare(
        `INSERT OR IGNORE INTO result_board_notices (
          id, owner_id, agent_id, receiver_thread_id, kind, writer_thread_id, name, version,
          reason, external_content, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        notice.id,
        scope.ownerId,
        scope.agentId,
        notice.receiverThreadId,
        notice.kind,
        notice.writerThreadId,
        notice.name,
        notice.version,
        notice.reason,
        notice.externalContent ? 1 : 0,
        notice.now,
      );
  }

  private noteActivity(input: Input<"noteActivity">): SubthreadRecord | undefined {
    if (
      !text(input.threadId, 256) ||
      (input.progressRef !== undefined && !text(input.progressRef, 256)) ||
      (input.asked !== undefined && typeof input.asked !== "boolean") ||
      (input.budgetMicros !== undefined &&
        (!Number.isSafeInteger(input.budgetMicros) ||
          input.budgetMicros < 1 ||
          input.budgetMicros > MAX_BUDGET_MICROS)) ||
      (input.budgetHit !== undefined && typeof input.budgetHit !== "boolean") ||
      (input.approvalRunId !== undefined &&
        input.approvalRunId !== null &&
        !text(input.approvalRunId, 256)) ||
      !validTime(input.now)
    )
      this.invalid("Subthread activity is invalid");
    return this.database.transaction(() => {
      if (input.progressRef !== undefined)
        this.database
          .prepare(
            `UPDATE subthreads SET progress_ref = ?, progress_at = ?, updated_at = ?
             WHERE owner_id = ? AND agent_id = ? AND thread_id = ?`,
          )
          .run(
            input.progressRef,
            input.now,
            input.now,
            input.ownerId,
            input.agentId,
            input.threadId,
          );
      if (input.asked !== undefined)
        this.database
          .prepare(
            `UPDATE subthreads SET asked_at = ?, updated_at = ?
             WHERE owner_id = ? AND agent_id = ? AND thread_id = ?`,
          )
          .run(
            input.asked ? input.now : null,
            input.now,
            input.ownerId,
            input.agentId,
            input.threadId,
          );
      if (input.budgetMicros !== undefined)
        this.database
          .prepare(
            `UPDATE subthreads SET budget_micros = ?, budget_hit_at = NULL, updated_at = ?
             WHERE owner_id = ? AND agent_id = ? AND thread_id = ?`,
          )
          .run(input.budgetMicros, input.now, input.ownerId, input.agentId, input.threadId);
      if (input.approvalRunId !== undefined)
        this.database
          .prepare(
            `UPDATE subthreads SET approval_run_id = ?, updated_at = ?
             WHERE owner_id = ? AND agent_id = ? AND thread_id = ?`,
          )
          .run(input.approvalRunId, input.now, input.ownerId, input.agentId, input.threadId);
      if (input.budgetHit !== undefined)
        this.database
          .prepare(
            `UPDATE subthreads SET budget_hit_at = ?, updated_at = ?
             WHERE owner_id = ? AND agent_id = ? AND thread_id = ?`,
          )
          .run(
            input.budgetHit ? input.now : null,
            input.now,
            input.ownerId,
            input.agentId,
            input.threadId,
          );
      return this.read(input);
    })();
  }

  private listWaiting(input: Input<"listWaiting">): readonly string[] {
    if (!text(input.parentThreadId, 256)) this.invalid("Subthread wait query is invalid");
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT DISTINCT w.waiter_thread_id AS threadId FROM result_board_waits w
             JOIN subthreads s ON s.thread_id = w.waiter_thread_id
             WHERE s.owner_id = ? AND s.agent_id = ? AND s.parent_thread_id = ?
             ORDER BY w.waiter_thread_id`,
          )
          .all(input.ownerId, input.agentId, input.parentThreadId) as { threadId: string }[]
      ).map(({ threadId }) => threadId),
    );
  }

  private listQueued(input: Input<"listQueued">): readonly string[] {
    if (!text(input.parentThreadId, 256)) this.invalid("Subthread queue query is invalid");
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT DISTINCT e.thread_id AS threadId FROM inbox_events e
             JOIN subthreads s ON s.thread_id = e.thread_id
             WHERE s.owner_id = ? AND s.agent_id = ? AND s.parent_thread_id = ?
               AND e.status = 'queued'
             ORDER BY e.thread_id`,
          )
          .all(input.ownerId, input.agentId, input.parentThreadId) as { threadId: string }[]
      ).map(({ threadId }) => threadId),
    );
  }

  private listOwnUnread(input: Input<"listOwnUnread">): readonly SubthreadRecord[] {
    if (!text(input.parentThreadId, 256)) this.invalid("Unread subthread query is invalid");
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${subthreadColumns} FROM subthreads
             WHERE owner_id = ? AND agent_id = ? AND parent_thread_id = ?
               AND started_by = 'self' AND status = 'returned'
               AND EXISTS (
                 SELECT 1 FROM inbox_events e
                 WHERE e.subthread_id = subthreads.thread_id AND e.thread_id IS NULL
                   AND e.status IN ('queued', 'running')
               )
             ORDER BY created_at, thread_id`,
          )
          .all(input.ownerId, input.agentId, input.parentThreadId) as SubthreadRow[]
      ).map(subthread),
    );
  }

  private lastHandedToMain(input: Input<"lastHandedToMain">): SubthreadHandOver | undefined {
    if (!text(input.threadId, 256)) this.invalid("Subthread hand-over query is invalid");
    return this.database
      .prepare(
        `SELECT e.outcome AS outcome, d.reason_ref AS silenceRef
         FROM inbox_events e
         LEFT JOIN decision_ledger d ON d.owner_id = e.owner_id AND d.agent_id = e.agent_id
           AND d.id = substr('inbox:' || e.id, 1, 128) AND d.verdict = 'silent'
         WHERE e.owner_id = ? AND e.agent_id = ? AND e.subthread_id = ? AND e.thread_id IS NULL
         ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1`,
      )
      .get(input.ownerId, input.agentId, input.threadId) as SubthreadHandOver | undefined;
  }

  private recordExchange(input: Input<"recordExchange">): void {
    if (
      !text(input.id, 128) ||
      !text(input.threadId, 256) ||
      !text(input.direction, 32) ||
      !text(input.kind, 32) ||
      !text(input.textRef, 256) ||
      !validTime(input.now)
    )
      this.invalid("Subthread exchange is invalid");
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT OR IGNORE INTO subthread_exchanges
          (id, owner_id, agent_id, thread_id, direction, kind, text_ref, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.ownerId,
        input.agentId,
        input.threadId,
        input.direction,
        input.kind,
        input.textRef,
        input.now,
      );
  }

  private listExchanges(input: Input<"listExchanges">): readonly SubthreadExchangeRecord[] {
    if (
      !text(input.threadId, 256) ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 200
    )
      this.invalid("Subthread exchange query is invalid");
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT id, threadId, direction, kind, textRef, createdAt FROM (
               SELECT id, thread_id AS threadId, direction, kind, text_ref AS textRef,
                 created_at AS createdAt, rowid AS seq
               FROM subthread_exchanges
               WHERE owner_id = ? AND agent_id = ? AND thread_id = ?
               ORDER BY created_at DESC, rowid DESC LIMIT ?
             ) ORDER BY createdAt, seq`,
          )
          .all(
            input.ownerId,
            input.agentId,
            input.threadId,
            input.limit,
          ) as SubthreadExchangeRecord[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private listAwaitingApproval(input: Input<"listAwaitingApproval">): readonly SubthreadRecord[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${subthreadColumns} FROM subthreads
             WHERE owner_id = ? AND agent_id = ? AND approval_run_id IS NOT NULL
             ORDER BY thread_id LIMIT 200`,
          )
          .all(input.ownerId, input.agentId) as SubthreadRow[]
      ).map(subthread),
    );
  }

  private createTimer(input: Input<"createTimer">): SubthreadTimerRecord {
    const schedule = JSON.stringify(input.schedule ?? null);
    if (
      !text(input.id, 128) ||
      !text(input.threadId, 256) ||
      typeof input.schedule !== "object" ||
      input.schedule === null ||
      Array.isArray(input.schedule) ||
      schedule.length > 1000 ||
      !text(input.taskRef, 256) ||
      (input.ownerWordsRef !== null && !text(input.ownerWordsRef, 256)) ||
      !TIMER_CREATORS.includes(input.createdBy) ||
      (input.nextAt !== null && !validTime(input.nextAt)) ||
      !Number.isSafeInteger(input.runBudgetMicros) ||
      input.runBudgetMicros < 1 ||
      input.runBudgetMicros > MAX_BUDGET_MICROS ||
      !validTime(input.now)
    )
      this.invalid("Subthread timer is invalid");
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT OR IGNORE INTO subthread_timers
          (id, owner_id, agent_id, thread_id, schedule, task_ref, owner_words_ref, created_by,
           status, next_at, last_scheduled_at, run_count, run_budget_micros, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, NULL, 0, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.ownerId,
        input.agentId,
        input.threadId,
        schedule,
        input.taskRef,
        input.ownerWordsRef,
        input.createdBy,
        input.nextAt,
        input.runBudgetMicros,
        input.now,
        input.now,
      );
    const created = this.readTimer(input);
    if (!created) return this.invalid("Subthread timer was not stored");
    return created;
  }

  private readTimer(input: Input<"readTimer">): SubthreadTimerRecord | undefined {
    if (!text(input.id, 128)) this.invalid("Subthread timer query is invalid");
    const row = this.database
      .prepare(
        `SELECT ${timerColumns} FROM subthread_timers
         WHERE owner_id = ? AND agent_id = ? AND id = ?`,
      )
      .get(input.ownerId, input.agentId, input.id) as TimerRow | undefined;
    return row ? timer(row) : undefined;
  }

  private listTimers(input: Input<"listTimers">): readonly SubthreadTimerRecord[] {
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > MAX_TIMER_LIST)
      this.invalid("Subthread timer list is invalid");
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${timerColumns} FROM subthread_timers
             WHERE owner_id = ? AND agent_id = ?
             ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END,
               coalesce(next_at, updated_at), id
             LIMIT ?`,
          )
          .all(input.ownerId, input.agentId, input.limit) as TimerRow[]
      ).map(timer),
    );
  }

  private listActiveTimers(input: Input<"listActiveTimers">): readonly SubthreadTimerRecord[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${timerColumns} FROM subthread_timers
             WHERE owner_id = ? AND agent_id = ? AND status = 'active'
             ORDER BY id`,
          )
          .all(input.ownerId, input.agentId) as TimerRow[]
      ).map(timer),
    );
  }

  private listDueTimers(input: Input<"listDueTimers">): readonly SubthreadTimerRecord[] {
    if (
      !validTime(input.now) ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > MAX_TIMER_LIST
    )
      this.invalid("Subthread due timer query is invalid");
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${timerColumns} FROM subthread_timers
             WHERE owner_id = ? AND agent_id = ? AND status = 'active'
               AND next_at IS NOT NULL AND next_at <= ?
             ORDER BY next_at, id LIMIT ?`,
          )
          .all(input.ownerId, input.agentId, input.now, input.limit) as TimerRow[]
      ).map(timer),
    );
  }

  private advanceTimer(input: Input<"advanceTimer">): SubthreadTimerRecord | undefined {
    if (
      !text(input.id, 128) ||
      (input.scheduledAt !== null && !validTime(input.scheduledAt)) ||
      (input.nextAt !== null && !validTime(input.nextAt)) ||
      typeof input.finished !== "boolean" ||
      !validTime(input.now)
    )
      this.invalid("Subthread timer advance is invalid");
    this.database
      .prepare(
        `UPDATE subthread_timers SET
           last_scheduled_at = coalesce(?, last_scheduled_at),
           run_count = run_count + CASE WHEN ? IS NULL THEN 0 ELSE 1 END,
           next_at = ?,
           status = CASE WHEN ? = 1 THEN 'finished' ELSE status END,
           updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND id = ? AND status = 'active'
           AND (? IS NULL OR last_scheduled_at IS NULL OR last_scheduled_at < ?)`,
      )
      .run(
        input.scheduledAt,
        input.scheduledAt,
        input.nextAt,
        input.finished ? 1 : 0,
        input.now,
        input.ownerId,
        input.agentId,
        input.id,
        input.scheduledAt,
        input.scheduledAt,
      );
    return this.readTimer(input);
  }

  private setTimerStatus(input: Input<"setTimerStatus">): SubthreadTimerRecord | undefined {
    if (
      !text(input.id, 128) ||
      !Array.isArray(input.from) ||
      input.from.length === 0 ||
      !input.from.every((status) => TIMER_STATUSES.includes(status)) ||
      !TIMER_STATUSES.includes(input.to) ||
      (input.nextAt !== undefined && input.nextAt !== null && !validTime(input.nextAt)) ||
      !validTime(input.now)
    )
      this.invalid("Subthread timer status change is invalid");
    const from = input.from.map(() => "?").join(", ");
    this.database
      .prepare(
        `UPDATE subthread_timers SET status = ?,
           next_at = CASE WHEN ? = 1 THEN ? ELSE next_at END, updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND id = ? AND status IN (${from})`,
      )
      .run(
        input.to,
        input.nextAt === undefined ? 0 : 1,
        input.nextAt ?? null,
        input.now,
        input.ownerId,
        input.agentId,
        input.id,
        ...input.from,
      );
    return this.readTimer(input);
  }

  private createCondition(input: Input<"createCondition">): ConditionTaskRecord {
    if (
      !text(input.id, 128) ||
      !text(input.threadId, 256) ||
      !text(input.title, 256) ||
      !text(input.conditionRef, 256) ||
      !text(input.actionRef, 256) ||
      (input.ownerWordsRef !== null && !text(input.ownerWordsRef, 256)) ||
      !CONDITION_REPEATS.includes(input.repeat) ||
      !TIMER_CREATORS.includes(input.createdBy) ||
      (input.timerId !== null && !text(input.timerId, 128)) ||
      (input.expiresAt !== null && !validTime(input.expiresAt)) ||
      !validTime(input.now)
    )
      this.invalid("Condition task is invalid");
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT OR IGNORE INTO condition_tasks
          (id, owner_id, agent_id, thread_id, title, condition_ref, action_ref, owner_words_ref,
           repeat, created_by, timer_id, status, expires_at, last_checked_at, met_count,
           last_met_at, last_met_ref, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, NULL, 0, NULL, NULL, 0, ?, ?)`,
      )
      .run(
        input.id,
        input.ownerId,
        input.agentId,
        input.threadId,
        input.title,
        input.conditionRef,
        input.actionRef,
        input.ownerWordsRef,
        input.repeat,
        input.createdBy,
        input.timerId,
        input.expiresAt,
        input.now,
        input.now,
      );
    const created = this.readCondition(input);
    if (!created) return this.invalid("Condition task was not stored");
    return created;
  }

  private readCondition(input: Input<"readCondition">): ConditionTaskRecord | undefined {
    if (!text(input.id, 128)) this.invalid("Condition task query is invalid");
    const row = this.database
      .prepare(
        `SELECT ${conditionColumns} FROM condition_tasks
         WHERE owner_id = ? AND agent_id = ? AND id = ?`,
      )
      .get(input.ownerId, input.agentId, input.id) as ConditionTaskRecord | undefined;
    return row ? Object.freeze({ ...row }) : undefined;
  }

  private listConditions(input: Input<"listConditions">): readonly ConditionTaskRecord[] {
    if (
      !Array.isArray(input.statuses) ||
      input.statuses.length === 0 ||
      !input.statuses.every((status) => CONDITION_STATUSES.includes(status)) ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > MAX_CONDITION_LIST
    )
      this.invalid("Condition task list is invalid");
    const statuses = input.statuses.map(() => "?").join(", ");
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${conditionColumns} FROM condition_tasks
             WHERE owner_id = ? AND agent_id = ? AND status IN (${statuses})
             ORDER BY CASE status WHEN 'waiting' THEN 0 ELSE 1 END, created_at, id
             LIMIT ?`,
          )
          .all(
            input.ownerId,
            input.agentId,
            ...input.statuses,
            input.limit,
          ) as ConditionTaskRecord[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private changeCondition(input: Input<"changeCondition">): ConditionTaskRecord | undefined {
    if (
      !text(input.id, 128) ||
      !Number.isSafeInteger(input.revision) ||
      input.revision < 0 ||
      (input.title !== undefined && !text(input.title, 256)) ||
      (input.conditionRef !== undefined && !text(input.conditionRef, 256)) ||
      (input.actionRef !== undefined && !text(input.actionRef, 256)) ||
      (input.expiresAt !== undefined && input.expiresAt !== null && !validTime(input.expiresAt)) ||
      (input.status !== undefined && !CONDITION_STATUSES.includes(input.status)) ||
      (input.met !== undefined && !text(input.met.ref, 256)) ||
      !validTime(input.now)
    )
      this.invalid("Condition task change is invalid");
    const changed = this.database
      .prepare(
        `UPDATE condition_tasks SET
           title = coalesce(?, title),
           condition_ref = coalesce(?, condition_ref),
           action_ref = coalesce(?, action_ref),
           expires_at = CASE WHEN ? = 1 THEN ? ELSE expires_at END,
           status = coalesce(?, status),
           met_count = met_count + ?,
           last_met_at = CASE WHEN ? = 1 THEN ? ELSE last_met_at END,
           last_met_ref = CASE WHEN ? = 1 THEN ? ELSE last_met_ref END,
           revision = revision + 1,
           updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND id = ? AND revision = ?`,
      )
      .run(
        input.title ?? null,
        input.conditionRef ?? null,
        input.actionRef ?? null,
        input.expiresAt === undefined ? 0 : 1,
        input.expiresAt ?? null,
        input.status ?? null,
        input.met ? 1 : 0,
        input.met ? 1 : 0,
        input.now,
        input.met ? 1 : 0,
        input.met?.ref ?? null,
        input.now,
        input.ownerId,
        input.agentId,
        input.id,
        input.revision,
      );
    return changed.changes === 1 ? this.readCondition(input) : undefined;
  }

  private noteConditionsChecked(input: Input<"noteConditionsChecked">): void {
    if (
      !Array.isArray(input.ids) ||
      input.ids.length > MAX_CONDITION_LIST ||
      !input.ids.every((id) => text(id, 128)) ||
      !validTime(input.now)
    )
      this.invalid("Condition task check note is invalid");
    if (input.ids.length === 0) return;
    this.database
      .prepare(
        `UPDATE condition_tasks SET last_checked_at = ?
         WHERE owner_id = ? AND agent_id = ? AND status = 'waiting'
           AND id IN (${input.ids.map(() => "?").join(", ")})`,
      )
      .run(input.now, input.ownerId, input.agentId, ...input.ids);
  }

  private spentMicros(input: Input<"spentMicros">): number {
    if (!text(input.threadId, 256)) this.invalid("Subthread spending query is invalid");
    const row = this.database
      .prepare(
        `SELECT coalesce(sum(${SPENT_COST_MICROS}), 0) AS spent
         FROM model_budget_accounts a
         JOIN runs r ON r.owner_id = a.owner_id AND r.agent_id = a.agent_id
           AND r.id = coalesce(a.run_id, a.title_run_id)
         WHERE a.owner_id = ? AND a.agent_id = ? AND r.thread_id = ?
           AND a.parent_kind IN ('run', 'thread-title')`,
      )
      .get(input.ownerId, input.agentId, input.threadId) as { spent: number };
    return row.spent;
  }

  private branchSpentMicros(input: Input<"branchSpentMicros">): number {
    if (!text(input.threadId, 256)) this.invalid("Subthread spending query is invalid");
    const row = this.database
      .prepare(
        `WITH RECURSIVE tree(thread_id) AS (
           SELECT thread_id FROM subthreads
           WHERE owner_id = ? AND agent_id = ? AND thread_id = ?
           UNION ALL
           SELECT s.thread_id FROM subthreads s
           JOIN tree ON s.parent_thread_id = tree.thread_id
           WHERE s.owner_id = ? AND s.agent_id = ?
         )
         SELECT coalesce(sum(${SPENT_COST_MICROS}), 0) AS spent
         FROM model_budget_accounts a
         JOIN runs r ON r.owner_id = a.owner_id AND r.agent_id = a.agent_id
           AND r.id = coalesce(a.run_id, a.title_run_id)
         WHERE a.owner_id = ? AND a.agent_id = ?
           AND r.thread_id IN (SELECT thread_id FROM tree)
           AND a.parent_kind IN ('run', 'thread-title')`,
      )
      .get(
        input.ownerId,
        input.agentId,
        input.threadId,
        input.ownerId,
        input.agentId,
        input.ownerId,
        input.agentId,
      ) as { spent: number };
    return row.spent;
  }

  private taskTreeFacts(input: Input<"taskTreeFacts">): TaskTreeFacts {
    if (!text(input.runId, 256)) this.invalid("Task tree query is invalid");
    const runColumns = `r.id AS runId, r.thread_id AS threadId, r.status AS status,
           r.created_at AS createdAt, r.updated_at AS updatedAt,
           coalesce((SELECT sum(${SPENT_COST_MICROS})
             FROM model_budget_accounts a
             WHERE a.owner_id = r.owner_id AND a.agent_id = r.agent_id
               AND a.parent_kind IN ('run', 'thread-title')
               AND coalesce(a.run_id, a.title_run_id) = r.id), 0) AS spentMicros`;
    const mainRun = this.database
      .prepare(
        `SELECT ${runColumns} FROM runs r WHERE r.owner_id = ? AND r.agent_id = ? AND r.id = ?`,
      )
      .get(input.ownerId, input.agentId, input.runId) as TaskTreeRunFact | undefined;
    const ids = (
      this.database
        .prepare(
          `WITH RECURSIVE tree(thread_id, hops) AS (
             SELECT thread_id, 0 FROM subthreads
             WHERE owner_id = ? AND agent_id = ? AND opened_by_run_id = ? AND depth = 1
             UNION ALL
             SELECT s.thread_id, tree.hops + 1 FROM subthreads s
             JOIN tree ON s.parent_thread_id = tree.thread_id
             WHERE s.owner_id = ? AND s.agent_id = ?
           )
           SELECT tree.thread_id AS threadId FROM tree
           JOIN subthreads s ON s.thread_id = tree.thread_id
           ORDER BY s.created_at, tree.hops, tree.thread_id`,
        )
        .all(input.ownerId, input.agentId, input.runId, input.ownerId, input.agentId) as {
        threadId: string;
      }[]
    ).map((row) => row.threadId);
    const nodes = ids.flatMap((threadId) => {
      const record = this.read({ ...input, threadId });
      return record ? [record] : [];
    });
    const runsOf = this.database.prepare(
      `SELECT ${runColumns} FROM runs r
       WHERE r.owner_id = ? AND r.agent_id = ? AND r.thread_id = ?
       ORDER BY r.created_at, r.id`,
    );
    const runs = ids.flatMap(
      (threadId) => runsOf.all(input.ownerId, input.agentId, threadId) as TaskTreeRunFact[],
    );
    const usageOf = this.database.prepare(
      `SELECT run_id AS runId, invocation_id AS invocationId, input_tokens AS inputTokens,
              output_tokens AS outputTokens, occurred_at AS occurredAt
       FROM model_usage_observations
       WHERE owner_id = ? AND agent_id = ? AND run_id = ? AND purpose = 'chat'
       ORDER BY occurred_at, invocation_id`,
    );
    const usage = [...(mainRun ? [mainRun] : []), ...runs].flatMap(
      (run) => usageOf.all(input.ownerId, input.agentId, run.runId) as TaskTreeUsageFact[],
    );
    const followUp = mainRun
      ? this.followUpRuns(input, mainRun, ids)
      : { runs: [], threadIds: [] as string[] };
    const followUpNodes = followUp.threadIds.flatMap((threadId) => {
      const record = this.read({ ...input, threadId });
      return record ? [record] : [];
    });
    return { mainRun, nodes, runs, usage, followUpRuns: followUp.runs, followUpNodes };
  }

  private recordRoundTitle(input: Input<"recordRoundTitle">): void {
    if (
      !text(input.runId, 256) ||
      !text(input.threadId, 256) ||
      !text(input.titleRef, 256) ||
      !validTime(input.now)
    )
      this.invalid("Round title is invalid");
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO round_titles (run_id, owner_id, agent_id, thread_id, title_ref, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (run_id) DO NOTHING`,
      )
      .run(input.runId, input.ownerId, input.agentId, input.threadId, input.titleRef, input.now);
  }

  private untitledRounds(input: Input<"untitledRounds">): readonly UntitledRoundRecord[] {
    if (
      !text(input.threadId, 256) ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > MAX_ROUND_QUERY
    )
      this.invalid("Untitled round query is invalid");
    const rows = this.database
      .prepare(
        `SELECT m.run_id AS runId, m.content_ref AS contentRef, m.classification
         FROM thread_messages m
         WHERE m.owner_id = ? AND m.agent_id = ? AND m.thread_id = ? AND m.role = 'owner'
           AND m.run_id IS NOT NULL AND m.message_status = 'committed' AND m.internal = 0
           AND NOT EXISTS (SELECT 1 FROM round_titles t WHERE t.run_id = m.run_id)
           AND m.sequence = (
             SELECT min(first.sequence) FROM thread_messages first
             WHERE first.owner_id = m.owner_id AND first.agent_id = m.agent_id
               AND first.thread_id = m.thread_id AND first.run_id = m.run_id
               AND first.role = 'owner' AND first.internal = 0)
         ORDER BY m.sequence DESC
         LIMIT ?`,
      )
      .all(input.ownerId, input.agentId, input.threadId, input.limit) as {
      runId: string;
      contentRef: string;
      classification: string;
    }[];
    return rows.map((row) =>
      Object.freeze({ ...row, classification: storedClassification(row.classification) }),
    );
  }

  private roundSummaries(input: Input<"roundSummaries">): readonly RoundSummaryRecord[] {
    if (
      !Array.isArray(input.runIds) ||
      input.runIds.length > MAX_ROUND_QUERY ||
      !input.runIds.every((runId) => text(runId, 256))
    )
      this.invalid("Round summary query is invalid");
    const titleOf = this.database.prepare(
      "SELECT title_ref AS titleRef FROM round_titles WHERE owner_id = ? AND agent_id = ? AND run_id = ?",
    );
    return [...new Set(input.runIds)].map((runId) => {
      const facts = this.taskTreeFacts({ ...input, runId });
      const subthreadCount = [...facts.nodes, ...facts.followUpNodes].filter(
        (node) => node.depth === 1,
      ).length;
      const title = titleOf.get(input.ownerId, input.agentId, runId) as
        | { titleRef: string }
        | undefined;
      return Object.freeze({ runId, titleRef: title?.titleRef ?? null, subthreadCount });
    });
  }

  private followUpRuns(
    input: Input<"taskTreeFacts">,
    mainRun: TaskTreeRunFact,
    firstTree: readonly string[],
  ): { runs: TaskTreeRoundRunFact[]; threadIds: string[] } {
    const treeOf = this.database.prepare(
      `WITH RECURSIVE tree(thread_id) AS (
         SELECT value FROM json_each(?)
         UNION
         SELECT s.thread_id FROM subthreads s
         JOIN tree ON s.parent_thread_id = tree.thread_id
         WHERE s.owner_id = ? AND s.agent_id = ?
       )
       SELECT tree.thread_id AS threadId FROM tree
       JOIN subthreads s ON s.thread_id = tree.thread_id
       ORDER BY s.created_at, tree.thread_id`,
    );
    const openedBy = this.database.prepare(
      `SELECT thread_id AS threadId FROM subthreads
       WHERE owner_id = ? AND agent_id = ? AND opened_by_run_id = ? AND depth = 1
       ORDER BY created_at, thread_id`,
    );
    const answeredBy = this.database.prepare(
      `SELECT e.run_id AS runId, r.status, r.created_at AS createdAt,
              json_group_array(DISTINCT e.subthread_id) AS causedBy
       FROM inbox_events e
       JOIN runs r ON r.owner_id = e.owner_id AND r.agent_id = e.agent_id AND r.id = e.run_id
       WHERE e.owner_id = ? AND e.agent_id = ? AND r.thread_id = ?
         AND e.subthread_id IN (SELECT value FROM json_each(?))
       GROUP BY e.run_id
       ORDER BY r.created_at, e.run_id`,
    );
    const seenRuns = new Set([mainRun.runId]);
    const known = new Set(firstTree);
    const runs: TaskTreeRoundRunFact[] = [];
    const threadIds: string[] = [];
    for (let wave = 0; wave < MAX_FOLLOW_UP_WAVES; wave += 1) {
      const answered = (
        answeredBy.all(
          input.ownerId,
          input.agentId,
          mainRun.threadId,
          JSON.stringify([...known]),
        ) as {
          runId: string;
          status: string;
          createdAt: string;
          causedBy: string;
        }[]
      ).filter((row) => !seenRuns.has(row.runId));
      if (answered.length === 0) break;
      const opened: string[] = [];
      for (const row of answered) {
        seenRuns.add(row.runId);
        runs.push({
          runId: row.runId,
          status: row.status,
          createdAt: row.createdAt,
          causedBy: (JSON.parse(row.causedBy) as unknown[]).filter(
            (id): id is string => typeof id === "string",
          ),
        });
        for (const { threadId } of openedBy.all(input.ownerId, input.agentId, row.runId) as {
          threadId: string;
        }[])
          opened.push(threadId);
      }
      for (const { threadId } of treeOf.all(
        JSON.stringify(opened),
        input.ownerId,
        input.agentId,
      ) as {
        threadId: string;
      }[]) {
        if (known.has(threadId)) continue;
        known.add(threadId);
        threadIds.push(threadId);
      }
    }
    runs.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.runId.localeCompare(b.runId));
    return { runs, threadIds };
  }

  private listOrphans(input: Input<"listOrphans">): readonly string[] {
    return (
      this.database
        .prepare(
          `SELECT child.thread_id AS threadId
           FROM subthreads child
           JOIN subthreads parent ON parent.owner_id = child.owner_id
             AND parent.agent_id = child.agent_id AND parent.thread_id = child.parent_thread_id
           WHERE child.owner_id = ? AND child.agent_id = ? AND parent.status <> 'open'
             AND (child.status = 'open' OR EXISTS (
               SELECT 1 FROM runs r
               WHERE r.owner_id = child.owner_id AND r.agent_id = child.agent_id
                 AND r.thread_id = child.thread_id
                 AND r.status NOT IN ('completed', 'failed', 'cancelled')))
           UNION
           SELECT s.thread_id AS threadId FROM subthreads s
           WHERE s.owner_id = ? AND s.agent_id = ? AND s.status = 'stopped'
             AND EXISTS (
               SELECT 1 FROM runs r
               WHERE r.owner_id = s.owner_id AND r.agent_id = s.agent_id
                 AND r.thread_id = s.thread_id
                 AND r.status NOT IN ('completed', 'failed', 'cancelled'))
           ORDER BY threadId`,
        )
        .all(input.ownerId, input.agentId, input.ownerId, input.agentId) as { threadId: string }[]
    ).map((row) => row.threadId);
  }

  private markStuck(input: Input<"markStuck">): SubthreadRecord | undefined {
    if (!text(input.threadId, 256) || typeof input.stuck !== "boolean" || !validTime(input.now))
      this.invalid("Subthread stuck mark is invalid");
    return this.database.transaction(() => {
      this.database
        .prepare(
          `UPDATE subthreads SET stuck_at = ?, updated_at = ?
           WHERE owner_id = ? AND agent_id = ? AND thread_id = ? AND status = 'open'`,
        )
        .run(
          input.stuck ? input.now : null,
          input.now,
          input.ownerId,
          input.agentId,
          input.threadId,
        );
      if (input.stuck) this.releaseWaits(input, input.threadId, "stuck", input.now);
      return this.read(input);
    })();
  }

  private latest(writerThreadId: string, name: string): ResultEntryRecord | undefined {
    const row = this.database
      .prepare(
        `SELECT ${entryColumns} FROM result_board_entries e
         WHERE e.writer_thread_id = ? AND e.name = ?
         ORDER BY e.version DESC LIMIT 1`,
      )
      .get(writerThreadId, name) as EntryRow | undefined;
    return row ? entry(row) : undefined;
  }

  private recordResult(input: Input<"recordResult">): ResultRecordOutcome {
    if (
      !text(input.writerThreadId, 256) ||
      !text(input.name, 128) ||
      !text(input.summaryRef, 256) ||
      !text(input.bodyRef, 256) ||
      !isDataClassification(input.classification) ||
      typeof input.externalContent !== "boolean" ||
      !Number.isSafeInteger(input.maxNames) ||
      input.maxNames < 1 ||
      !Number.isSafeInteger(input.maxVersions) ||
      input.maxVersions < 1 ||
      !validTime(input.now)
    )
      this.invalid("Result entry is invalid");
    this.assertDiskHeadroom();
    return this.database.transaction((): ResultRecordOutcome => {
      const writer = this.read({ ...input, threadId: input.writerThreadId });
      if (!writer || writer.status !== "open") return { outcome: "closed" };
      const previous = this.latest(input.writerThreadId, input.name);
      if (previous && previous.version >= input.maxVersions)
        return { outcome: "too_many_versions" };
      if (!previous) {
        const names = this.database
          .prepare(
            `SELECT count(DISTINCT e.writer_thread_id || char(0) || e.name) AS count
             FROM result_board_entries e JOIN subthreads s ON s.thread_id = e.writer_thread_id
             WHERE s.owner_id = ? AND s.agent_id = ? AND s.parent_thread_id = ? AND s.matter = ?`,
          )
          .get(input.ownerId, input.agentId, writer.parentThreadId, writer.matter) as {
          count: number;
        };
        if (names.count >= input.maxNames) return { outcome: "too_many_names" };
      }
      const version = (previous?.version ?? 0) + 1;
      this.database
        .prepare(
          `INSERT INTO result_board_entries (
            owner_id, agent_id, writer_thread_id, name, version, summary_ref, body_ref,
            classification, external_content, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.ownerId,
          input.agentId,
          input.writerThreadId,
          input.name,
          version,
          input.summaryRef,
          input.bodyRef,
          input.classification,
          input.externalContent ? 1 : 0,
          input.now,
        );
      const waits = this.database
        .prepare(
          `SELECT id, waiter_thread_id AS waiterThreadId FROM result_board_waits
           WHERE owner_id = ? AND agent_id = ? AND writer_thread_id = ? AND name = ?
           ORDER BY created_at, id`,
        )
        .all(input.ownerId, input.agentId, input.writerThreadId, input.name) as {
        id: string;
        waiterThreadId: string;
      }[];
      for (const wait of waits) {
        this.notice(input, {
          id: noticeId(["ready", wait.id]),
          receiverThreadId: wait.waiterThreadId,
          kind: "ready",
          writerThreadId: input.writerThreadId,
          name: input.name,
          version,
          reason: null,
          externalContent: input.externalContent,
          now: input.now,
        });
        this.database.prepare("DELETE FROM result_board_waits WHERE id = ?").run(wait.id);
      }
      const readers = this.database
        .prepare(
          `SELECT reader_thread_id AS readerThreadId FROM result_board_reads
           WHERE owner_id = ? AND agent_id = ? AND writer_thread_id = ? AND name = ?
             AND version < ? AND reader_thread_id <> ?
           ORDER BY reader_thread_id`,
        )
        .all(
          input.ownerId,
          input.agentId,
          input.writerThreadId,
          input.name,
          version,
          input.writerThreadId,
        ) as { readerThreadId: string }[];
      for (const reader of readers)
        this.notice(input, {
          id: noticeId([
            "changed",
            input.writerThreadId,
            input.name,
            version,
            reader.readerThreadId,
          ]),
          receiverThreadId: reader.readerThreadId,
          kind: "changed",
          writerThreadId: input.writerThreadId,
          name: input.name,
          version,
          reason: null,
          externalContent: input.externalContent,
          now: input.now,
        });
      const recorded = this.latest(input.writerThreadId, input.name);
      if (!recorded) return this.fail("PORT_CONFLICT", "RESULT_ENTRY_MISSING");
      return { outcome: "recorded", entry: recorded };
    })();
  }

  private listResults(input: Input<"listResults">): readonly ResultEntryRecord[] {
    if (
      !text(input.parentThreadId, 256) ||
      !text(input.matter, 128) ||
      (input.writerThreadId !== null && !text(input.writerThreadId, 256))
    )
      this.invalid("Result board query is invalid");
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${entryColumns} FROM result_board_entries e
             JOIN subthreads s ON s.thread_id = e.writer_thread_id
             WHERE s.owner_id = ? AND s.agent_id = ? AND s.parent_thread_id = ? AND s.matter = ?
               AND (? IS NULL OR e.writer_thread_id = ?)
               AND e.version = (
                 SELECT max(l.version) FROM result_board_entries l
                 WHERE l.writer_thread_id = e.writer_thread_id AND l.name = e.name
               )
             ORDER BY s.created_at, s.thread_id, e.name`,
          )
          .all(
            input.ownerId,
            input.agentId,
            input.parentThreadId,
            input.matter,
            input.writerThreadId,
            input.writerThreadId,
          ) as EntryRow[]
      ).map(entry),
    );
  }

  private readResult(input: Input<"readResult">): ResultEntryRecord | undefined {
    if (
      !text(input.readerThreadId, 256) ||
      !text(input.writerThreadId, 256) ||
      !text(input.name, 128) ||
      !validTime(input.now)
    )
      this.invalid("Result read is invalid");
    return this.database.transaction(() => {
      const found = this.latest(input.writerThreadId, input.name);
      if (!found) return undefined;
      this.database
        .prepare(
          `INSERT INTO result_board_reads (
            owner_id, agent_id, reader_thread_id, writer_thread_id, name, version, read_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (reader_thread_id, writer_thread_id, name)
          DO UPDATE SET version = excluded.version, read_at = excluded.read_at`,
        )
        .run(
          input.ownerId,
          input.agentId,
          input.readerThreadId,
          input.writerThreadId,
          input.name,
          found.version,
          input.now,
        );
      return found;
    })();
  }

  private waitResult(input: Input<"waitResult">): ResultWaitOutcome {
    if (
      !text(input.waitId, 128) ||
      !text(input.waiterThreadId, 256) ||
      !text(input.writerThreadId, 256) ||
      !text(input.name, 128) ||
      !validTime(input.now)
    )
      this.invalid("Result wait is invalid");
    return this.database.transaction((): ResultWaitOutcome => {
      const waiter = this.read({ ...input, threadId: input.waiterThreadId });
      const writer = this.read({ ...input, threadId: input.writerThreadId });
      if (
        !waiter ||
        !writer ||
        waiter.threadId === writer.threadId ||
        waiter.parentThreadId !== writer.parentThreadId ||
        waiter.matter !== writer.matter
      )
        return { outcome: "other_matter" };
      const found = this.latest(input.writerThreadId, input.name);
      if (found) return { outcome: "available", version: found.version };
      if (writer.status !== "open")
        return { outcome: "gone", reason: writer.status as ResultGoneReason };
      if (writer.stuckAt !== null) return { outcome: "gone", reason: "stuck" };
      const existing = this.database
        .prepare(
          `SELECT id FROM result_board_waits
           WHERE waiter_thread_id = ? AND writer_thread_id = ? AND name = ?`,
        )
        .get(input.waiterThreadId, input.writerThreadId, input.name);
      if (existing) return { outcome: "waiting" };
      const reaches = this.database
        .prepare(
          `WITH RECURSIVE reach(thread_id) AS (
             SELECT ?
             UNION
             SELECT w.writer_thread_id FROM result_board_waits w
             JOIN reach r ON w.waiter_thread_id = r.thread_id
           )
           SELECT 1 FROM reach WHERE thread_id = ? LIMIT 1`,
        )
        .get(input.writerThreadId, input.waiterThreadId);
      if (reaches) return { outcome: "cycle" };
      this.database
        .prepare(
          `INSERT INTO result_board_waits (
            id, owner_id, agent_id, waiter_thread_id, writer_thread_id, name, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.waitId,
          input.ownerId,
          input.agentId,
          input.waiterThreadId,
          input.writerThreadId,
          input.name,
          input.now,
        );
      return { outcome: "waiting" };
    })();
  }

  private listResultNotices(input: Input<"listResultNotices">): readonly ResultNoticeRecord[] {
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 500)
      this.invalid("Result notice query is invalid");
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${noticeColumns} FROM result_board_notices
             WHERE owner_id = ? AND agent_id = ?
             ORDER BY created_at, id LIMIT ?`,
          )
          .all(input.ownerId, input.agentId, input.limit) as NoticeRow[]
      ).map((row) => Object.freeze({ ...row, externalContent: row.externalContent === 1 })),
    );
  }

  private deleteResultNotice(input: Input<"deleteResultNotice">): void {
    if (!text(input.id, 128)) this.invalid("Result notice is invalid");
    this.database
      .prepare("DELETE FROM result_board_notices WHERE owner_id = ? AND agent_id = ? AND id = ?")
      .run(input.ownerId, input.agentId, input.id);
  }

  private validTask(write: ThreadTaskWrite): void {
    if (
      !TASK_STATUSES.includes(write.status) ||
      !numbers(write.blockedBy) ||
      (write.assigneeThreadId !== null && !text(write.assigneeThreadId, 256)) ||
      !text(write.contentRef, 256) ||
      !isDataClassification(write.classification)
    )
      this.invalid("Thread task is invalid");
  }

  private tasks(scope: Input<"listTasks">): ThreadTaskRecord[] {
    return (
      this.database
        .prepare(
          `SELECT ${taskColumns} FROM thread_tasks
           WHERE owner_id = ? AND agent_id = ? AND thread_id = ? ORDER BY task_number`,
        )
        .all(scope.ownerId, scope.agentId, scope.threadId) as TaskRow[]
    ).map(task);
  }

  private dependencyProblem(
    tasks: readonly ThreadTaskRecord[],
    edges: ReadonlyMap<number, readonly number[]>,
  ): "unknown_dependency" | "cycle" | undefined {
    const known = new Set(tasks.map((item) => item.number));
    for (const [number, blockers] of edges)
      if (!known.has(number) || blockers.some((blocker) => !known.has(blocker)))
        return "unknown_dependency";
    const visiting = new Set<number>();
    const done = new Set<number>();
    const visit = (number: number): boolean => {
      if (done.has(number)) return false;
      if (visiting.has(number)) return true;
      visiting.add(number);
      for (const blocker of edges.get(number) ?? []) if (visit(blocker)) return true;
      visiting.delete(number);
      done.add(number);
      return false;
    };
    for (const number of edges.keys()) if (visit(number)) return "cycle";
    return undefined;
  }

  private writeChange(
    input: { readonly ownerId: string; readonly agentId: string; readonly threadId: string },
    number: number,
    revision: number,
    write: ThreadTaskWrite,
    runId: string | null,
    now: string,
  ): void {
    this.database
      .prepare(
        `INSERT INTO thread_task_changes (
          owner_id, agent_id, thread_id, task_number, revision, run_id, content_ref,
          classification, changed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.ownerId,
        input.agentId,
        input.threadId,
        number,
        revision,
        runId,
        write.contentRef,
        write.classification,
        now,
      );
  }

  private createTask(input: Input<"createTask">): ThreadTaskChangeOutcome {
    this.validTask(input.task);
    if (!text(input.threadId, 256) || !validTime(input.now)) this.invalid("Thread task is invalid");
    this.assertDiskHeadroom();
    return this.database.transaction((): ThreadTaskChangeOutcome => {
      const tasks = this.tasks(input);
      if (tasks.length >= MAX_TASKS) return this.fail("PORT_CONFLICT", "THREAD_TASKS_FULL");
      const number = (tasks.at(-1)?.number ?? 0) + 1;
      const edges = new Map(tasks.map((item) => [item.number, item.blockedBy] as const));
      edges.set(number, input.task.blockedBy);
      const problem = this.dependencyProblem([...tasks, { number } as ThreadTaskRecord], edges);
      if (problem) return Object.freeze({ outcome: problem });
      this.database
        .prepare(
          `INSERT INTO thread_tasks (
            owner_id, agent_id, thread_id, task_number, status, blocked_by, assignee_thread_id,
            content_ref, classification, revision, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          input.ownerId,
          input.agentId,
          input.threadId,
          number,
          input.task.status,
          JSON.stringify(input.task.blockedBy),
          input.task.assigneeThreadId,
          input.task.contentRef,
          input.task.classification,
          input.now,
          input.now,
        );
      this.writeChange(input, number, 1, input.task, input.runId, input.now);
      const created = this.tasks(input).find((item) => item.number === number);
      if (!created) return this.fail("PORT_CONFLICT", "THREAD_TASK_MISSING");
      return Object.freeze({ outcome: "changed", task: created });
    })();
  }

  private updateTask(input: Input<"updateTask">): ThreadTaskChangeOutcome {
    this.validTask(input.task);
    if (
      !text(input.threadId, 256) ||
      !Number.isSafeInteger(input.number) ||
      !Number.isSafeInteger(input.expectedRevision) ||
      !numbers(input.blocks) ||
      !validTime(input.now)
    )
      this.invalid("Thread task change is invalid");
    this.assertDiskHeadroom();
    return this.database.transaction((): ThreadTaskChangeOutcome => {
      const tasks = this.tasks(input);
      const current = tasks.find((item) => item.number === input.number);
      if (!current) return Object.freeze({ outcome: "missing" });
      if (current.revision !== input.expectedRevision)
        return Object.freeze({ outcome: "stale", task: current });
      const edges = new Map<number, number[]>(
        tasks.map((item) => [item.number, [...item.blockedBy]]),
      );
      edges.set(input.number, [...input.task.blockedBy]);
      for (const blocked of input.blocks) {
        const list = edges.get(blocked);
        if (!list) return Object.freeze({ outcome: "unknown_dependency" });
        if (!list.includes(input.number)) list.push(input.number);
      }
      const problem = this.dependencyProblem(tasks, edges);
      if (problem) return Object.freeze({ outcome: problem });
      const revision = current.revision + 1;
      this.database
        .prepare(
          `UPDATE thread_tasks SET status = ?, blocked_by = ?, assignee_thread_id = ?,
             content_ref = ?, classification = ?, revision = ?, updated_at = ?
           WHERE owner_id = ? AND agent_id = ? AND thread_id = ? AND task_number = ?`,
        )
        .run(
          input.task.status,
          JSON.stringify(input.task.blockedBy),
          input.task.assigneeThreadId,
          input.task.contentRef,
          input.task.classification,
          revision,
          input.now,
          input.ownerId,
          input.agentId,
          input.threadId,
          input.number,
        );
      this.writeChange(input, input.number, revision, input.task, input.runId, input.now);
      for (const blocked of input.blocks) {
        const other = tasks.find((item) => item.number === blocked);
        if (!other || other.blockedBy.includes(input.number)) continue;
        this.database
          .prepare(
            `UPDATE thread_tasks SET blocked_by = ?, updated_at = ?
             WHERE owner_id = ? AND agent_id = ? AND thread_id = ? AND task_number = ?`,
          )
          .run(
            JSON.stringify([...other.blockedBy, input.number]),
            input.now,
            input.ownerId,
            input.agentId,
            input.threadId,
            blocked,
          );
      }
      const updated = this.tasks(input).find((item) => item.number === input.number);
      if (!updated) return this.fail("PORT_CONFLICT", "THREAD_TASK_MISSING");
      return Object.freeze({ outcome: "changed", task: updated });
    })();
  }

  private listTasks(input: Input<"listTasks">): readonly ThreadTaskRecord[] {
    return Object.freeze(this.tasks(input));
  }

  private listTaskChanges(input: Input<"listTaskChanges">): readonly ThreadTaskChangeRecord[] {
    const limit =
      Number.isSafeInteger(input.limit) && input.limit >= 1
        ? Math.min(input.limit, MAX_CHANGES)
        : this.invalid("Thread task change limit is invalid");
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT thread_id AS threadId, task_number AS number, revision, run_id AS runId,
               content_ref AS contentRef, classification, changed_at AS changedAt
             FROM (
               SELECT * FROM thread_task_changes
               WHERE owner_id = ? AND agent_id = ? AND thread_id = ?
               ORDER BY changed_at DESC, task_number DESC, revision DESC LIMIT ?
             ) ORDER BY changed_at, task_number, revision`,
          )
          .all(
            input.ownerId,
            input.agentId,
            input.threadId,
            limit,
          ) as Recorded<ThreadTaskChangeRecord>[]
      ).map((row) =>
        Object.freeze({ ...row, classification: storedClassification(row.classification) }),
      ),
    );
  }
}
