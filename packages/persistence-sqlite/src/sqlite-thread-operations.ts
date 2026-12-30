import { createHash } from "node:crypto";
import type {
  AdmitOwnerMessageInput,
  CallSpeechRecord,
  CallTalkLine,
  CarryOwnerWordsInput,
  ClaimMainThreadInput,
  CommitAssistantMessageInput,
  DecideOwnerWordsInput,
  FoldedOwnerMessage,
  FoldOwnerRunsInput,
  FoldOwnerRunsResult,
  ForkThreadInput,
  KeepCallLinesInput,
  MakeWayInput,
  MakeWayResult,
  MoveOwnerWordsInput,
  PayloadRef,
  PostAgentMessageInput,
  ProductContextRunState,
  RequestThreadDeletionInput,
  ResolveThreadTaskInput,
  RoundFactsQuery,
  RunExecutionSource,
  ScheduledJob,
  SetRunAsideInput,
  StopCallReadingInput,
  ThreadCommittedMessagesByIdsQuery,
  ThreadContextSnapshot,
  ThreadContextSnapshotQuery,
  ThreadCreateInput,
  ThreadDeletionImpact,
  ThreadDetailSnapshot,
  ThreadDetailSnapshotQuery,
  ThreadGatewayEventRecord,
  ThreadListQuery,
  ThreadMessageSpansQuery,
  ThreadMutationReceipt,
  ThreadRepositoryPort,
  ThreadRunAnswersQuery,
  ThreadRunBackgroundCommand,
  ThreadRunSelection,
  ThreadRunSummaryRecord,
  ThreadSearchProjectionInput,
  ThreadSearchProjectionSource,
  ThreadSearchProjectionSourcePort,
  ThreadSearchQuery,
  ThreadTaskBinding,
  ThreadTitleSearchProjectionInput,
  ThreadUpdateInput,
} from "@himawari-agent/application";
import type {
  AgentId,
  MessageId,
  OwnerId,
  ProductAuthorityFence,
  ProductThread,
  ProductThreadMessage,
  RecordedClassification,
  RunId,
  ThreadForkLineage,
  ThreadId,
  TurnId,
} from "@himawari-agent/domain";
import {
  chatAppOfProof,
  OWNER_INBOX_PRIORITY,
  OWNER_MESSAGE_INBOX_KIND,
  sameClassification,
  storedClassification,
} from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import { chatAppOfRun, openChatAppTurn } from "./chat-app-origin.ts";
import { noteAnswerStarted, placeAnswer } from "./sqlite-answer-places.ts";
import {
  carryOwnerWords,
  readCarriedOwnerWords,
  readRunOwnerMessages,
} from "./sqlite-carried-words.ts";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";
import { spokenThrough } from "./sqlite-message-voice.ts";
import { noteRunRetried, retryableQuestion, TRIED_ROUNDS_SQL } from "./sqlite-round-retry.ts";
import {
  listSetAside,
  makeWay,
  type SetAsideLookup,
  setRunAside,
  setRunsWaitingForOwnerAside,
} from "./sqlite-run-set-aside.ts";
import { noteRunInTheWay, readRoundFacts } from "./sqlite-run-start.ts";
import {
  ASKED_OF_JOB_SQL,
  decideOwnerWords,
  markOwnerWords,
  moveOwnerWords,
  readTakenBackOwnerWords,
  unheardOwnerWords,
} from "./sqlite-word-receipts.ts";

interface ThreadRow {
  readonly id: string;
  readonly ownerId: string;
  readonly agentId: string;
  readonly revision: number;
  readonly status: "open" | "trashed" | "deletion_pending" | "deleted_verified";
  readonly titleRef: string | null;
  readonly titleSource: "automatic" | "owner" | null;
  readonly titleRevision: number;
  readonly pinOrder: number | null;
  readonly answerLocale: ProductThread["answerLocale"];
  readonly messageWatermark: number;
  readonly removalRevision: number;
  readonly archivedAt: string | null;
  readonly origin: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface LineageRow {
  readonly sourceThreadId: string | null;
  readonly sourceTurnId: string | null;
  readonly sourceThreadMarker: string;
  readonly sourceTurnMarker: string;
  readonly sourceWatermark: number;
  readonly summaryRefsJson: string;
  readonly policyRefsJson: string;
  readonly sourceContentAvailable: number;
  readonly forkedAt: string;
}

interface ReceiptRow {
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly commandType: string;
  readonly semanticFingerprint: string;
  readonly threadId: string;
  readonly threadRevision: number;
  readonly resultRef: string;
  readonly committedAt: string;
}

interface MessageRow {
  readonly id: string;
  readonly ownerId: string;
  readonly agentId: string;
  readonly threadId: string;
  readonly turnId: string | null;
  readonly runId: string | null;
  readonly sequence: number;
  readonly role: ProductThreadMessage["role"];
  readonly contentRef: string;
  readonly dataClassification: ProductThreadMessage["dataClassification"];
  readonly status: ProductThreadMessage["status"];
  readonly committedAt: string;
  readonly internal: number;
  readonly fromChatApp: string | null;
  readonly sentToChatApp: string | null;
  readonly answersBelow: number | null;
}

interface TaskBindingRow {
  readonly id: string;
  readonly revision: number;
  readonly threadId: string | null;
  readonly status: "active" | "paused" | "revoked";
  readonly recordJson: string | null;
}

interface RunSummaryRow {
  readonly runId: string;
  readonly revision: number;
  readonly status: ThreadRunSummaryRecord["status"];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly setAside: number;
  readonly backgroundCount: number;
  readonly backgroundStartedAt: string | null;
  readonly backgroundDeadlineAt: string | null;
}

interface ThreadGatewayEventRow {
  readonly cursorSequence: number;
  readonly cursor: string;
  readonly eventId: string;
  readonly ownerId: string;
  readonly agentId: string;
  readonly deploymentId: string;
  readonly authorityEpoch: number;
  readonly fencingToken: number;
  readonly threadId: string;
  readonly revision: number;
  readonly causationCommandId: string;
  readonly eventType: string;
  readonly payloadRef: string | null;
  readonly occurredAt: string;
}

const THREAD_SELECT = `SELECT id, owner_id AS ownerId, agent_id AS agentId, revision, status,
  title_ref AS titleRef, title_source AS titleSource, title_revision AS titleRevision,
  pin_order AS pinOrder, answer_locale AS answerLocale,
  message_watermark AS messageWatermark,
  COALESCE((SELECT marks.revision FROM chat_deletion_marks AS marks
    WHERE marks.thread_id = threads.id), 0) AS removalRevision,
  archived_at AS archivedAt, origin,
  created_at AS createdAt, updated_at AS updatedAt FROM threads`;

const MAXIMUM_MESSAGE_SPANS = 500;
const PROJECT_MESSAGE_PREFIX = "message:project:";

const MESSAGE_SELECT = `SELECT id, owner_id AS ownerId, agent_id AS agentId,
  thread_id AS threadId, turn_id AS turnId, run_id AS runId, sequence, role,
  content_ref AS contentRef, classification AS dataClassification,
  message_status AS status, committed_at AS committedAt, internal,
  CASE role WHEN 'owner' THEN (
    SELECT asked.app FROM chat_app_turns asked WHERE asked.run_id = thread_messages.run_id
  ) END AS fromChatApp,
  CASE role WHEN 'agent' THEN (
    SELECT turn.app FROM chat_app_deliveries delivery
    JOIN chat_app_turns turn ON turn.run_id = delivery.run_id
    WHERE delivery.subject = thread_messages.id AND delivery.kind = 'answer'
      AND delivery.state = 'sent'
  ) END AS sentToChatApp,
  (SELECT place.below FROM answer_places place WHERE place.message_id = thread_messages.id)
    AS answersBelow
  FROM thread_messages`;

export function appendThreadGatewayEventInTransaction(
  database: Database.Database,
  input: Parameters<SqliteThreadOperations["appendGatewayEventInTransaction"]>[0],
): void {
  const cursorSequence =
    Number(
      database
        .prepare("SELECT COALESCE(MAX(cursor_sequence), 0) FROM thread_gateway_events")
        .pluck()
        .get(),
    ) + 1;
  database
    .prepare(
      `INSERT INTO thread_gateway_events (
        cursor_sequence, cursor, event_id, owner_id, agent_id, deployment_id,
        authority_epoch, fencing_token, thread_id,
        thread_revision, causation_command_id, event_type, payload_ref, occurred_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      cursorSequence,
      `thread-cursor:${cursorSequence}`,
      input.eventId,
      input.ownerId,
      input.agentId,
      input.authority.deploymentId,
      input.authority.authorityEpoch,
      input.authority.fencingToken,
      input.threadId,
      input.threadRevision,
      input.commandId,
      input.commandType,
      input.resultRef,
      input.committedAt,
    );
}

const SHOWN_IN_CHAT_SQL = `(
  NOT EXISTS (
    SELECT 1 FROM triggers t JOIN thread_messages m ON m.id = t.source_id AND m.run_id = r.id
    WHERE t.id = r.trigger_id AND m.internal = 1
  )
  OR EXISTS (SELECT 1 FROM run_retries again WHERE again.run_id = r.id)
  OR (
    r.status IN ('completed', 'failed', 'cancelled')
    AND EXISTS (
      SELECT 1 FROM thread_messages said
      WHERE said.run_id = r.id AND said.owner_id = r.owner_id AND said.agent_id = r.agent_id
        AND said.role = 'agent' AND said.internal = 0
    )
  )
)`;

const isMakerSql = (threadId: string) => `EXISTS (
  SELECT 1 FROM project_lines made JOIN projects project ON project.id = made.project_id
  JOIN project_coordinators led ON led.project_id = made.project_id
  WHERE made.thread_id = ${threadId} AND made.checks_thread_id IS NULL AND project.kind = 'project'
)`;

const spokenToOwnerSql = (threadId: string, runId: string) => `(
  NOT EXISTS (SELECT 1 FROM project_coordinators led WHERE led.thread_id = ${threadId})
  OR NOT EXISTS (
    SELECT 1 FROM runs own
    JOIN triggers t ON t.id = own.trigger_id
    JOIN thread_messages woke ON woke.id = t.source_id AND woke.run_id = own.id
    WHERE own.id = ${runId} AND woke.role <> 'owner'
  )
  OR EXISTS (
    SELECT 1 FROM inbox_events heard JOIN project_words words ON words.id = heard.source_ref
    WHERE heard.run_id = ${runId}
  )
)`;

const TALK_ONLY_SQL = `AND (
  role = 'owner'
  OR (${isMakerSql("thread_messages.thread_id")} AND content_ref LIKE 'project-said:%')
  OR (
    NOT ${isMakerSql("thread_messages.thread_id")}
    AND (
      NOT EXISTS (
        SELECT 1 FROM project_coordinators led WHERE led.thread_id = thread_messages.thread_id
      )
      OR (role = 'agent' AND ${spokenToOwnerSql("thread_messages.thread_id", "thread_messages.run_id")})
    )
  )
)`;

const SAID_IN_MAIN_CHAT_SQL = `SELECT * FROM (
  SELECT said.*, COALESCE((
    SELECT MAX(here.sequence) FROM thread_messages here
    WHERE here.thread_id = @threadId AND here.committed_at <= said.committedAt
  ), 1) AS place
  FROM (${MESSAGE_SELECT}) said
  WHERE said.ownerId = @ownerId AND said.agentId = @agentId AND said.status = 'committed'
    AND said.id IN (
      SELECT words.message_id FROM project_words words
      JOIN project_coordinators led ON led.project_id = words.project_id
      WHERE led.thread_id = @threadId AND words.said_thread_id <> led.thread_id
        AND words.said_thread_id NOT IN (SELECT made.thread_id FROM project_lines made)
      UNION
      SELECT saying.message_id FROM project_sayings saying
      JOIN project_coordinators led ON led.project_id = saying.project_id
      WHERE led.thread_id = @threadId
    )
) WHERE place > @afterSequence AND (@through IS NULL OR place <= @through)
ORDER BY place, committedAt, id`;

const chosenRunsSql = (only: ThreadRunSelection) =>
  [
    ...(only.unfinished
      ? [
          `SELECT id FROM runs WHERE thread_id = @threadId
            AND status NOT IN ('completed', 'failed', 'cancelled')`,
        ]
      : []),
    ...(only.changedSince === undefined
      ? []
      : [
          `SELECT id FROM runs WHERE owner_id = @ownerId AND agent_id = @agentId
            AND updated_at >= @changedSince`,
        ]),
    ...(only.runIds === undefined ? [] : ["SELECT value FROM json_each(@runIds)"]),
    ...(only.started === undefined
      ? []
      : [
          `SELECT id FROM runs WHERE thread_id = @threadId
            ${only.started.after === null ? "" : "AND created_at > @startedAfter"}
            ${only.started.through === null ? "" : "AND created_at <= @startedThrough"}`,
        ]),
  ].join(" UNION ALL ") || "SELECT NULL";

const IN_BACKGROUND_SQL = `r.status NOT IN ('completed', 'failed', 'cancelled')
  AND h.task_ref IS NULL
  AND (
    EXISTS (SELECT 1 FROM run_set_asides moved WHERE moved.run_id = r.id)
    OR (r.status = 'awaiting_approval' AND NOT ${SHOWN_IN_CHAT_SQL})
  )`;

export class SqliteThreadOperations {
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
      case "thread.readDetailSnapshot":
        return this.readDetailSnapshot((payload as { query: ThreadDetailSnapshotQuery }).query);
      case "thread.create":
        return this.create((payload as { input: ThreadCreateInput }).input);
      case "thread.read": {
        const input = payload as { ownerId: OwnerId; agentId: AgentId; threadId: ThreadId };
        return this.read(input.ownerId, input.agentId, input.threadId);
      }
      case "thread.update":
        return this.update((payload as { input: ThreadUpdateInput }).input);
      case "thread.findReceipt": {
        const input = payload as {
          ownerId: OwnerId;
          agentId: AgentId;
          idempotencyKey: ThreadMutationReceipt["idempotencyKey"];
        };
        return this.findReceipt(input.ownerId, input.agentId, input.idempotencyKey);
      }
      case "thread.admitOwnerMessage":
        return this.admitOwnerMessage((payload as { input: AdmitOwnerMessageInput }).input);
      case "thread.readFoldedOwnerMessages": {
        const input = payload as { ownerId: OwnerId; agentId: AgentId; runId: RunId };
        return this.readFoldedOwnerMessages(input.ownerId, input.agentId, input.runId);
      }
      case "thread.readRunOwnerMessages":
        return readRunOwnerMessages(
          this.database,
          payload as { ownerId: OwnerId; agentId: AgentId; runId: RunId },
        );
      case "thread.readCarriedOwnerWords":
        return readCarriedOwnerWords(
          this.database,
          payload as { ownerId: OwnerId; agentId: AgentId; runId: RunId },
        );
      case "thread.carryOwnerWords":
        return this.database
          .transaction(() =>
            carryOwnerWords(this.database, (payload as { input: CarryOwnerWordsInput }).input),
          )
          .immediate();
      case "thread.readRetryableQuestion":
        return retryableQuestion(
          this.database,
          payload as {
            ownerId: OwnerId;
            agentId: AgentId;
            threadId: ThreadId;
            runId: RunId;
            moved?: true;
          },
        );
      case "thread.moveOwnerWords":
        return this.database
          .transaction(() =>
            moveOwnerWords(this.database, (payload as { input: MoveOwnerWordsInput }).input),
          )
          .immediate();
      case "thread.readTakenBackOwnerWords":
        return readTakenBackOwnerWords(
          this.database,
          (payload as { input: { ownerId: OwnerId; agentId: AgentId; runId: RunId } }).input,
        );
      case "thread.passOnOwnerRun":
        return this.passOnOwnerRun(
          (payload as { input: Parameters<ThreadRepositoryPort["passOnOwnerRun"]>[0] }).input,
        );
      case "thread.unfoldOwnerRun":
        return this.unfoldOwnerRun(
          (
            payload as {
              input: { ownerId: OwnerId; agentId: AgentId; runId: RunId; foldedRunId: RunId };
            }
          ).input,
        );
      case "thread.setRunAside":
        return this.setRunAside((payload as { input: SetRunAsideInput }).input);
      case "thread.listSetAside":
        return listSetAside(this.database, (payload as { input: SetAsideLookup }).input);
      case "thread.readRoundFacts":
        return readRoundFacts(this.database, (payload as { query: RoundFactsQuery }).query);
      case "thread.noteAnswerStarted":
        return this.database
          .transaction(() =>
            noteAnswerStarted(
              this.database,
              (payload as { input: Parameters<typeof noteAnswerStarted>[1] }).input,
            ),
          )
          .immediate();
      case "thread.decideOwnerWords":
        return this.database
          .transaction(() =>
            decideOwnerWords(this.database, (payload as { input: DecideOwnerWordsInput }).input),
          )
          .immediate();
      case "thread.markOwnerWords":
        return this.database
          .transaction(() =>
            markOwnerWords(
              this.database,
              (payload as { input: Parameters<typeof markOwnerWords>[1] }).input,
            ),
          )
          .immediate();
      case "thread.unheardOwnerWords":
        return unheardOwnerWords(
          this.database,
          (payload as { input: Parameters<typeof unheardOwnerWords>[1] }).input,
        );
      case "thread.makeWay":
        return this.makeWay((payload as { input: MakeWayInput }).input);
      case "thread.foldOwnerRuns":
        return this.foldOwnerRuns((payload as { input: FoldOwnerRunsInput }).input);
      case "thread.commitAssistantMessage":
        return this.commitAssistantMessage(
          (payload as { input: CommitAssistantMessageInput }).input,
        );
      case "thread.fork":
        return this.fork((payload as { input: ForkThreadInput }).input);
      case "thread.list":
        return this.list((payload as { query: ThreadListQuery }).query);
      case "thread.listMessages": {
        const input = payload as {
          ownerId: OwnerId;
          agentId: AgentId;
          threadId: ThreadId;
          afterSequence: number;
          limit: number;
        };
        return this.listMessages(
          input.ownerId,
          input.agentId,
          input.threadId,
          input.afterSequence,
          input.limit,
        );
      }
      case "thread.listMessageSpans":
        return this.listMessageSpans((payload as { query: ThreadMessageSpansQuery }).query);
      case "thread.readLatestRuntimeHistory": {
        const input = payload as { ownerId: OwnerId; agentId: AgentId; threadId: ThreadId };
        return this.readIdleHead(input.ownerId, input.agentId, input.threadId);
      }
      case "thread.readRuntimeHistoryBefore": {
        const input = payload as { ownerId: OwnerId; agentId: AgentId; runId: RunId };
        return this.readHistoryBefore(input.ownerId, input.agentId, input.runId);
      }
      case "thread.readContextSnapshot":
        return this.readContextSnapshot((payload as { query: ThreadContextSnapshotQuery }).query);
      case "thread.readRunExecutionSource": {
        const input = payload as { ownerId: OwnerId; agentId: AgentId; runId: RunId };
        return this.readRunExecutionSource(input);
      }
      case "thread.readCommittedMessagesByIds":
        return this.readCommittedMessagesByIds(
          (payload as { query: ThreadCommittedMessagesByIdsQuery }).query,
        );
      case "thread.listRunAnswers":
        return this.listRunAnswers((payload as { query: ThreadRunAnswersQuery }).query);
      case "thread.listRoundsInBackground": {
        const input = payload as { ownerId: OwnerId; agentId: AgentId; threadId: ThreadId };
        return this.listRuns(input.ownerId, input.agentId, input.threadId, {
          which: IN_BACKGROUND_SQL,
          only: { unfinished: true },
        });
      }
      case "thread.listRuns": {
        const input = payload as {
          ownerId: OwnerId;
          agentId: AgentId;
          threadId: ThreadId;
          only?: ThreadRunSelection;
        };
        return this.listRuns(input.ownerId, input.agentId, input.threadId, {
          ...(input.only ? { only: input.only } : {}),
        });
      }
      case "thread.listGatewayEvents": {
        const input = payload as {
          ownerId: OwnerId;
          agentId: AgentId;
          afterCursor: string | null;
          limit: number;
        };
        return this.listGatewayEvents(input.ownerId, input.agentId, input.afterCursor, input.limit);
      }
      case "thread.hasCommittedTurn": {
        const input = payload as {
          ownerId: OwnerId;
          agentId: AgentId;
          threadId: ThreadId;
          turnId: TurnId;
          atOrBeforeWatermark: number;
        };
        return this.hasCommittedTurn(
          input.ownerId,
          input.agentId,
          input.threadId,
          input.turnId,
          input.atOrBeforeWatermark,
        );
      }
      case "thread.pendingSearchProjection":
        return this.pendingSearchProjection(
          payload as Parameters<ThreadSearchProjectionSourcePort["pending"]>[0],
        );
      case "thread.projectSearch":
        return this.projectSearch((payload as { input: ThreadSearchProjectionInput }).input);
      case "thread.projectTitleSearch":
        return this.projectTitleSearch(
          (payload as { input: ThreadTitleSearchProjectionInput }).input,
        );
      case "thread.search":
        return this.search((payload as { query: ThreadSearchQuery }).query);
      case "thread.inspectDeletionImpact": {
        const input = payload as { ownerId: OwnerId; agentId: AgentId; threadId: ThreadId };
        return this.inspectDeletionImpact(input.ownerId, input.agentId, input.threadId);
      }
      case "thread.resolveDeletionTask":
        return this.resolveDeletionTask((payload as { input: ResolveThreadTaskInput }).input);
      case "thread.requestDeletion":
        return this.requestDeletion((payload as { input: RequestThreadDeletionInput }).input);
      case "thread.readMain": {
        const input = payload as { ownerId: OwnerId; agentId: AgentId };
        return this.readMain(input.ownerId, input.agentId);
      }
      case "thread.claimMain":
        return this.claimMain((payload as { input: ClaimMainThreadInput }).input);
      case "thread.readRunThought": {
        const input = payload as {
          ownerId: OwnerId;
          agentId: AgentId;
          threadId: ThreadId;
          runId: RunId;
        };
        const row = this.database
          .prepare(
            `SELECT content_ref AS contentRef FROM thread_messages
             WHERE owner_id = ? AND agent_id = ? AND thread_id = ? AND run_id = ?
               AND role = 'agent' AND internal = 1 AND message_status = 'committed'
             ORDER BY sequence DESC LIMIT 1`,
          )
          .get(input.ownerId, input.agentId, input.threadId, input.runId) as
          | { contentRef: string }
          | undefined;
        return row;
      }
      case "thread.postAgentMessage":
        return this.postAgentMessage((payload as { input: PostAgentMessageInput }).input);
      case "thread.keepCallLines":
        return this.keepCallLines((payload as { input: KeepCallLinesInput }).input);
      case "thread.stopCallReading":
        return this.stopCallReading((payload as { input: StopCallReadingInput }).input);
      case "thread.readCallSpeech":
        return this.readCallSpeech(
          payload as Parameters<ThreadRepositoryPort["readCallSpeech"]>[0],
        );
      case "thread.readCallTalkBefore":
        return this.readCallTalkBefore(
          payload as Parameters<ThreadRepositoryPort["readCallTalkBefore"]>[0],
        );
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown Thread operation ${operation}`);
    }
  }

  private lineage(threadId: string): ThreadForkLineage | null {
    const row = this.database
      .prepare(
        `SELECT source_thread_id AS sourceThreadId, source_turn_id AS sourceTurnId,
          source_thread_marker AS sourceThreadMarker, source_turn_marker AS sourceTurnMarker,
          source_watermark AS sourceWatermark, summary_refs_json AS summaryRefsJson,
          policy_refs_json AS policyRefsJson, source_content_available AS sourceContentAvailable,
          forked_at AS forkedAt FROM thread_fork_lineage WHERE thread_id = ?`,
      )
      .get(threadId) as LineageRow | undefined;
    if (!row) return null;
    return {
      sourceThreadId: (row.sourceThreadId ?? row.sourceThreadMarker) as ThreadId,
      sourceTurnId: (row.sourceTurnId ?? row.sourceTurnMarker) as TurnId,
      sourceWatermark: row.sourceWatermark,
      summaryRefs:
        row.sourceContentAvailable === 1 ? (JSON.parse(row.summaryRefsJson) as string[]) : [],
      policyRefs: JSON.parse(row.policyRefsJson) as string[],
      sourceContentAvailable: row.sourceContentAvailable === 1,
      forkedAt: row.forkedAt,
    };
  }

  private fromThreadRow(row: ThreadRow): ProductThread {
    const status: ProductThread["status"] =
      row.status === "open" ? (row.archivedAt === null ? "active" : "archived") : row.status;
    return {
      id: row.id as ThreadId,
      ownerId: row.ownerId as OwnerId,
      agentId: row.agentId as AgentId,
      revision: row.revision,
      status,
      titleRef: row.titleRef,
      titleSource: row.titleSource,
      titleRevision: row.titleRevision,
      pinOrder: row.pinOrder,
      answerLocale: row.answerLocale,
      messageWatermark: row.messageWatermark,
      ...(row.removalRevision > 0 ? { removalRevision: row.removalRevision } : {}),
      lineage: this.lineage(row.id),
      ...(row.origin === "think" ? { origin: "think" as const } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private read(ownerId: OwnerId, agentId: AgentId, threadId: ThreadId): ProductThread | undefined {
    const row = this.database
      .prepare(`${THREAD_SELECT} WHERE owner_id = ? AND agent_id = ? AND id = ?`)
      .get(ownerId, agentId, threadId) as ThreadRow | undefined;
    return row ? this.fromThreadRow(row) : undefined;
  }

  private receiptFromRow(row: ReceiptRow): ThreadMutationReceipt {
    return {
      ...row,
      idempotencyKey: row.idempotencyKey as ThreadMutationReceipt["idempotencyKey"],
      threadId: row.threadId as ThreadId,
    };
  }

  private findReceipt(
    ownerId: OwnerId,
    agentId: AgentId,
    idempotencyKey: ThreadMutationReceipt["idempotencyKey"],
  ): ThreadMutationReceipt | undefined {
    const row = this.database
      .prepare(
        `SELECT command_id AS commandId, idempotency_key AS idempotencyKey,
          command_type AS commandType, semantic_fingerprint AS semanticFingerprint,
          thread_id AS threadId, thread_revision AS threadRevision,
          result_ref AS resultRef, committed_at AS committedAt
          FROM thread_command_receipts
          WHERE owner_id = ? AND agent_id = ? AND idempotency_key = ?`,
      )
      .get(ownerId, agentId, idempotencyKey) as ReceiptRow | undefined;
    return row ? this.receiptFromRow(row) : undefined;
  }

  private replay(
    ownerId: OwnerId,
    agentId: AgentId,
    idempotencyKey: ThreadMutationReceipt["idempotencyKey"],
    commandType: string,
    semanticFingerprint: string,
  ): ThreadMutationReceipt | undefined {
    const receipt = this.findReceipt(ownerId, agentId, idempotencyKey);
    if (
      receipt &&
      (receipt.commandType !== commandType || receipt.semanticFingerprint !== semanticFingerprint)
    ) {
      this.fail("PORT_CONFLICT", "Thread idempotency key was reused with different semantics", {
        idempotencyKey,
      });
    }
    return receipt;
  }

  private assertAuthority(
    ownerId: OwnerId,
    agentId: AgentId,
    authority: ThreadCreateInput["authority"],
  ): void {
    const current = this.database
      .prepare(
        `SELECT 1 FROM deployments WHERE id = ? AND owner_id = ? AND agent_id = ?
          AND status = 'active' AND authority_epoch = ? AND fencing_token = ?`,
      )
      .get(
        authority.deploymentId,
        ownerId,
        agentId,
        authority.authorityEpoch,
        authority.fencingToken,
      );
    if (!current) this.fail("PORT_STALE_FENCE", "Thread command authority fence is stale");
  }

  private assertPayload(ownerId: OwnerId, agentId: AgentId, ref: string): void {
    if (
      !this.database
        .prepare(
          "SELECT 1 FROM payloads WHERE ref = ? AND owner_id = ? AND agent_id = ? AND lifecycle_state = 'active'",
        )
        .get(ref, ownerId, agentId)
    ) {
      this.fail("PORT_INVALID_OPERATION", `Payload ${ref} is outside the Thread scope`);
    }
  }

  private physicalStatus(status: ProductThread["status"]): ThreadRow["status"] {
    return status === "active" || status === "archived" ? "open" : status;
  }

  appendGatewayEventInTransaction(input: {
    ownerId: OwnerId;
    agentId: AgentId;
    threadId: ThreadId;
    threadRevision: number;
    eventId: string;
    commandId: string;
    commandType: string;
    resultRef: string | null;
    committedAt: string;
    authority: ThreadCreateInput["authority"];
  }): void {
    appendThreadGatewayEventInTransaction(this.database, input);
  }

  private writeReceipt(input: {
    ownerId: OwnerId;
    agentId: AgentId;
    idempotencyKey: ThreadMutationReceipt["idempotencyKey"];
    commandType: string;
    semanticFingerprint: string;
    threadId: ThreadId;
    threadRevision: number;
    resultRef: string;
    committedAt: string;
    authority: ThreadCreateInput["authority"];
  }): ThreadMutationReceipt {
    const commandId = `thread-command:${input.idempotencyKey}`;
    this.database
      .prepare(
        `INSERT INTO thread_command_receipts (
          command_id, owner_id, agent_id, idempotency_key, command_type,
          semantic_fingerprint, thread_id, thread_revision, result_ref, committed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        commandId,
        input.ownerId,
        input.agentId,
        input.idempotencyKey,
        input.commandType,
        input.semanticFingerprint,
        input.threadId,
        input.threadRevision,
        input.resultRef,
        input.committedAt,
      );
    this.database
      .prepare(
        `INSERT INTO reliable_events (
          id, owner_id, agent_id, idempotency_key, topic, payload_ref,
          publication_state, occurred_at
        ) VALUES (?, ?, ?, ?, 'thread.changed', ?, 'pending', ?)`,
      )
      .run(
        `thread-event:${input.idempotencyKey}`,
        input.ownerId,
        input.agentId,
        input.idempotencyKey,
        input.resultRef,
        input.committedAt,
      );
    this.appendGatewayEventInTransaction({
      ...input,
      eventId: `thread-event:${input.idempotencyKey}`,
      commandId,
    });
    return {
      commandId,
      idempotencyKey: input.idempotencyKey,
      commandType: input.commandType,
      semanticFingerprint: input.semanticFingerprint,
      threadId: input.threadId,
      threadRevision: input.threadRevision,
      resultRef: input.resultRef,
      committedAt: input.committedAt,
    };
  }

  private insertThread(thread: ProductThread): void {
    this.database
      .prepare(
        `INSERT INTO threads (
          id, owner_id, agent_id, revision, status, title_ref, title_source,
          title_revision, pin_order, answer_locale, message_watermark,
          archived_at, trashed_at, created_at, updated_at, origin
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        thread.id,
        thread.ownerId,
        thread.agentId,
        thread.revision,
        this.physicalStatus(thread.status),
        thread.titleRef,
        thread.titleSource,
        thread.titleRevision,
        thread.pinOrder,
        thread.answerLocale,
        thread.messageWatermark,
        thread.status === "archived" ? thread.updatedAt : null,
        thread.status === "trashed" ? thread.updatedAt : null,
        thread.createdAt,
        thread.updatedAt,
        thread.origin ?? "owner",
      );
  }

  private create(input: ThreadCreateInput) {
    this.assertDiskHeadroom();
    const transaction = this.database.transaction(() => {
      const replay = this.replay(
        input.thread.ownerId,
        input.thread.agentId,
        input.idempotencyKey,
        "thread.create",
        input.semanticFingerprint,
      );
      if (replay) {
        const thread = this.read(input.thread.ownerId, input.thread.agentId, replay.threadId);
        if (!thread) this.fail("PORT_NOT_FOUND", "Replayed Thread no longer exists");
        return { thread, receipt: replay };
      }
      this.assertAuthority(input.thread.ownerId, input.thread.agentId, input.authority);
      this.assertPayload(input.thread.ownerId, input.thread.agentId, input.resultRef);
      this.insertThread(input.thread);
      const receipt = this.writeReceipt({
        ownerId: input.thread.ownerId,
        agentId: input.thread.agentId,
        idempotencyKey: input.idempotencyKey,
        commandType: "thread.create",
        semanticFingerprint: input.semanticFingerprint,
        threadId: input.thread.id,
        threadRevision: input.thread.revision,
        resultRef: input.resultRef,
        committedAt: input.thread.createdAt,
        authority: input.authority,
      });
      return { thread: input.thread, receipt };
    });
    return transaction.immediate();
  }

  private update(input: ThreadUpdateInput) {
    this.assertDiskHeadroom();
    const transaction = this.database.transaction(() => {
      const replay = this.replay(
        input.ownerId,
        input.agentId,
        input.idempotencyKey,
        input.commandType,
        input.semanticFingerprint,
      );
      if (replay) {
        const thread = this.read(input.ownerId, input.agentId, replay.threadId);
        if (!thread) this.fail("PORT_NOT_FOUND", "Replayed Thread no longer exists");
        return { thread, receipt: replay };
      }
      this.assertAuthority(input.ownerId, input.agentId, input.authority);
      this.assertPayload(input.ownerId, input.agentId, input.resultRef);
      if (input.thread.titleRef)
        this.assertPayload(input.ownerId, input.agentId, input.thread.titleRef);
      if (input.thread.status !== "active") this.assertNotMain(input.thread.id);
      const result = this.database
        .prepare(
          `UPDATE threads SET revision = ?, status = ?, title_ref = ?, title_source = ?,
            title_revision = ?, pin_order = ?, answer_locale = ?, message_watermark = ?,
            archived_at = ?, trashed_at = ?, updated_at = ?
          WHERE id = ? AND owner_id = ? AND agent_id = ? AND revision = ?`,
        )
        .run(
          input.thread.revision,
          this.physicalStatus(input.thread.status),
          input.thread.titleRef,
          input.thread.titleSource,
          input.thread.titleRevision,
          input.thread.pinOrder,
          input.thread.answerLocale,
          input.thread.messageWatermark,
          input.thread.status === "archived" ? input.thread.updatedAt : null,
          input.thread.status === "trashed" ? input.thread.updatedAt : null,
          input.thread.updatedAt,
          input.thread.id,
          input.ownerId,
          input.agentId,
          input.expectedRevision,
        );
      if (result.changes !== 1) this.fail("PORT_CONFLICT", "Thread revision conflict");
      const receipt = this.writeReceipt({
        ownerId: input.ownerId,
        agentId: input.agentId,
        idempotencyKey: input.idempotencyKey,
        commandType: input.commandType,
        semanticFingerprint: input.semanticFingerprint,
        threadId: input.thread.id,
        threadRevision: input.thread.revision,
        resultRef: input.resultRef,
        committedAt: input.thread.updatedAt,
        authority: input.authority,
      });
      return { thread: input.thread, receipt };
    });
    return transaction.immediate();
  }

  private taskBindingFromRow(row: TaskBindingRow): ThreadTaskBinding {
    if (row.threadId === null) {
      this.fail("PORT_INVALID_OPERATION", `Task ${row.id} is not bound to a Thread`);
    }
    return Object.freeze({
      taskId: row.id,
      revision: row.revision,
      threadId: row.threadId as ThreadId,
      status: row.status === "revoked" ? "cancelled" : row.status,
    });
  }

  private taskRow(taskId: string): TaskBindingRow | undefined {
    return this.database
      .prepare(
        `SELECT id, revision, thread_id AS threadId, status,
          record_json AS recordJson FROM scheduled_jobs WHERE id = ?`,
      )
      .get(taskId) as TaskBindingRow | undefined;
  }

  private inspectDeletionImpact(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
  ): ThreadDeletionImpact {
    const thread = this.read(ownerId, agentId, threadId);
    if (!thread) this.fail("PORT_NOT_FOUND", `Thread ${threadId} not found`);
    const rows = this.database
      .prepare(
        `SELECT id, revision, thread_id AS threadId, status,
          record_json AS recordJson FROM scheduled_jobs
        WHERE owner_id = ? AND agent_id = ? AND thread_id = ? ORDER BY id`,
      )
      .all(ownerId, agentId, threadId) as TaskBindingRow[];
    const associatedTasks = Object.freeze(rows.map((row) => this.taskBindingFromRow(row)));
    return Object.freeze({
      threadId,
      threadRevision: thread.revision,
      associatedTasks,
      activeTaskIds: Object.freeze(
        associatedTasks.filter((task) => task.status === "active").map((task) => task.taskId),
      ),
    });
  }

  private resolveDeletionTask(input: ResolveThreadTaskInput) {
    this.assertDiskHeadroom();
    const transaction = this.database.transaction(() => {
      const replay = this.replay(
        input.ownerId,
        input.agentId,
        input.idempotencyKey,
        "thread.task.resolve",
        input.semanticFingerprint,
      );
      if (replay) {
        const replayedTask = this.taskRow(input.taskId);
        if (!replayedTask || replayedTask.threadId === null) {
          this.fail("PORT_NOT_FOUND", "Replayed Thread task resolution state is missing");
        }
        return {
          impact: this.inspectDeletionImpact(input.ownerId, input.agentId, input.threadId),
          task: this.taskBindingFromRow(replayedTask),
          receipt: replay,
        };
      }
      this.assertAuthority(input.ownerId, input.agentId, input.authority);
      this.assertPayload(input.ownerId, input.agentId, input.resultRef);
      if (!this.read(input.ownerId, input.agentId, input.threadId)) {
        this.fail("PORT_NOT_FOUND", `Thread ${input.threadId} not found`);
      }
      const current = this.taskRow(input.taskId);
      if (!current || current.threadId !== input.threadId) {
        this.fail("PORT_INVALID_OPERATION", `Task ${input.taskId} is outside the Thread scope`);
      }
      if (current.revision !== input.expectedTaskRevision) {
        this.fail("PORT_CONFLICT", `Task ${input.taskId} revision conflict`);
      }
      if (current.recordJson === null) {
        this.fail("PORT_INVALID_OPERATION", `Task ${input.taskId} has no durable product record`);
      }
      const record = JSON.parse(current.recordJson) as ScheduledJob;
      let threadId: ThreadId | null = input.threadId;
      let status: ScheduledJob["status"] = record.status;
      let physicalStatus: TaskBindingRow["status"] = current.status;
      if (input.resolution.action === "pause") {
        if (current.status !== "active") {
          this.fail("PORT_CONFLICT", `Task ${input.taskId} is not active`);
        }
        status = "paused";
        physicalStatus = "paused";
      } else if (input.resolution.action === "cancel") {
        if (current.status === "revoked") {
          this.fail("PORT_CONFLICT", `Task ${input.taskId} is already cancelled`);
        }
        status = "cancelled";
        physicalStatus = "revoked";
      } else {
        if (input.resolution.targetThreadId === input.threadId) {
          this.fail(
            "PORT_INVALID_OPERATION",
            "Task rebind target must differ from its source Thread",
          );
        }
        const target = this.read(input.ownerId, input.agentId, input.resolution.targetThreadId);
        if (!target || (target.status !== "active" && target.status !== "archived")) {
          this.fail("PORT_INVALID_OPERATION", "Task rebind target is unavailable");
        }
        threadId = input.resolution.targetThreadId;
      }
      const next: ScheduledJob = Object.freeze({
        ...record,
        revision: current.revision + 1,
        threadId,
        status,
      });
      this.database
        .prepare(
          `UPDATE scheduled_jobs SET revision = ?, thread_id = ?, status = ?, record_json = ?
          WHERE id = ? AND owner_id = ? AND agent_id = ? AND revision = ?`,
        )
        .run(
          next.revision,
          next.threadId,
          physicalStatus,
          JSON.stringify(next),
          input.taskId,
          input.ownerId,
          input.agentId,
          input.expectedTaskRevision,
        );
      const source = this.read(input.ownerId, input.agentId, input.threadId);
      if (!source) this.fail("PORT_NOT_FOUND", `Thread ${input.threadId} not found`);
      const receipt = this.writeReceipt({
        ownerId: input.ownerId,
        agentId: input.agentId,
        idempotencyKey: input.idempotencyKey,
        commandType: "thread.task.resolve",
        semanticFingerprint: input.semanticFingerprint,
        threadId: input.threadId,
        threadRevision: source.revision,
        resultRef: input.resultRef,
        committedAt: input.resolvedAt,
        authority: input.authority,
      });
      const stored = this.taskRow(input.taskId);
      if (!stored || stored.threadId === null) {
        this.fail("PORT_NOT_FOUND", "Resolved Thread task state is missing");
      }
      return {
        impact: this.inspectDeletionImpact(input.ownerId, input.agentId, input.threadId),
        task: this.taskBindingFromRow(stored),
        receipt,
      };
    });
    return transaction.immediate();
  }

  private readMain(ownerId: OwnerId, agentId: AgentId): ThreadId | undefined {
    const row = this.database
      .prepare("SELECT thread_id AS threadId FROM main_threads WHERE owner_id = ? AND agent_id = ?")
      .get(ownerId, agentId) as { threadId: string } | undefined;
    return row ? (row.threadId as ThreadId) : undefined;
  }

  private claimMain(input: ClaimMainThreadInput): ThreadId {
    return this.database
      .transaction(() => {
        const existing = this.readMain(input.ownerId, input.agentId);
        if (existing) return existing;
        const thread = this.read(input.ownerId, input.agentId, input.threadId);
        if (!thread || thread.status !== "active")
          this.fail("PORT_CONFLICT", "The main conversation must be an active Thread", {
            threadId: input.threadId,
          });
        const origin = this.database
          .prepare("SELECT origin FROM threads WHERE id = ?")
          .get(input.threadId) as { origin: string };
        if (origin.origin !== "owner")
          this.fail("PORT_CONFLICT", "The main conversation must be an owner Thread", {
            threadId: input.threadId,
          });
        this.database
          .prepare(
            "INSERT INTO main_threads (owner_id, agent_id, thread_id, created_at) VALUES (?, ?, ?, ?)",
          )
          .run(input.ownerId, input.agentId, input.threadId, input.claimedAt);
        return input.threadId;
      })
      .immediate();
  }

  private assertNotMain(threadId: ThreadId): void {
    const main = this.database
      .prepare("SELECT 1 FROM main_threads WHERE thread_id = ?")
      .get(threadId);
    if (main)
      this.fail("PORT_CONFLICT", "The main conversation cannot be archived, trashed or deleted", {
        threadId,
        reasonCode: "THREAD_MAIN_PROTECTED",
      });
  }

  private requestDeletion(input: RequestThreadDeletionInput) {
    this.assertDiskHeadroom();
    const commandType = input.mode === "trash" ? "thread.trash" : "thread.delete_permanently";
    const transaction = this.database.transaction(() => {
      const replay = this.replay(
        input.ownerId,
        input.agentId,
        input.idempotencyKey,
        commandType,
        input.semanticFingerprint,
      );
      if (replay) {
        const thread = this.read(input.ownerId, input.agentId, input.threadId);
        if (!thread) this.fail("PORT_NOT_FOUND", "Replayed Thread deletion state is missing");
        return {
          thread,
          impact: this.inspectDeletionImpact(input.ownerId, input.agentId, input.threadId),
          receipt: replay,
        };
      }
      this.assertAuthority(input.ownerId, input.agentId, input.authority);
      this.assertPayload(input.ownerId, input.agentId, input.resultRef);
      if (
        input.mode === "permanent" &&
        (!input.authorizationRef || !input.recentAuthenticationRef)
      ) {
        this.fail(
          "PORT_INVALID_OPERATION",
          "Permanent Thread deletion requires authorization and recent authentication",
        );
      }
      const current = this.read(input.ownerId, input.agentId, input.threadId);
      if (!current) this.fail("PORT_NOT_FOUND", `Thread ${input.threadId} not found`);
      if (current.revision !== input.expectedThreadRevision) {
        this.fail("PORT_CONFLICT", "Thread revision conflict");
      }
      this.assertNotMain(input.threadId);
      const impact = this.inspectDeletionImpact(input.ownerId, input.agentId, input.threadId);
      if (impact.activeTaskIds.length > 0) {
        this.fail("PORT_CONFLICT", "Active tasks must be resolved before deleting a Thread", {
          threadId: input.threadId,
          activeTaskIds: impact.activeTaskIds.join(","),
        });
      }
      const target = input.mode === "trash" ? "trashed" : "deletion_pending";
      const allowed =
        input.mode === "trash"
          ? current.status === "active" || current.status === "archived"
          : current.status === "active" ||
            current.status === "archived" ||
            current.status === "trashed";
      if (!allowed) {
        this.fail("PORT_INVALID_OPERATION", `Thread cannot enter ${target} from ${current.status}`);
      }
      const thread: ProductThread = Object.freeze({
        ...current,
        revision: current.revision + 1,
        status: target,
        updatedAt: input.requestedAt,
      });
      const result = this.database
        .prepare(
          `UPDATE threads SET revision = ?, status = ?, archived_at = NULL,
            trashed_at = ?, updated_at = ?
          WHERE id = ? AND owner_id = ? AND agent_id = ? AND revision = ?`,
        )
        .run(
          thread.revision,
          target,
          target === "trashed" ? input.requestedAt : null,
          input.requestedAt,
          input.threadId,
          input.ownerId,
          input.agentId,
          input.expectedThreadRevision,
        );
      if (result.changes !== 1) this.fail("PORT_CONFLICT", "Thread revision conflict");
      this.database
        .prepare("DELETE FROM thread_search_projection WHERE thread_id = ?")
        .run(input.threadId);
      this.database
        .prepare("DELETE FROM thread_title_search_projection WHERE thread_id = ?")
        .run(input.threadId);
      const receipt = this.writeReceipt({
        ownerId: input.ownerId,
        agentId: input.agentId,
        idempotencyKey: input.idempotencyKey,
        commandType,
        semanticFingerprint: input.semanticFingerprint,
        threadId: input.threadId,
        threadRevision: thread.revision,
        resultRef: input.resultRef,
        committedAt: input.requestedAt,
        authority: input.authority,
      });
      return {
        thread,
        impact: this.inspectDeletionImpact(input.ownerId, input.agentId, input.threadId),
        receipt,
      };
    });
    return transaction.immediate();
  }

  private messageFromRow({
    internal,
    fromChatApp,
    sentToChatApp,
    answersBelow,
    ...row
  }: MessageRow): ProductThreadMessage {
    return {
      ...row,
      ...(fromChatApp === null ? {} : { fromChatApp }),
      ...(sentToChatApp === null ? {} : { sentToChatApp }),
      ...(answersBelow === null ? {} : { answersBelow: answersBelow === 1 }),
      ...(internal === 1 ? { internal: true as const } : {}),
      dataClassification: storedClassification(row.dataClassification),
      id: row.id as MessageId,
      ownerId: row.ownerId as OwnerId,
      agentId: row.agentId as AgentId,
      threadId: row.threadId as ThreadId,
      turnId: row.turnId as TurnId | null,
      runId: row.runId as RunId | null,
    };
  }

  private runStartedInternally(ownerId: OwnerId, agentId: AgentId, runId: RunId): boolean {
    return Boolean(
      this.database
        .prepare(
          `SELECT 1 FROM runs r JOIN triggers t ON t.id = r.trigger_id
            JOIN thread_messages m ON m.id = t.source_id AND m.run_id = r.id
           WHERE r.id = ? AND r.owner_id = ? AND r.agent_id = ? AND m.internal = 1
             AND r.answer_visible = 0 LIMIT 1`,
        )
        .get(runId, ownerId, agentId),
    );
  }

  private postAgentMessage(input: PostAgentMessageInput) {
    this.assertDiskHeadroom();
    const transaction = this.database.transaction(() => {
      const replay = this.replay(
        input.ownerId,
        input.agentId,
        input.idempotencyKey,
        "thread.message.commit_assistant",
        input.semanticFingerprint,
      );
      if (replay) {
        const thread = this.read(input.ownerId, input.agentId, replay.threadId);
        const message = this.readMessage(
          input.ownerId,
          input.agentId,
          input.threadId,
          input.messageId,
        );
        if (!thread || !message) this.fail("PORT_NOT_FOUND", "Replayed agent message is missing");
        return { thread, message, receipt: replay };
      }
      this.assertAuthority(input.ownerId, input.agentId, input.authority);
      this.assertPayload(input.ownerId, input.agentId, input.contentRef);
      this.assertPayload(input.ownerId, input.agentId, input.resultRef);
      const current = this.read(input.ownerId, input.agentId, input.threadId);
      if (!current || current.status !== "active")
        this.fail("PORT_CONFLICT", "Thread is not active");
      const run = this.database
        .prepare(
          `SELECT r.status, u.id AS turnId FROM runs r
            JOIN turns u ON u.run_id = r.id AND u.thread_id = r.thread_id
           WHERE r.id = ? AND r.owner_id = ? AND r.agent_id = ? AND r.thread_id = ?
           ORDER BY u.turn_index DESC LIMIT 1`,
        )
        .get(input.runId, input.ownerId, input.agentId, input.threadId) as
        | { status: string; turnId: string }
        | undefined;
      if (
        !run ||
        (input.afterRunEnded !== true && ["completed", "failed", "cancelled"].includes(run.status))
      )
        this.fail("PORT_INVALID_OPERATION", "An agent message requires an active Run");
      if (!current || !run) return undefined as never;
      const sequence = current.messageWatermark + 1;
      this.database
        .prepare(
          `INSERT INTO thread_messages (
            id, owner_id, agent_id, thread_id, revision, sequence, role,
            content_ref, classification, committed_at, turn_id, run_id, message_status, internal
          ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 'committed', 0)`,
        )
        .run(
          input.messageId,
          input.ownerId,
          input.agentId,
          input.threadId,
          sequence,
          input.role ?? "agent",
          input.contentRef,
          input.dataClassification,
          input.committedAt,
          run.turnId,
          input.runId,
        );
      if ((input.role ?? "agent") === "agent")
        placeAnswer(this.database, { ...input, written: false });
      const nextRevision = current.revision + 1;
      this.database
        .prepare(
          "UPDATE threads SET revision = ?, message_watermark = ?, updated_at = ? WHERE id = ? AND revision = ?",
        )
        .run(nextRevision, sequence, input.committedAt, input.threadId, current.revision);
      const receipt = this.writeReceipt({
        ownerId: input.ownerId,
        agentId: input.agentId,
        idempotencyKey: input.idempotencyKey,
        commandType: "thread.message.commit_assistant",
        semanticFingerprint: input.semanticFingerprint,
        threadId: input.threadId,
        threadRevision: nextRevision,
        resultRef: input.resultRef,
        committedAt: input.committedAt,
        authority: input.authority,
      });
      const thread = this.read(input.ownerId, input.agentId, input.threadId);
      const message = this.readMessage(
        input.ownerId,
        input.agentId,
        input.threadId,
        input.messageId,
      );
      if (!thread || !message) this.fail("PORT_NOT_FOUND", "Posted agent message is missing");
      return { thread, message, receipt };
    });
    return transaction.immediate();
  }

  private writeCallSpeech(
    scope: {
      readonly ownerId: OwnerId;
      readonly agentId: AgentId;
      readonly threadId: ThreadId;
    },
    messageId: MessageId,
    speech: {
      readonly callId: string;
      readonly notesRef: string | null;
      readonly cut: boolean;
      readonly recordedAt: string;
    },
  ): void {
    this.database
      .prepare(
        `INSERT INTO thread_message_speech (
          message_id, owner_id, agent_id, thread_id, call_id, notes_ref, cut, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(message_id) DO UPDATE SET
          call_id = excluded.call_id, notes_ref = excluded.notes_ref,
          cut = excluded.cut, recorded_at = excluded.recorded_at`,
      )
      .run(
        messageId,
        scope.ownerId,
        scope.agentId,
        scope.threadId,
        speech.callId,
        speech.notesRef,
        speech.cut ? 1 : 0,
        speech.recordedAt,
      );
  }

  private keepCallLines(input: KeepCallLinesInput): ThreadMutationReceipt {
    this.assertDiskHeadroom();
    const commandType = "thread.call.keep_lines";
    const transaction = this.database.transaction(() => {
      const replay = this.replay(
        input.ownerId,
        input.agentId,
        input.idempotencyKey,
        commandType,
        input.semanticFingerprint,
      );
      if (replay) return replay;
      this.assertAuthority(input.ownerId, input.agentId, input.authority);
      const first = input.lines[0];
      const current = this.read(input.ownerId, input.agentId, input.threadId);
      if (!first) return this.fail("PORT_INVALID_OPERATION", "A call exchange has no lines");
      if (!current || current.status !== "active")
        return this.fail("PORT_CONFLICT", "Thread is not active");
      let sequence = current.messageWatermark;
      for (const line of input.lines) {
        this.assertPayload(input.ownerId, input.agentId, line.contentRef);
        if (line.notesRef !== null) this.assertPayload(input.ownerId, input.agentId, line.notesRef);
        sequence += 1;
        this.database
          .prepare(
            `INSERT INTO thread_messages (
              id, owner_id, agent_id, thread_id, revision, sequence, role,
              content_ref, classification, committed_at, turn_id, run_id, message_status, internal
            ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, NULL, NULL, 'committed', 0)`,
          )
          .run(
            line.messageId,
            input.ownerId,
            input.agentId,
            input.threadId,
            sequence,
            line.role,
            line.contentRef,
            line.dataClassification,
            input.saidAt,
          );
        this.writeCallSpeech(input, line.messageId, {
          callId: input.callId,
          notesRef: line.notesRef,
          cut: line.cut,
          recordedAt: input.saidAt,
        });
      }
      return this.reviseForCall(input, commandType, current.revision, sequence, {
        resultRef: first.contentRef,
        at: input.saidAt,
      });
    });
    return transaction.immediate();
  }

  private stopCallReading(input: StopCallReadingInput): ThreadMutationReceipt {
    this.assertDiskHeadroom();
    const commandType = "thread.call.stop_reading";
    const transaction = this.database.transaction(() => {
      const replay = this.replay(
        input.ownerId,
        input.agentId,
        input.idempotencyKey,
        commandType,
        input.semanticFingerprint,
      );
      if (replay) return replay;
      this.assertAuthority(input.ownerId, input.agentId, input.authority);
      this.assertPayload(input.ownerId, input.agentId, input.lastWordsRef);
      const current = this.read(input.ownerId, input.agentId, input.threadId);
      const message = this.readMessage(
        input.ownerId,
        input.agentId,
        input.threadId,
        input.messageId,
      );
      if (!current || current.status !== "active")
        return this.fail("PORT_CONFLICT", "Thread is not active");
      if (message?.role !== "agent")
        return this.fail("PORT_NOT_FOUND", "The message that was read aloud is missing");
      this.writeCallSpeech(input, input.messageId, {
        callId: input.callId,
        notesRef: input.lastWordsRef,
        cut: true,
        recordedAt: input.stoppedAt,
      });
      return this.reviseForCall(input, commandType, current.revision, current.messageWatermark, {
        resultRef: input.lastWordsRef,
        at: input.stoppedAt,
      });
    });
    return transaction.immediate();
  }

  private reviseForCall(
    input: Pick<
      KeepCallLinesInput,
      "ownerId" | "agentId" | "threadId" | "idempotencyKey" | "semanticFingerprint" | "authority"
    >,
    commandType: string,
    revision: number,
    messageWatermark: number,
    result: {
      readonly resultRef: KeepCallLinesInput["lines"][number]["contentRef"];
      readonly at: string;
    },
  ): ThreadMutationReceipt {
    const changed = this.database
      .prepare(
        "UPDATE threads SET revision = ?, message_watermark = ?, updated_at = ? WHERE id = ? AND revision = ?",
      )
      .run(revision + 1, messageWatermark, result.at, input.threadId, revision);
    if (changed.changes !== 1) this.fail("PORT_CONFLICT", "Thread revision moved during the call");
    return this.writeReceipt({
      ownerId: input.ownerId,
      agentId: input.agentId,
      idempotencyKey: input.idempotencyKey,
      commandType,
      semanticFingerprint: input.semanticFingerprint,
      threadId: input.threadId,
      threadRevision: revision + 1,
      resultRef: result.resultRef,
      committedAt: result.at,
      authority: input.authority,
    });
  }

  private readCallSpeech(
    input: Parameters<ThreadRepositoryPort["readCallSpeech"]>[0],
  ): readonly CallSpeechRecord[] {
    const rows = this.database
      .prepare(
        `SELECT message_id AS messageId, call_id AS callId, notes_ref AS notesRef, cut
         FROM thread_message_speech
         WHERE owner_id = ? AND agent_id = ? AND message_id IN (SELECT value FROM json_each(?))`,
      )
      .all(input.ownerId, input.agentId, JSON.stringify(input.messageIds)) as (Omit<
      CallSpeechRecord,
      "cut"
    > & { cut: number })[];
    return rows.map(({ cut, ...speech }) => ({ ...speech, cut: cut === 1 }));
  }

  private readCallTalkBefore(
    input: Parameters<ThreadRepositoryPort["readCallTalkBefore"]>[0],
  ): readonly CallTalkLine[] {
    return this.database
      .prepare(
        `SELECT line.id AS messageId, line.role AS role, line.content_ref AS contentRef,
           line.classification AS dataClassification
         FROM thread_messages asked
         JOIN thread_messages line ON line.thread_id = asked.thread_id
           AND line.owner_id = asked.owner_id AND line.agent_id = asked.agent_id
         JOIN thread_message_speech speech ON speech.message_id = line.id
         WHERE asked.id = ? AND asked.owner_id = ? AND asked.agent_id = ?
           AND line.run_id IS NULL AND line.message_status = 'committed'
           AND line.sequence < asked.sequence
           AND line.sequence > COALESCE((
             SELECT MAX(earlier.sequence) FROM thread_messages earlier
             WHERE earlier.thread_id = asked.thread_id AND earlier.owner_id = asked.owner_id
               AND earlier.agent_id = asked.agent_id AND earlier.role = 'owner'
               AND earlier.run_id IS NOT NULL AND earlier.internal = 0
               AND earlier.sequence < asked.sequence
           ), 0)
         ORDER BY line.sequence`,
      )
      .all(input.messageId, input.ownerId, input.agentId) as CallTalkLine[];
  }

  private readMessage(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
    id: MessageId,
  ): ProductThreadMessage | undefined {
    const row = this.database
      .prepare(`${MESSAGE_SELECT} WHERE id = ? AND owner_id = ? AND agent_id = ? AND thread_id = ?`)
      .get(id, ownerId, agentId, threadId) as MessageRow | undefined;
    return row ? this.messageFromRow(row) : undefined;
  }

  admitBackgroundNoticeInTransaction(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly threadId: ThreadId;
    readonly parentRunId: string;
    readonly triggerId: string;
    readonly runId: string;
    readonly turnId: string;
    readonly messageId: string;
    readonly idempotencyKey: ThreadMutationReceipt["idempotencyKey"];
    readonly contentRef: string;
    readonly dataClassification: string;
    readonly occurredAt: string;
    readonly authority: ThreadCreateInput["authority"];
  }): void {
    this.assertAuthority(input.ownerId, input.agentId, input.authority);
    this.assertPayload(input.ownerId, input.agentId, input.contentRef);
    const parent = this.database
      .prepare(
        `SELECT session_id, model_selection_json FROM runs
          WHERE id = ? AND owner_id = ? AND agent_id = ? AND thread_id = ?`,
      )
      .get(input.parentRunId, input.ownerId, input.agentId, input.threadId) as
      | { session_id: string; model_selection_json: string | null }
      | undefined;
    if (!parent) this.fail("PORT_NOT_FOUND", "Background notice parent Run is missing");
    const current = this.read(input.ownerId, input.agentId, input.threadId);
    if (!current || current.status !== "active")
      this.fail("PORT_CONFLICT", "Background notice Thread is not active");
    if (!parent || !current) return;
    setRunsWaitingForOwnerAside(this.database, { ...input, now: input.occurredAt });
    const sequence = current.messageWatermark + 1;
    this.database
      .prepare(
        `INSERT INTO triggers (
          id, owner_id, agent_id, thread_id, idempotency_key, source_type,
          source_id, payload_ref, source_proof_ref, occurred_at
        ) VALUES (?, ?, ?, ?, ?, 'external_event', ?, ?, ?, ?)`,
      )
      .run(
        input.triggerId,
        input.ownerId,
        input.agentId,
        input.threadId,
        input.idempotencyKey,
        input.messageId,
        input.contentRef,
        `run:${input.parentRunId}`,
        input.occurredAt,
      );
    this.database
      .prepare(
        `INSERT INTO runs (
          id, owner_id, agent_id, thread_id, session_id, trigger_id,
          revision, status, created_at, updated_at, model_selection_json
        ) VALUES (?, ?, ?, ?, ?, ?, 1, 'accepted', ?, ?, ?)`,
      )
      .run(
        input.runId,
        input.ownerId,
        input.agentId,
        input.threadId,
        parent.session_id,
        input.triggerId,
        input.occurredAt,
        input.occurredAt,
        parent.model_selection_json,
      );
    this.database
      .prepare(
        `INSERT INTO turns (
          id, owner_id, agent_id, thread_id, session_id, run_id, turn_index, committed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        input.turnId,
        input.ownerId,
        input.agentId,
        input.threadId,
        parent.session_id,
        input.runId,
        sequence,
      );
    noteRunInTheWay(this.database, {
      ...input,
      runId: input.runId as RunId,
      turnIndex: sequence,
    });
    this.database
      .prepare(
        `INSERT INTO thread_messages (
          id, owner_id, agent_id, thread_id, revision, sequence, role,
          content_ref, classification, committed_at, turn_id, run_id, message_status
        ) VALUES (?, ?, ?, ?, 1, ?, 'system', ?, ?, ?, ?, ?, 'committed')`,
      )
      .run(
        input.messageId,
        input.ownerId,
        input.agentId,
        input.threadId,
        sequence,
        input.contentRef,
        input.dataClassification,
        input.occurredAt,
        input.turnId,
        input.runId,
      );
    const chatApp = chatAppOfRun(this.database, input.parentRunId);
    if (chatApp !== null)
      openChatAppTurn(this.database, {
        ownerId: input.ownerId,
        agentId: input.agentId,
        runId: input.runId,
        app: chatApp,
        now: input.occurredAt,
      });
    const nextRevision = current.revision + 1;
    this.database
      .prepare(
        "UPDATE threads SET revision = ?, message_watermark = ?, updated_at = ? WHERE id = ? AND revision = ?",
      )
      .run(nextRevision, sequence, input.occurredAt, input.threadId, current.revision);
    this.writeReceipt({
      ownerId: input.ownerId,
      agentId: input.agentId,
      idempotencyKey: input.idempotencyKey,
      commandType: "thread.message.background_notice",
      semanticFingerprint: `background-notice:${input.parentRunId}:${input.contentRef}`,
      threadId: input.threadId,
      threadRevision: nextRevision,
      resultRef: input.contentRef,
      committedAt: input.occurredAt,
      authority: input.authority,
    });
  }

  private admitOwnerMessage(input: AdmitOwnerMessageInput) {
    this.assertDiskHeadroom();
    const transaction = this.database.transaction(() => {
      const replay = this.replay(
        input.ownerId,
        input.agentId,
        input.idempotencyKey,
        "thread.message.submit",
        input.semanticFingerprint,
      );
      if (replay) {
        const thread = this.read(input.ownerId, input.agentId, replay.threadId);
        const message = this.readMessage(
          input.ownerId,
          input.agentId,
          input.threadId,
          input.messageId,
        );
        if (!thread || !message) this.fail("PORT_NOT_FOUND", "Replayed message state is missing");
        return { thread, message, receipt: replay };
      }
      this.assertAuthority(input.ownerId, input.agentId, input.authority);
      this.assertPayload(input.ownerId, input.agentId, input.contentRef);
      this.assertPayload(input.ownerId, input.agentId, input.resultRef);
      const current = this.read(input.ownerId, input.agentId, input.threadId);
      if (!current || current.status !== "active") {
        this.fail("PORT_CONFLICT", "Thread is not active");
      }
      setRunsWaitingForOwnerAside(this.database, { ...input, now: input.occurredAt });
      const sequence = current.messageWatermark + 1;
      this.database
        .prepare(
          `INSERT INTO triggers (
            id, owner_id, agent_id, thread_id, idempotency_key, source_type,
            source_id, payload_ref, source_proof_ref, occurred_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.triggerId,
          input.ownerId,
          input.agentId,
          input.threadId,
          input.idempotencyKey,
          input.triggerSource ?? "user_message",
          input.messageId,
          input.contentRef,
          input.sourceProofRef,
          input.occurredAt,
        );
      this.database
        .prepare(
          `INSERT INTO runs (
            id, owner_id, agent_id, thread_id, session_id, trigger_id,
            revision, status, created_at, updated_at, answer_visible
          ) VALUES (?, ?, ?, ?, ?, ?, 1, 'accepted', ?, ?, ?)`,
        )
        .run(
          input.runId,
          input.ownerId,
          input.agentId,
          input.threadId,
          input.sessionId,
          input.triggerId,
          input.occurredAt,
          input.occurredAt,
          input.internal === true && input.visibleAnswer === true ? 1 : 0,
        );
      if (input.modelSelection)
        this.database
          .prepare("UPDATE runs SET model_selection_json = ? WHERE id = ?")
          .run(JSON.stringify(input.modelSelection), input.runId);
      else
        this.database
          .prepare(
            `UPDATE runs SET model_selection_json = (
              SELECT json_set(previous.model_selection_json, '$.inherited', json('true'))
              FROM runs previous
              WHERE previous.owner_id = ? AND previous.agent_id = ? AND previous.thread_id = ?
                AND previous.id != ? AND previous.model_selection_json IS NOT NULL
              ORDER BY previous.created_at DESC, previous.rowid DESC
              LIMIT 1
            ) WHERE id = ?`,
          )
          .run(input.ownerId, input.agentId, input.threadId, input.runId, input.runId);
      this.database
        .prepare(
          `INSERT INTO turns (
            id, owner_id, agent_id, thread_id, session_id, run_id, turn_index, committed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          input.turnId,
          input.ownerId,
          input.agentId,
          input.threadId,
          input.sessionId,
          input.runId,
          sequence,
        );
      noteRunInTheWay(this.database, {
        ...input,
        runId: input.runId as RunId,
        turnIndex: sequence,
      });
      this.database
        .prepare(
          `INSERT INTO thread_messages (
            id, owner_id, agent_id, thread_id, revision, sequence, role,
            content_ref, classification, committed_at, turn_id, run_id, message_status, internal
          ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 'committed', ?)`,
        )
        .run(
          input.messageId,
          input.ownerId,
          input.agentId,
          input.threadId,
          sequence,
          (input.triggerSource ?? "user_message") === "user_message" ? "owner" : "system",
          input.contentRef,
          input.dataClassification,
          input.occurredAt,
          input.turnId,
          input.runId,
          input.internal === true ? 1 : 0,
        );
      if (input.call) {
        if (input.call.notesRef !== null)
          this.assertPayload(input.ownerId, input.agentId, input.call.notesRef);
        this.writeCallSpeech(input, input.messageId, {
          ...input.call,
          cut: false,
          recordedAt: input.occurredAt,
        });
      }
      const chatApp = chatAppOfProof(input.sourceProofRef);
      if (chatApp !== undefined)
        openChatAppTurn(this.database, {
          ownerId: input.ownerId,
          agentId: input.agentId,
          runId: input.runId,
          app: chatApp,
          now: input.occurredAt,
        });
      if (input.retryOf !== undefined)
        noteRunRetried(this.database, { ...input, retryOf: input.retryOf }, this.fail);
      if (input.inboxEntryId !== undefined)
        this.database
          .prepare(
            `INSERT INTO inbox_events (
               id, owner_id, agent_id, source_kind, source_ref, source_version, external_content,
               from_owner, priority, thread_id, summary_ref, status, attempts, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, '1', 0, 1, ?, ?, NULL, 'queued', 0, ?, ?)`,
          )
          .run(
            input.inboxEntryId,
            input.ownerId,
            input.agentId,
            OWNER_MESSAGE_INBOX_KIND,
            input.messageId,
            OWNER_INBOX_PRIORITY,
            input.threadId,
            input.occurredAt,
            input.occurredAt,
          );
      const nextRevision = current.revision + 1;
      this.database
        .prepare(
          "UPDATE threads SET revision = ?, message_watermark = ?, updated_at = ? WHERE id = ? AND revision = ?",
        )
        .run(nextRevision, sequence, input.occurredAt, input.threadId, current.revision);
      const receipt = this.writeReceipt({
        ownerId: input.ownerId,
        agentId: input.agentId,
        idempotencyKey: input.idempotencyKey,
        commandType: "thread.message.submit",
        semanticFingerprint: input.semanticFingerprint,
        threadId: input.threadId,
        threadRevision: nextRevision,
        resultRef: input.resultRef,
        committedAt: input.occurredAt,
        authority: input.authority,
      });
      const thread = this.read(input.ownerId, input.agentId, input.threadId);
      const message = this.readMessage(
        input.ownerId,
        input.agentId,
        input.threadId,
        input.messageId,
      );
      if (!thread || !message) this.fail("PORT_NOT_FOUND", "Committed message state is missing");
      return { thread, message, receipt };
    });
    return transaction.immediate();
  }

  private readFoldedOwnerMessages(
    ownerId: OwnerId,
    agentId: AgentId,
    runId: RunId,
  ): readonly FoldedOwnerMessage[] {
    const rows = this.database
      .prepare(
        `WITH RECURSIVE ${TRIED_ROUNDS_SQL}
         SELECT f.folded_run_id AS runId, f.message_id AS messageId, f.position AS position,
          m.content_ref AS contentRef, m.classification AS dataClassification,
          (SELECT t.source_proof_ref FROM triggers t
            WHERE t.source_id = f.message_id AND t.source_type = 'user_message'
              AND t.owner_id = f.owner_id AND t.agent_id = f.agent_id) AS sourceProofRef
         FROM tried JOIN run_message_folds f ON f.run_id = tried.run_id
         JOIN thread_messages m ON m.id = f.message_id
         WHERE f.owner_id = @ownerId AND f.agent_id = @agentId
         ORDER BY tried.steps_back DESC, f.position`,
      )
      .all({ runId, ownerId, agentId }) as (Omit<
      FoldedOwnerMessage,
      "viaPhoneVoice" | "viaTalk" | "viaCall" | "chatApp"
    > & {
      sourceProofRef: string | null;
    })[];
    return rows.map(({ sourceProofRef, ...message }) => ({
      ...message,
      ...spokenThrough(sourceProofRef),
    }));
  }

  private passOnOwnerRun({
    ownerId,
    agentId,
    runId,
    now,
  }: Parameters<ThreadRepositoryPort["passOnOwnerRun"]>[0]): boolean {
    return this.database
      .transaction(() => {
        const { changes } = this.database
          .prepare(
            `UPDATE runs SET status = 'completed', revision = revision + 1, updated_at = ?
             WHERE id = ? AND owner_id = ? AND agent_id = ? AND status = 'accepted'
               AND EXISTS (
                 SELECT 1 FROM triggers t
                 WHERE t.id = runs.trigger_id AND t.source_type = 'user_message'
               )
               AND NOT EXISTS (SELECT 1 FROM run_coordination_checkpoints c WHERE c.run_id = runs.id)`,
          )
          .run(now, runId, ownerId, agentId);
        if (changes > 0)
          this.database
            .prepare("UPDATE turns SET committed_at = ? WHERE run_id = ? AND committed_at IS NULL")
            .run(now, runId);
        return changes > 0;
      })
      .immediate();
  }

  private unfoldOwnerRun(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly runId: RunId;
    readonly foldedRunId: RunId;
  }): boolean {
    const transaction = this.database.transaction(() => {
      const removed = this.database
        .prepare(
          `DELETE FROM run_message_folds
           WHERE run_id = ? AND folded_run_id = ? AND owner_id = ? AND agent_id = ?`,
        )
        .run(input.runId, input.foldedRunId, input.ownerId, input.agentId).changes;
      if (removed === 0) return false;
      this.database
        .prepare(
          "UPDATE runs SET status = 'accepted', revision = revision + 1 WHERE id = ? AND status = 'completed'",
        )
        .run(input.foldedRunId);
      this.database
        .prepare("UPDATE turns SET committed_at = NULL WHERE run_id = ?")
        .run(input.foldedRunId);
      return true;
    });
    return transaction.immediate();
  }

  private setRunAside(input: SetRunAsideInput): boolean {
    return this.database.transaction(() => setRunAside(this.database, input)).immediate();
  }

  private makeWay(input: MakeWayInput): MakeWayResult {
    return this.database
      .transaction(() => makeWay(this.database, input, OWNER_MESSAGE_INBOX_KIND))
      .immediate();
  }

  private foldHeadOf(input: FoldOwnerRunsInput): RunId | null {
    const first = input.folded[0];
    const row = this.database
      .prepare(
        `SELECT earlier.run_id AS runId
         FROM turns later
         JOIN turns earlier ON earlier.thread_id = later.thread_id
           AND earlier.owner_id = later.owner_id AND earlier.agent_id = later.agent_id
           AND earlier.turn_index < later.turn_index
         JOIN runs r ON r.id = earlier.run_id
         WHERE later.run_id = ? AND later.owner_id = ? AND later.agent_id = ?
           AND r.status NOT IN ('completed', 'failed', 'cancelled')
           AND NOT EXISTS (SELECT 1 FROM run_set_asides aside WHERE aside.run_id = r.id)
         ORDER BY earlier.turn_index DESC LIMIT 1`,
      )
      .get(first, input.ownerId, input.agentId) as { runId: RunId } | undefined;
    return row?.runId ?? null;
  }

  private foldOwnerRuns(input: FoldOwnerRunsInput): FoldOwnerRunsResult {
    if (!Number.isSafeInteger(input.limit) || input.limit < 0) {
      this.fail("PORT_INVALID_OPERATION", "Fold limit must be a non-negative integer");
    }
    if (!Array.isArray(input.folded) || input.folded.length === 0)
      this.fail("PORT_INVALID_OPERATION", "Fold needs at least one Run");
    const transaction = this.database.transaction((): FoldOwnerRunsResult => {
      const headRunId = input.runId ?? this.foldHeadOf(input);
      if (headRunId === null)
        return { head: "closed", runId: null, fromOwner: false, waitedForOwner: false, folded: [] };
      const head = this.database
        .prepare(
          `SELECT r.status AS status, r.thread_id AS threadId,
             json_remove(r.model_selection_json, '$.inherited') AS selection,
             t.source_type AS sourceType, t.source_proof_ref AS proof, u.turn_index AS turnIndex,
             EXISTS (SELECT 1 FROM run_coordination_checkpoints c WHERE c.run_id = r.id) AS started,
             EXISTS (SELECT 1 FROM run_execution_leases l WHERE l.run_id = r.id) AS leased,
             EXISTS (
               SELECT 1 FROM approval_requests a
               WHERE a.run_id = r.id
                 AND json_extract(a.record_json, '$.policyAuthorization') IS NULL
             ) AS waited
           FROM runs r
           JOIN triggers t ON t.id = r.trigger_id
           JOIN turns u ON u.run_id = r.id
           WHERE r.id = ? AND r.owner_id = ? AND r.agent_id = ?`,
        )
        .get(headRunId, input.ownerId, input.agentId) as
        | {
            status: string;
            threadId: string | null;
            selection: string | null;
            sourceType: string;
            proof: string;
            turnIndex: number;
            started: number;
            leased: number;
            waited: number;
          }
        | undefined;
      const about = {
        runId: headRunId,
        fromOwner: head?.sourceType === "user_message",
        waitedForOwner: head?.waited === 1,
      };
      if (!head || head.threadId === null || head.sourceType !== "user_message")
        return { ...about, head: "closed", folded: [] };
      const state: FoldOwnerRunsResult["head"] =
        head.status === "running"
          ? "running"
          : head.status === "building_context" ||
              (head.status === "accepted" && (head.started === 1 || head.leased === 1))
            ? "starting"
            : head.status === "accepted"
              ? "open"
              : "closed";
      if (state !== (input.whileRunning ? "running" : "open"))
        return { ...about, head: state, folded: [] };
      const existing = this.readFoldedOwnerMessages(input.ownerId, input.agentId, headRunId);
      if (existing.length + input.folded.length > input.limit)
        return { ...about, head: state, folded: [] };
      const candidate = this.database.prepare(
        `SELECT r.status AS status, r.thread_id AS threadId,
           json_remove(r.model_selection_json, '$.inherited') AS selection,
           t.source_type AS sourceType, t.source_proof_ref AS proof, u.turn_index AS turnIndex,
           m.id AS messageId,
           EXISTS (SELECT 1 FROM run_coordination_checkpoints c WHERE c.run_id = r.id) AS started,
           EXISTS (SELECT 1 FROM run_message_folds f WHERE f.folded_run_id = r.id) AS folded
         FROM runs r
         JOIN triggers t ON t.id = r.trigger_id
         JOIN turns u ON u.run_id = r.id
         JOIN thread_messages m ON m.id = t.source_id AND m.run_id = r.id
           AND m.role = 'owner' AND m.message_status = 'committed'
         WHERE r.id = ? AND r.owner_id = ? AND r.agent_id = ?`,
      );
      const between = this.database.prepare(
        `SELECT u.run_id AS runId FROM turns u
         JOIN runs middle ON middle.id = u.run_id
         WHERE u.thread_id = ? AND u.owner_id = ? AND u.agent_id = ?
           AND u.turn_index > ? AND u.turn_index < ?
           AND middle.status NOT IN ('completed', 'failed', 'cancelled')
           AND NOT EXISTS (SELECT 1 FROM run_set_asides aside WHERE aside.run_id = middle.id)`,
      );
      const joined = new Set<string>(existing.map(({ runId }) => runId));
      const followers: { runId: RunId; messageId: string }[] = [];
      for (const runId of input.folded) {
        const row = candidate.get(runId, input.ownerId, input.agentId) as
          | {
              status: string;
              threadId: string | null;
              selection: string | null;
              sourceType: string;
              proof: string;
              turnIndex: number;
              messageId: string;
              started: number;
              folded: number;
            }
          | undefined;
        if (
          !row ||
          row.threadId !== head.threadId ||
          row.status !== "accepted" ||
          row.started === 1 ||
          row.folded === 1 ||
          row.sourceType !== "user_message" ||
          chatAppOfProof(row.proof) !== chatAppOfProof(head.proof) ||
          (row.selection !== head.selection && !input.meantForIt) ||
          row.turnIndex <= head.turnIndex ||
          (!input.meantForIt &&
            (
              between.all(
                head.threadId,
                input.ownerId,
                input.agentId,
                head.turnIndex,
                row.turnIndex,
              ) as { runId: string }[]
            ).some(({ runId: middle }) => !joined.has(middle)))
        )
          return { ...about, head: state, folded: [] };
        joined.add(runId);
        followers.push({ runId, messageId: row.messageId });
      }
      let position = existing.length;
      for (const { runId, messageId } of followers) {
        position += 1;
        this.database
          .prepare(
            "UPDATE runs SET status = 'completed', revision = revision + 1, updated_at = ? WHERE id = ? AND status = 'accepted'",
          )
          .run(input.now, runId);
        this.database
          .prepare("UPDATE turns SET committed_at = ? WHERE run_id = ? AND committed_at IS NULL")
          .run(input.now, runId);
        this.database
          .prepare(
            `INSERT INTO run_message_folds (
              owner_id, agent_id, run_id, folded_run_id, message_id, position, folded_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(input.ownerId, input.agentId, headRunId, runId, messageId, position, input.now);
      }
      const added = new Set<string>(followers.map(({ runId }) => runId));
      return {
        ...about,
        head: state,
        folded: this.readFoldedOwnerMessages(input.ownerId, input.agentId, headRunId).filter(
          ({ runId }) => added.has(runId),
        ),
      };
    });
    return transaction.immediate();
  }

  keepStoppedAnswerInTransaction(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly runId: RunId;
    readonly contentRef: string;
    readonly committedAt: string;
  }): void {
    const owned = this.database
      .prepare(
        `SELECT u.id AS turnId, u.thread_id AS threadId FROM turns u
          JOIN runs r ON r.id = u.run_id AND r.thread_id = u.thread_id
            AND r.owner_id = u.owner_id AND r.agent_id = u.agent_id
          JOIN thread_messages m ON m.turn_id = u.id AND m.run_id = u.run_id
            AND m.thread_id = u.thread_id AND m.role IN ('owner', 'system')
            AND m.message_status = 'committed'
          WHERE u.run_id = ? AND u.owner_id = ? AND u.agent_id = ? AND u.committed_at IS NULL
          LIMIT 1`,
      )
      .get(input.runId, input.ownerId, input.agentId) as
      | { turnId: string; threadId: string }
      | undefined;
    if (!owned) return;
    const answered = this.database
      .prepare("SELECT 1 FROM thread_messages WHERE run_id = ? AND role = 'agent' LIMIT 1")
      .get(input.runId);
    if (answered) return;
    const payload = this.database
      .prepare(
        `SELECT classification, content_type FROM payloads
          WHERE ref = ? AND owner_id = ? AND agent_id = ? AND lifecycle_state = 'active'`,
      )
      .get(input.contentRef, input.ownerId, input.agentId) as
      | { classification: string; content_type: string }
      | undefined;
    if (!payload || payload.content_type !== "text/plain")
      this.fail("PORT_INVALID_OPERATION", "Stopped answer Payload is outside the active scope");
    const threadId = owned.threadId as ThreadId;
    const current = this.read(input.ownerId, input.agentId, threadId);
    if (!current || current.status !== "active" || !payload) return;
    const sequence = current.messageWatermark + 1;
    const messageId = `stopped:${createHash("sha256")
      .update(JSON.stringify([input.ownerId, input.agentId, input.runId]))
      .digest("hex")}`;
    this.database
      .prepare(
        `INSERT INTO thread_messages (
          id, owner_id, agent_id, thread_id, revision, sequence, role,
          content_ref, classification, committed_at, turn_id, run_id, message_status, internal
        ) VALUES (?, ?, ?, ?, 1, ?, 'agent', ?, ?, ?, ?, ?, 'partial', ?)`,
      )
      .run(
        messageId,
        input.ownerId,
        input.agentId,
        threadId,
        sequence,
        input.contentRef,
        payload.classification,
        input.committedAt,
        owned.turnId,
        input.runId,
        this.runStartedInternally(input.ownerId, input.agentId, input.runId) ? 1 : 0,
      );
    placeAnswer(this.database, { ...input, messageId, written: true });
    const changed = this.database
      .prepare(
        "UPDATE threads SET revision = ?, message_watermark = ?, updated_at = ? WHERE id = ? AND revision = ?",
      )
      .run(current.revision + 1, sequence, input.committedAt, threadId, current.revision);
    if (changed.changes !== 1) this.fail("PORT_CONFLICT", "Stopped answer Thread revision moved");
  }

  commitAssistantMessage(
    input: CommitAssistantMessageInput,
    options: { readonly keepRunOpen?: boolean; readonly unshown?: boolean } = {},
  ) {
    this.assertDiskHeadroom();
    const transaction = this.database.transaction(() => {
      const replay = this.replay(
        input.ownerId,
        input.agentId,
        input.idempotencyKey,
        "thread.message.commit_assistant",
        input.semanticFingerprint,
      );
      if (replay) {
        const thread = this.read(input.ownerId, input.agentId, replay.threadId);
        const message = this.readMessage(
          input.ownerId,
          input.agentId,
          input.threadId,
          input.messageId,
        );
        if (!thread || !message) this.fail("PORT_NOT_FOUND", "Replayed assistant state is missing");
        return { thread, message, receipt: replay };
      }
      this.assertAuthority(input.ownerId, input.agentId, input.authority);
      this.assertPayload(input.ownerId, input.agentId, input.contentRef);
      this.assertPayload(input.ownerId, input.agentId, input.resultRef);
      const current = this.read(input.ownerId, input.agentId, input.threadId);
      if (
        !current ||
        current.status !== "active" ||
        current.revision !== input.expectedThreadRevision
      ) {
        this.fail("PORT_CONFLICT", "Thread is not active at the expected revision");
      }
      const run = this.database
        .prepare(
          `SELECT status FROM runs WHERE id = ? AND owner_id = ? AND agent_id = ? AND thread_id = ?`,
        )
        .get(input.runId, input.ownerId, input.agentId, input.threadId) as
        | { status: string }
        | undefined;
      const turn = this.database
        .prepare("SELECT 1 FROM turns WHERE id = ? AND run_id = ? AND thread_id = ?")
        .get(input.turnId, input.runId, input.threadId);
      if (!run || !turn || ["completed", "failed", "cancelled"].includes(run.status)) {
        this.fail("PORT_INVALID_OPERATION", "Assistant commit requires an active Run and Turn");
      }
      if (options.keepRunOpen && run?.status !== "running") {
        this.fail("PORT_INVALID_OPERATION", "Only a running Run can keep running after its answer");
      }
      const sequence = current.messageWatermark + 1;
      this.database
        .prepare(
          `INSERT INTO thread_messages (
            id, owner_id, agent_id, thread_id, revision, sequence, role,
            content_ref, classification, committed_at, turn_id, run_id, message_status, internal
          ) VALUES (?, ?, ?, ?, 1, ?, 'agent', ?, ?, ?, ?, ?, 'committed', ?)`,
        )
        .run(
          input.messageId,
          input.ownerId,
          input.agentId,
          input.threadId,
          sequence,
          input.contentRef,
          input.dataClassification,
          input.committedAt,
          input.turnId,
          input.runId,
          options.unshown || this.runStartedInternally(input.ownerId, input.agentId, input.runId)
            ? 1
            : 0,
        );
      placeAnswer(this.database, { ...input, written: true });
      this.database
        .prepare("UPDATE turns SET committed_at = ? WHERE id = ?")
        .run(input.committedAt, input.turnId);
      this.database
        .prepare(
          options.keepRunOpen
            ? "UPDATE runs SET revision = revision + 1, updated_at = ? WHERE id = ?"
            : "UPDATE runs SET status = 'completed', revision = revision + 1, updated_at = ? WHERE id = ?",
        )
        .run(input.committedAt, input.runId);
      const nextRevision = current.revision + 1;
      this.database
        .prepare(
          "UPDATE threads SET revision = ?, message_watermark = ?, updated_at = ? WHERE id = ? AND revision = ?",
        )
        .run(nextRevision, sequence, input.committedAt, input.threadId, current.revision);
      const receipt = this.writeReceipt({
        ownerId: input.ownerId,
        agentId: input.agentId,
        idempotencyKey: input.idempotencyKey,
        commandType: "thread.message.commit_assistant",
        semanticFingerprint: input.semanticFingerprint,
        threadId: input.threadId,
        threadRevision: nextRevision,
        resultRef: input.resultRef,
        committedAt: input.committedAt,
        authority: input.authority,
      });
      const thread = this.read(input.ownerId, input.agentId, input.threadId);
      const message = this.readMessage(
        input.ownerId,
        input.agentId,
        input.threadId,
        input.messageId,
      );
      if (!thread || !message) this.fail("PORT_NOT_FOUND", "Committed assistant state is missing");
      return { thread, message, receipt };
    });
    return transaction.immediate();
  }

  private fork(input: ForkThreadInput) {
    this.assertDiskHeadroom();
    const transaction = this.database.transaction(() => {
      const replay = this.replay(
        input.ownerId,
        input.agentId,
        input.idempotencyKey,
        "thread.fork",
        input.semanticFingerprint,
      );
      if (replay) {
        const thread = this.read(input.ownerId, input.agentId, replay.threadId);
        if (!thread) this.fail("PORT_NOT_FOUND", "Replayed Fork state is missing");
        return { thread, receipt: replay };
      }
      this.assertAuthority(input.ownerId, input.agentId, input.authority);
      this.assertPayload(input.ownerId, input.agentId, input.resultRef);
      for (const summaryRef of input.summaryRefs)
        this.assertPayload(input.ownerId, input.agentId, summaryRef);
      const source = this.read(input.ownerId, input.agentId, input.sourceThreadId);
      const sourceTurn = this.database
        .prepare(
          `SELECT committed_at AS committedAt FROM turns
          WHERE id = ? AND thread_id = ? AND owner_id = ? AND agent_id = ?`,
        )
        .get(input.sourceTurnId, input.sourceThreadId, input.ownerId, input.agentId) as
        | { committedAt: string | null }
        | undefined;
      if (
        !source ||
        source.status === "deleted_verified" ||
        source.messageWatermark < input.sourceWatermark ||
        !sourceTurn?.committedAt
      ) {
        this.fail("PORT_INVALID_OPERATION", "Fork source is not a committed snapshot");
      }
      this.insertThread(input.targetThread);
      this.database
        .prepare(
          `INSERT INTO thread_fork_lineage (
            thread_id, owner_id, agent_id, source_thread_id, source_turn_id,
            source_thread_marker, source_turn_marker, source_watermark,
            summary_refs_json, policy_refs_json, source_content_available, forked_at, runtime_history_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          input.targetThread.id,
          input.ownerId,
          input.agentId,
          input.sourceThreadId,
          input.sourceTurnId,
          input.sourceThreadId,
          input.sourceTurnId,
          input.sourceWatermark,
          JSON.stringify(input.summaryRefs),
          JSON.stringify(input.policyRefs),
          input.targetThread.createdAt,
          JSON.stringify(
            this.readNativeHistory(
              input.ownerId,
              input.agentId,
              source,
              input.sourceWatermark,
              new Set(),
            ) ?? null,
          ),
        );
      const receipt = this.writeReceipt({
        ownerId: input.ownerId,
        agentId: input.agentId,
        idempotencyKey: input.idempotencyKey,
        commandType: "thread.fork",
        semanticFingerprint: input.semanticFingerprint,
        threadId: input.targetThread.id,
        threadRevision: input.targetThread.revision,
        resultRef: input.resultRef,
        committedAt: input.targetThread.createdAt,
        authority: input.authority,
      });
      const thread = this.read(input.ownerId, input.agentId, input.targetThread.id);
      if (!thread) this.fail("PORT_NOT_FOUND", "Fork target state is missing");
      return { thread, receipt };
    });
    return transaction.immediate();
  }

  private assertLimit(limit: number): void {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
      this.fail("PORT_INVALID_OPERATION", "Thread query limit must be between 1 and 1000");
    }
  }

  private lifecyclePredicate(
    statuses: readonly ProductThread["status"][],
    tableAlias = "",
  ): string {
    if (statuses.length === 0 || new Set(statuses).size !== statuses.length) {
      this.fail("PORT_INVALID_OPERATION", "Thread lifecycle filter must be non-empty and unique");
    }
    const column = (name: string) => `${tableAlias ? `${tableAlias}.` : ""}${name}`;
    return `(${statuses
      .map((status) => {
        switch (status) {
          case "active":
            return `(${column("status")} = 'open' AND ${column("archived_at")} IS NULL)`;
          case "archived":
            return `(${column("status")} = 'open' AND ${column("archived_at")} IS NOT NULL)`;
          case "trashed":
          case "deletion_pending":
          case "deleted_verified":
            return `${column("status")} = '${status}'`;
          default:
            return this.fail("PORT_INVALID_OPERATION", "Thread lifecycle filter is invalid");
        }
      })
      .join(" OR ")})`;
  }

  private list(query: ThreadListQuery): readonly ProductThread[] {
    this.assertLimit(query.limit);
    const lifecycle = this.lifecyclePredicate(query.statuses);
    const cursor =
      query.afterThreadId === null
        ? undefined
        : this.read(query.ownerId, query.agentId, query.afterThreadId);
    if (query.afterThreadId !== null && !cursor) {
      this.fail("PORT_NOT_FOUND", `Thread list cursor ${query.afterThreadId} is unavailable`, {
        cursor: query.afterThreadId,
      });
    }
    const conditions = ["owner_id = ?", "agent_id = ?", "origin = 'owner'", lifecycle];
    const parameters: unknown[] = [query.ownerId, query.agentId];
    if (query.pinnedOnly) conditions.push("pin_order IS NOT NULL");
    if (cursor?.pinOrder !== null && cursor?.pinOrder !== undefined) {
      conditions.push(
        `((pin_order IS NOT NULL AND (
          pin_order > ? OR (pin_order = ? AND (
            updated_at < ? OR (updated_at = ? AND id > ?)
          ))
        ))${query.pinnedOnly ? "" : " OR pin_order IS NULL"})`,
      );
      parameters.push(
        cursor.pinOrder,
        cursor.pinOrder,
        cursor.updatedAt,
        cursor.updatedAt,
        cursor.id,
      );
    } else if (cursor) {
      conditions.push(
        `pin_order IS NULL AND (
          updated_at < ? OR (updated_at = ? AND id > ?)
        )`,
      );
      parameters.push(cursor.updatedAt, cursor.updatedAt, cursor.id);
    }
    const rows = this.database
      .prepare(
        `${THREAD_SELECT} WHERE ${conditions.join(" AND ")} ORDER BY
          CASE WHEN pin_order IS NULL THEN 1 ELSE 0 END, pin_order, updated_at DESC, id
          LIMIT ?`,
      )
      .all(...parameters, query.limit) as ThreadRow[];
    return rows.map((row) => this.fromThreadRow(row));
  }

  private readDetailSnapshot(query: ThreadDetailSnapshotQuery): ThreadDetailSnapshot | undefined {
    return this.database
      .transaction(() => {
        const thread = this.read(query.ownerId, query.agentId, query.threadId);
        if (!thread || thread.status === "deleted_verified") return undefined;
        const messages = this.listMessages(
          query.ownerId,
          query.agentId,
          query.threadId,
          query.afterSequence,
          query.limit,
          "transcript",
        );
        const last = messages.at(-1);
        const more =
          last !== undefined &&
          messages.length === query.limit &&
          last.sequence < thread.messageWatermark;
        const before = this.committedThrough(query.threadId, query.afterSequence);
        const said = messages.flatMap(({ runId }) => (runId ? [runId] : []));
        return {
          thread,
          messages,
          saidInMainChat: this.listSaidInMainChat(
            query,
            messages.length === query.limit ? (messages.at(-1)?.sequence ?? null) : null,
          ),
          runs: this.listRuns(query.ownerId, query.agentId, query.threadId, {
            which: `${SHOWN_IN_CHAT_SQL} AND NOT ${isMakerSql("r.thread_id")} AND ${spokenToOwnerSql("r.thread_id", "r.id")}`,
            ...(more
              ? { only: { runIds: said, started: { after: before, through: last.committedAt } } }
              : query.runs === "page" && before
                ? { only: { runIds: said, changedSince: before, unfinished: true as const } }
                : {}),
          }),
        };
      })
      .deferred();
  }

  private committedThrough(threadId: ThreadId, sequence: number): string | null {
    return (
      (this.database
        .prepare(
          `SELECT committed_at FROM thread_messages WHERE thread_id = ? AND sequence <= ?
            ORDER BY sequence DESC LIMIT 1`,
        )
        .pluck()
        .get(threadId, sequence) as string | undefined) ?? null
    );
  }

  private listSaidInMainChat(
    { ownerId, agentId, threadId, afterSequence }: ThreadDetailSnapshotQuery,
    through: number | null,
  ): readonly ProductThreadMessage[] {
    const rows = this.database
      .prepare(SAID_IN_MAIN_CHAT_SQL)
      .all({ ownerId, agentId, threadId, afterSequence, through }) as (MessageRow & {
      readonly place: number;
    })[];
    return rows.map(({ place, ...row }) => ({
      ...this.messageFromRow(row),
      sequence: place,
      turnId: null,
      runId: null,
    }));
  }

  private listMessages(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
    afterSequence: number,
    limit: number,
    shown: "committed" | "transcript" = "committed",
  ): readonly ProductThreadMessage[] {
    this.assertLimit(limit);
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0) {
      this.fail("PORT_INVALID_OPERATION", "Thread message cursor is invalid");
    }
    if (!this.hasReadableMessages(ownerId, agentId, threadId)) return [];
    return (
      this.database
        .prepare(
          `${MESSAGE_SELECT} WHERE owner_id = ? AND agent_id = ? AND thread_id = ?
            AND sequence > ? AND ${shown === "transcript" ? "message_status IN ('committed', 'partial')" : "message_status = 'committed'"}
            AND internal = 0
            ${shown === "transcript" ? TALK_ONLY_SQL : ""}
            ORDER BY sequence LIMIT ?`,
        )
        .all(ownerId, agentId, threadId, afterSequence, limit) as MessageRow[]
    ).map((row) => this.messageFromRow(row));
  }

  private listMessageSpans(
    query: ThreadMessageSpansQuery,
  ): readonly (readonly ProductThreadMessage[])[] {
    if (!Array.isArray(query.spans) || query.spans.length > MAXIMUM_MESSAGE_SPANS)
      this.fail("PORT_INVALID_OPERATION", "Thread message spans are invalid");
    const readable = new Map<ThreadId, boolean>();
    const statement = this.database.prepare(
      `${MESSAGE_SELECT} WHERE owner_id = ? AND agent_id = ? AND thread_id = ?
        AND sequence > ? AND message_status = 'committed' AND internal = 0
        ORDER BY sequence LIMIT ?`,
    );
    return query.spans.map(({ threadId, afterSequence, limit }) => {
      this.assertLimit(limit);
      if (!Number.isSafeInteger(afterSequence) || afterSequence < 0)
        this.fail("PORT_INVALID_OPERATION", "Thread message cursor is invalid");
      const open =
        readable.get(threadId) ?? this.hasReadableMessages(query.ownerId, query.agentId, threadId);
      readable.set(threadId, open);
      if (!open) return [];
      return (
        statement.all(query.ownerId, query.agentId, threadId, afterSequence, limit) as MessageRow[]
      ).map((row) => this.messageFromRow(row));
    });
  }

  private hasReadableMessages(ownerId: OwnerId, agentId: AgentId, threadId: ThreadId): boolean {
    const thread = this.read(ownerId, agentId, threadId);
    return (
      thread !== undefined &&
      !["trashed", "deletion_pending", "deleted_verified"].includes(thread.status)
    );
  }

  private readRunExecutionSource(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly runId: RunId;
  }): RunExecutionSource | undefined {
    const row = this.database
      .prepare(`
      SELECT r.owner_id AS ownerId, r.agent_id AS agentId, r.id AS runId,
        r.session_id AS sessionId, r.thread_id AS threadId, r.trigger_id AS triggerId,
        t.source_type AS sourceType, t.source_id AS sourceId, t.payload_ref AS payloadRef,
        p.classification AS dataClassification, t.occurred_at AS occurredAt, r.model_selection_json AS modelSelectionJson,
        t.source_proof_ref AS sourceProofRef,
        again.retry_of_run_id AS retryOf, again.message_id AS retriedMessageId,
        again.moved_to AS movedTo, ${ASKED_OF_JOB_SQL} AS movedAskedRef
      FROM runs r
      LEFT JOIN run_retries again ON again.run_id = r.id
      JOIN triggers t ON t.id = r.trigger_id AND t.owner_id = r.owner_id
        AND t.agent_id = r.agent_id AND t.thread_id IS r.thread_id
      JOIN payloads p ON p.ref = t.payload_ref AND p.owner_id = r.owner_id
        AND p.agent_id = r.agent_id AND p.lifecycle_state = 'active'
      WHERE r.id = ? AND r.owner_id = ? AND r.agent_id = ?
        AND (r.thread_id IS NULL OR EXISTS (
          SELECT 1 FROM threads th WHERE th.id = r.thread_id
            AND th.owner_id = r.owner_id AND th.agent_id = r.agent_id
            AND th.status = 'open' AND th.archived_at IS NULL
        ))
        AND (t.source_type != 'user_message' OR EXISTS (
          SELECT 1 FROM thread_messages m WHERE m.id = t.source_id
            AND m.owner_id = r.owner_id AND m.agent_id = r.agent_id
            AND m.thread_id = r.thread_id AND m.run_id = r.id
            AND m.content_ref = t.payload_ref AND m.role = 'owner'
            AND m.message_status = 'committed'
        ))
    `)
      .get(input.runId, input.ownerId, input.agentId) as
      | (Omit<
          RunExecutionSource,
          "viaPhoneVoice" | "viaTalk" | "viaCall" | "chatApp" | "retryOf"
        > & {
          modelSelectionJson: string | null;
          sourceProofRef: string;
          retryOf: RunId | null;
          retriedMessageId: MessageId | null;
          movedTo: "own" | "job_done" | null;
          movedAskedRef: PayloadRef | null;
        })
      | undefined;
    if (!row) return undefined;
    const {
      modelSelectionJson,
      sourceProofRef,
      retryOf,
      retriedMessageId,
      movedTo,
      movedAskedRef,
      ...source
    } = row;
    return {
      ...source,
      ...spokenThrough(sourceProofRef),
      ...(retryOf && retriedMessageId
        ? {
            retryOf: {
              runId: retryOf,
              messageId: retriedMessageId,
              ...(movedTo ? { moved: { to: movedTo, askedRef: movedAskedRef } } : {}),
            },
          }
        : {}),
      ...(modelSelectionJson ? { modelSelection: JSON.parse(modelSelectionJson) } : {}),
    };
  }

  private readContextSnapshot(
    query: ThreadContextSnapshotQuery,
  ): ThreadContextSnapshot | undefined {
    this.assertLimit(query.limit);
    if (!Number.isSafeInteger(query.afterSequence) || query.afterSequence < 0) {
      this.fail("PORT_INVALID_OPERATION", "Thread context snapshot cursor is invalid");
    }
    const transaction = this.database.transaction(() => {
      const thread = this.read(query.ownerId, query.agentId, query.threadId);
      const run = this.database
        .prepare(
          `SELECT trigger_id AS triggerId FROM runs
           WHERE id = ? AND owner_id = ? AND agent_id = ? AND thread_id = ?`,
        )
        .get(query.runId, query.ownerId, query.agentId, query.threadId) as
        | { readonly triggerId: string }
        | undefined;
      if (!thread || thread.status !== "active" || !run) return undefined;
      const trigger = this.database
        .prepare(
          `SELECT source_type AS sourceType, source_id AS sourceId, occurred_at AS occurredAt
           FROM triggers
           WHERE id = ? AND owner_id = ? AND agent_id = ? AND thread_id = ?`,
        )
        .get(run.triggerId, query.ownerId, query.agentId, query.threadId) as
        | { readonly sourceType: string; readonly sourceId: string; readonly occurredAt: string }
        | undefined;
      if (!trigger) return undefined;
      const sourceMessage =
        trigger.sourceType === "user_message" ||
        trigger.sourceType === "external_event" ||
        trigger.sourceType === "schedule"
          ? (this.database
              .prepare(
                `SELECT sequence FROM thread_messages
                 WHERE id = ? AND owner_id = ? AND agent_id = ? AND thread_id = ?
                   AND message_status = 'committed'`,
              )
              .get(trigger.sourceId, query.ownerId, query.agentId, query.threadId) as
              | { readonly sequence: number }
              | undefined)
          : undefined;
      if (trigger.sourceType === "user_message" && !sourceMessage) {
        this.fail(
          "PORT_INVALID_OPERATION",
          "A user-message Run trigger must resolve to its committed Thread message",
          { runId: query.runId, sourceId: trigger.sourceId },
        );
      }
      const causalPredicate = sourceMessage ? "sequence < ?" : "committed_at < ?";
      const causalValue = sourceMessage?.sequence ?? trigger.occurredAt;
      const watermark = this.database
        .prepare(
          `SELECT COALESCE(MAX(sequence), 0) AS sourceWatermark FROM thread_messages
           WHERE owner_id = ? AND agent_id = ? AND thread_id = ?
             AND message_status = 'committed' AND ${causalPredicate}`,
        )
        .get(query.ownerId, query.agentId, query.threadId, causalValue) as
        | { readonly sourceWatermark: number | null }
        | undefined;
      if (!watermark) return undefined;
      const messages = this.database
        .prepare(
          `${MESSAGE_SELECT} WHERE owner_id = ? AND agent_id = ? AND thread_id = ?
            AND sequence > ? AND message_status = 'committed' AND ${causalPredicate}
            ORDER BY sequence DESC LIMIT ?`,
        )
        .all(
          query.ownerId,
          query.agentId,
          query.threadId,
          query.afterSequence,
          causalValue,
          query.limit,
        )
        .map((row) => this.messageFromRow(row as MessageRow))
        .reverse();
      const readRunState = this.database.prepare(
        "SELECT id AS runId, status FROM runs WHERE id = ? AND owner_id = ? AND agent_id = ?",
      );
      const runStates = [...new Set(messages.flatMap(({ runId }) => (runId ? [runId] : [])))].map(
        (runId) => {
          const state = readRunState.get(runId, query.ownerId, query.agentId) as
            | ProductContextRunState
            | undefined;
          if (!state)
            this.fail("PORT_INVALID_OPERATION", "Historical message Run is unavailable", { runId });
          return state;
        },
      );
      const runtimeHistory = this.readNativeHistory(
        query.ownerId,
        query.agentId,
        thread,
        watermark.sourceWatermark ?? 0,
        new Set(),
      );
      return {
        thread,
        messages,
        runStates,
        ...(runtimeHistory ? { runtimeHistory } : {}),
        sourceWatermark: watermark.sourceWatermark,
        ...this.readSetAsides(
          query,
          messages,
          runtimeHistory?.runState.runId ?? null,
          watermark.sourceWatermark ?? 0,
        ),
      };
    });
    return transaction.immediate();
  }

  private readSetAsides(
    query: ThreadContextSnapshotQuery,
    messages: readonly ProductThreadMessage[],
    baseRunId: RunId | null,
    watermark: number,
  ): Pick<ThreadContextSnapshot, "setAsides" | "lateResults"> {
    const base = (
      baseRunId === null
        ? undefined
        : this.database
            .prepare(
              `SELECT turn.turn_index AS turnIndex, r.created_at AS createdAt
              FROM turns turn JOIN runs r ON r.id = turn.run_id WHERE turn.run_id = ?`,
            )
            .get(baseRunId)
    ) as { turnIndex: number; createdAt: string } | undefined;
    const rows = this.database
      .prepare(
        `SELECT r.id AS runId, r.status AS status, r.updated_at AS updatedAt,
          aside.after_sequence AS afterSequence,
          EXISTS (
            SELECT 1 FROM thread_messages answer WHERE answer.run_id = r.id
              AND answer.role = 'agent' AND answer.sequence > ?
          ) AS answeredSince,
          asked.id AS messageId, asked.content_ref AS contentRef,
          asked.classification AS dataClassification
        FROM run_set_asides aside JOIN runs r ON r.id = aside.run_id
        LEFT JOIN thread_messages asked ON asked.id = COALESCE(
          (SELECT fold.message_id FROM run_message_folds fold WHERE fold.run_id = r.id
            ORDER BY fold.position DESC LIMIT 1),
          (SELECT again.message_id FROM run_retries again WHERE again.run_id = r.id),
          (SELECT own.source_id FROM triggers own
            WHERE own.id = r.trigger_id AND own.source_type = 'user_message')
        )
        WHERE aside.owner_id = ? AND aside.agent_id = ? AND aside.thread_id = ?
          AND aside.reason <> 'background_command' AND r.id <> ?
        ORDER BY aside.set_aside_at, r.created_at, r.id`,
      )
      .all(watermark, query.ownerId, query.agentId, query.threadId, query.runId) as {
      runId: RunId;
      status: ProductContextRunState["status"];
      updatedAt: string;
      afterSequence: number;
      answeredSince: number;
      messageId: MessageId | null;
      contentRef: PayloadRef | null;
      dataClassification: RecordedClassification | null;
    }[];
    const asides = new Map(
      rows.map((row) => [
        row.runId as string,
        {
          ...row,
          question:
            row.messageId !== null && row.contentRef !== null && row.dataClassification !== null
              ? Object.freeze({
                  messageId: row.messageId,
                  contentRef: row.contentRef,
                  dataClassification: storedClassification(row.dataClassification),
                })
              : null,
        },
      ]),
    );
    return {
      setAsides: Object.freeze(
        [...asides.values()].flatMap(({ runId, status, updatedAt, answeredSince, question }) =>
          answeredSince === 1 ||
          !["completed", "failed", "cancelled"].includes(status) ||
          (status === "failed" && (base === undefined || updatedAt > base.createdAt))
            ? [Object.freeze({ runState: { runId, status }, question })]
            : [],
        ),
      ),
      lateResults: Object.freeze(
        messages.flatMap((message) => {
          if (message.id.startsWith(PROJECT_MESSAGE_PREFIX))
            return message.sequence > (base?.turnIndex ?? 0)
              ? [
                  Object.freeze({
                    messageId: message.id,
                    question: this.readProjectQuestion(message.runId),
                  }),
                ]
              : [];
          const aside = message.runId === null ? undefined : asides.get(message.runId);
          return aside !== undefined &&
            message.role === "agent" &&
            message.sequence > Math.max(aside.afterSequence, base?.turnIndex ?? 0)
            ? [Object.freeze({ messageId: message.id, question: aside.question })]
            : [];
        }),
      ),
    };
  }

  private readProjectQuestion(
    runId: string | null,
  ): ThreadContextSnapshot["lateResults"][number]["question"] {
    const row = this.database
      .prepare(
        `SELECT m.id AS messageId, m.content_ref AS contentRef,
                m.classification AS dataClassification
         FROM project_words w JOIN thread_messages m ON m.id = w.message_id
         WHERE w.said_run_id = ? ORDER BY m.sequence DESC LIMIT 1`,
      )
      .get(runId) as
      | { messageId: MessageId; contentRef: PayloadRef; dataClassification: RecordedClassification }
      | undefined;
    return row
      ? Object.freeze({ ...row, dataClassification: storedClassification(row.dataClassification) })
      : null;
  }

  private readNativeHistory(
    ownerId: OwnerId,
    agentId: AgentId,
    thread: ProductThread,
    watermark: number,
    visited: Set<string>,
  ): ThreadContextSnapshot["runtimeHistory"] {
    if (visited.has(thread.id))
      this.fail("PORT_INVALID_OPERATION", "Thread lineage contains a cycle");
    visited.add(thread.id);
    const newest = this.readNewestHead(ownerId, agentId, thread.id, watermark);
    if (newest) return newest.history;
    if (thread.lineage?.sourceContentAvailable) {
      const parent = this.read(ownerId, agentId, thread.lineage.sourceThreadId);
      if (parent && (parent.status === "active" || parent.status === "archived")) {
        const pinned = this.database
          .prepare(`SELECT runtime_history_json AS json FROM thread_fork_lineage
          WHERE thread_id = ? AND owner_id = ? AND agent_id = ?`)
          .get(thread.id, ownerId, agentId) as { json: string | null } | undefined;
        if (pinned?.json) return JSON.parse(pinned.json) as ThreadContextSnapshot["runtimeHistory"];
      }
    }
    return undefined;
  }

  private readIdleHead(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
  ): ThreadContextSnapshot["runtimeHistory"] {
    const newest = this.readNewestHead(ownerId, agentId, threadId, Number.MAX_SAFE_INTEGER);
    return newest?.stopped ? undefined : newest?.history;
  }

  private readHistoryBefore(
    ownerId: OwnerId,
    agentId: AgentId,
    runId: RunId,
  ): ThreadContextSnapshot["runtimeHistory"] {
    const turn = this.database
      .prepare(
        `SELECT thread_id AS threadId, turn_index AS turnIndex FROM turns
        WHERE owner_id = ? AND agent_id = ? AND run_id = ?`,
      )
      .get(ownerId, agentId, runId) as { threadId: ThreadId; turnIndex: number } | undefined;
    const thread = turn && this.read(ownerId, agentId, turn.threadId);
    if (!turn || !thread) return undefined;
    return this.readNativeHistory(ownerId, agentId, thread, turn.turnIndex - 1, new Set());
  }

  private readNewestHead(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
    watermark: number,
  ):
    | {
        readonly history: NonNullable<ThreadContextSnapshot["runtimeHistory"]>;
        readonly stopped: boolean;
      }
    | undefined {
    const row = this.database
      .prepare(
        `SELECT turn.run_id AS runId, r.status AS status,
          aside.run_id IS NOT NULL AND aside.reason <> 'background_command' AS stopped,
          CASE WHEN aside.reason <> 'background_command'
            THEN aside.history_segment_id ELSE head.segment_id END AS segmentId,
          CASE WHEN aside.reason <> 'background_command'
            THEN aside.history_length ELSE head.length END AS length,
          CASE WHEN aside.reason <> 'background_command'
            THEN aside.history_classification ELSE head.classification END AS dataClassification
        FROM turns turn
        JOIN runs r ON r.id = turn.run_id
        JOIN conversation_heads head ON head.owner_id = turn.owner_id
          AND head.agent_id = turn.agent_id AND head.run_id = turn.run_id
        LEFT JOIN run_set_asides aside ON aside.run_id = turn.run_id
        WHERE turn.owner_id = ? AND turn.agent_id = ? AND turn.thread_id = ?
          AND turn.turn_index <= ?
          AND (aside.run_id IS NULL OR aside.reason = 'background_command'
            OR aside.history_segment_id IS NOT NULL)
        ORDER BY turn.turn_index DESC LIMIT 1`,
      )
      .get(ownerId, agentId, threadId, watermark) as
      | {
          runId: RunId;
          status: ProductContextRunState["status"];
          stopped: number;
          segmentId: string;
          length: number;
          dataClassification: RecordedClassification;
        }
      | undefined;
    if (!row) return undefined;
    return {
      history: {
        reference: {
          runId: row.runId,
          segmentId: row.segmentId,
          length: row.length,
          dataClassification: storedClassification(row.dataClassification),
        },
        runState: { runId: row.runId, status: row.status },
      },
      stopped: row.stopped === 1,
    };
  }

  private readCommittedMessagesByIds(
    query: ThreadCommittedMessagesByIdsQuery,
  ): readonly ProductThreadMessage[] {
    if (query.messageIds.length === 0 || query.messageIds.length > 1000) {
      this.fail(
        "PORT_INVALID_OPERATION",
        "Thread message selection must contain between 1 and 1000 IDs",
      );
    }
    if (new Set(query.messageIds).size !== query.messageIds.length) {
      this.fail("PORT_INVALID_OPERATION", "Thread message selection contains duplicate IDs");
    }
    const transaction = this.database.transaction(() => {
      const thread = this.read(query.ownerId, query.agentId, query.threadId);
      if (!thread || thread.status !== "active") return [];
      const rows = this.database
        .prepare(
          `${MESSAGE_SELECT} WHERE owner_id = ? AND agent_id = ? AND thread_id = ?
            AND message_status = 'committed' AND id IN (${query.messageIds.map(() => "?").join(",")})`,
        )
        .all(query.ownerId, query.agentId, query.threadId, ...query.messageIds) as MessageRow[];
      const byId = new Map(rows.map((row) => [row.id, this.messageFromRow(row)]));
      return query.messageIds.flatMap((messageId) => {
        const message = byId.get(messageId);
        return message ? [message] : [];
      });
    });
    return transaction.immediate();
  }

  private listRunAnswers(query: ThreadRunAnswersQuery): readonly ProductThreadMessage[] {
    if (query.runIds.length === 0 || query.runIds.length > 1000)
      this.fail("PORT_INVALID_OPERATION", "Run selection must contain between 1 and 1000 IDs");
    return (
      this.database
        .prepare(
          `${MESSAGE_SELECT} WHERE owner_id = ? AND agent_id = ? AND thread_id = ?
            AND role IN ('agent', 'system') AND message_status = 'committed' AND internal = 0
            AND run_id IN (${query.runIds.map(() => "?").join(",")})
            ORDER BY sequence`,
        )
        .all(query.ownerId, query.agentId, query.threadId, ...query.runIds) as MessageRow[]
    ).map((row) => this.messageFromRow(row));
  }

  private listRuns(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
    { which = SHOWN_IN_CHAT_SQL, only }: { which?: string; only?: ThreadRunSelection } = {},
  ): readonly ThreadRunSummaryRecord[] {
    const chosen = {
      ownerId,
      agentId,
      threadId,
      ...(only?.changedSince === undefined ? {} : { changedSince: only.changedSince }),
      ...(only?.runIds === undefined ? {} : { runIds: JSON.stringify(only.runIds) }),
      ...(only?.started?.after ? { startedAfter: only.started.after } : {}),
      ...(only?.started?.through ? { startedThrough: only.started.through } : {}),
    };
    const rows = this.database
      .prepare(
        `SELECT r.id AS runId, r.revision, r.status, r.created_at AS createdAt,
          r.updated_at AS updatedAt, COUNT(h.task_ref) AS backgroundCount,
          MIN(h.started_at) AS backgroundStartedAt, MAX(h.deadline_at) AS backgroundDeadlineAt,
          EXISTS (SELECT 1 FROM run_set_asides aside WHERE aside.run_id = r.id) AS setAside
        FROM runs r
        LEFT JOIN run_background_holds h ON h.run_id = r.id AND h.owner_id = r.owner_id
          AND h.agent_id = r.agent_id AND h.released_at IS NULL
        WHERE r.owner_id = @ownerId AND r.agent_id = @agentId
          AND ${only ? `+r.thread_id = @threadId AND r.id IN (${chosenRunsSql(only)})` : "r.thread_id = @threadId"}
          AND ${which}
        GROUP BY r.id
        ORDER BY r.created_at, r.id`,
      )
      .all(chosen) as RunSummaryRow[];
    if (rows.length === 0) return [];
    const commands = new Map<string, ThreadRunBackgroundCommand[]>();
    for (const hold of this.database
      .prepare(
        `SELECT run_id AS runId, task_ref AS taskRef, command_ref AS commandRef,
          output_ref AS outputRef, started_at AS startedAt, deadline_at AS deadlineAt,
          released_at AS endedAt, outcome, notice_run_id AS noticeRunId
        FROM run_background_holds
        WHERE owner_id = @ownerId AND agent_id = @agentId AND thread_id = @threadId
          ${only ? "AND run_id IN (SELECT value FROM json_each(@listed))" : ""}
        ORDER BY started_at, task_ref`,
      )
      .all({
        ownerId,
        agentId,
        threadId,
        ...(only ? { listed: JSON.stringify(rows.map(({ runId }) => runId)) } : {}),
      }) as (ThreadRunBackgroundCommand & { runId: string })[]) {
      const { runId, ...command } = hold;
      commands.set(runId, [...(commands.get(runId) ?? []), Object.freeze(command)]);
    }
    return rows.map(({ backgroundCount, backgroundStartedAt, backgroundDeadlineAt, ...row }) =>
      Object.freeze({
        ...row,
        runId: row.runId as RunId,
        setAside: row.setAside === 1,
        backgroundCommands: Object.freeze(commands.get(row.runId) ?? []),
        background:
          backgroundCount > 0 && backgroundStartedAt && backgroundDeadlineAt
            ? Object.freeze({
                count: backgroundCount,
                startedAt: backgroundStartedAt,
                deadlineAt: backgroundDeadlineAt,
              })
            : null,
      }),
    );
  }

  private listGatewayEvents(
    ownerId: OwnerId,
    agentId: AgentId,
    afterCursor: string | null,
    limit: number,
  ): readonly ThreadGatewayEventRecord[] {
    this.assertLimit(limit);
    let afterSequence = 0;
    if (afterCursor !== null) {
      const sequence = this.database
        .prepare(
          `SELECT cursor_sequence FROM thread_gateway_events
          WHERE owner_id = ? AND agent_id = ? AND cursor = ?`,
        )
        .pluck()
        .get(ownerId, agentId, afterCursor) as number | undefined;
      if (sequence === undefined) {
        this.fail("PORT_NOT_FOUND", `Thread Gateway cursor ${afterCursor} is unavailable`, {
          cursor: afterCursor,
        });
      }
      afterSequence = sequence;
    }
    const rows = this.database
      .prepare(
        `SELECT cursor_sequence AS cursorSequence, cursor, event_id AS eventId,
          owner_id AS ownerId, agent_id AS agentId, deployment_id AS deploymentId,
          authority_epoch AS authorityEpoch, fencing_token AS fencingToken,
          thread_id AS threadId,
          thread_revision AS revision, causation_command_id AS causationCommandId,
          event_type AS eventType, payload_ref AS payloadRef, occurred_at AS occurredAt
        FROM thread_gateway_events
        WHERE owner_id = ? AND agent_id = ? AND cursor_sequence > ?
          AND NOT EXISTS (
            SELECT 1 FROM threads AS hidden
            WHERE hidden.id = thread_gateway_events.thread_id AND hidden.origin = 'think'
          )
        ORDER BY cursor_sequence LIMIT ?`,
      )
      .all(ownerId, agentId, afterSequence, limit) as ThreadGatewayEventRow[];
    return rows.map((row) =>
      Object.freeze({
        ...row,
        ownerId: row.ownerId as OwnerId,
        agentId: row.agentId as AgentId,
        authority: {
          deploymentId: row.deploymentId as ProductAuthorityFence["deploymentId"],
          authorityEpoch: row.authorityEpoch,
          fencingToken: row.fencingToken,
        },
        threadId: row.threadId as ThreadId,
      }),
    );
  }

  private hasCommittedTurn(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
    turnId: TurnId,
    atOrBeforeWatermark: number,
  ): boolean {
    if (!Number.isSafeInteger(atOrBeforeWatermark) || atOrBeforeWatermark < 1) return false;
    return Boolean(
      this.database
        .prepare(
          `SELECT 1 FROM thread_messages WHERE owner_id = ? AND agent_id = ?
            AND thread_id = ? AND turn_id = ? AND sequence <= ?
            AND message_status = 'committed' LIMIT 1`,
        )
        .get(ownerId, agentId, threadId, turnId, atOrBeforeWatermark),
    );
  }

  private pendingSearchProjection(
    input: Parameters<ThreadSearchProjectionSourcePort["pending"]>[0],
  ): readonly ThreadSearchProjectionSource[] {
    this.assertLimit(input.limit);
    if (!input.projectionVersion)
      this.fail("PORT_INVALID_OPERATION", "Projection version required");
    return this.database
      .prepare(`
      SELECT 'title' AS kind, t.owner_id AS ownerId, t.agent_id AS agentId, t.id AS threadId,
        t.title_ref AS payloadRef, p.classification AS dataClassification,
        t.title_revision AS titleRevision, NULL AS messageId, NULL AS sequence
      FROM threads t JOIN payloads p ON p.ref=t.title_ref AND p.owner_id=t.owner_id AND p.agent_id=t.agent_id
      WHERE t.owner_id=? AND t.agent_id=? AND t.status='open' AND t.origin='owner' AND p.lifecycle_state='active' AND p.content_type='text/plain'
        AND NOT EXISTS (SELECT 1 FROM thread_title_search_projection s WHERE s.thread_id=t.id AND s.title_revision=t.title_revision AND s.projection_version=?)
      UNION ALL
      SELECT 'message', m.owner_id, m.agent_id, m.thread_id, m.content_ref, m.classification,
        NULL, m.id, m.sequence
      FROM thread_messages m JOIN threads t ON t.id=m.thread_id AND t.owner_id=m.owner_id AND t.agent_id=m.agent_id
        JOIN payloads p ON p.ref=m.content_ref AND p.owner_id=m.owner_id AND p.agent_id=m.agent_id
      WHERE m.owner_id=? AND m.agent_id=? AND t.status='open' AND t.origin='owner' AND m.message_status='committed'
        AND m.internal=0 AND p.lifecycle_state='active' AND p.content_type='text/plain'
        AND NOT EXISTS (SELECT 1 FROM thread_search_projection s WHERE s.thread_id=m.thread_id AND s.message_id=m.id AND s.projection_version=?)
      LIMIT ?`)
      .all(
        input.ownerId,
        input.agentId,
        input.projectionVersion,
        input.ownerId,
        input.agentId,
        input.projectionVersion,
        input.limit,
      ) as ThreadSearchProjectionSource[];
  }

  private projectSearch(input: ThreadSearchProjectionInput): void {
    this.assertDiskHeadroom();
    if (
      input.tokenRefs.length === 0 ||
      new Set(input.tokenRefs).size !== input.tokenRefs.length ||
      input.tokenRefs.some((ref) => !ref || /\s/.test(ref)) ||
      !input.projectionVersion
    ) {
      this.fail(
        "PORT_INVALID_OPERATION",
        "Thread search projection requires opaque unique token refs",
      );
    }
    const message = this.database
      .prepare(
        `SELECT classification AS dataClassification FROM thread_messages
          WHERE id = ? AND thread_id = ? AND owner_id = ?
          AND agent_id = ? AND sequence = ? AND content_ref IS NOT NULL`,
      )
      .get(input.messageId, input.threadId, input.ownerId, input.agentId, input.sequence) as
      | { dataClassification: ProductThreadMessage["dataClassification"] }
      | undefined;
    if (!message) this.fail("PORT_INVALID_OPERATION", "Search projection message is outside scope");
    if (!sameClassification(message.dataClassification, input.dataClassification)) {
      this.fail("PORT_INVALID_OPERATION", "Search projection cannot change message classification");
    }
    const transaction = this.database.transaction(() => {
      this.database
        .prepare(
          "DELETE FROM thread_search_projection WHERE thread_id = ? AND message_id = ? AND projection_version = ?",
        )
        .run(input.threadId, input.messageId, input.projectionVersion);
      const statement = this.database.prepare(
        `INSERT INTO thread_search_projection (
          owner_id, agent_id, thread_id, message_id, sequence, classification,
          token_ref, projection_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const tokenRef of input.tokenRefs) {
        statement.run(
          input.ownerId,
          input.agentId,
          input.threadId,
          input.messageId,
          input.sequence,
          input.dataClassification,
          tokenRef,
          input.projectionVersion,
        );
      }
    });
    transaction.immediate();
  }

  private projectTitleSearch(input: ThreadTitleSearchProjectionInput): void {
    this.assertDiskHeadroom();
    this.assertProjectionTokens(input.tokenRefs, input.projectionVersion);
    const thread = this.read(input.ownerId, input.agentId, input.threadId);
    if (
      !thread ||
      thread.titleRef === null ||
      thread.titleRevision !== input.titleRevision ||
      ["trashed", "deletion_pending", "deleted_verified"].includes(thread.status)
    ) {
      this.fail("PORT_INVALID_OPERATION", "Thread title projection is stale or outside scope");
    }
    const titlePayload = this.database
      .prepare(
        `SELECT classification AS dataClassification FROM payloads
          WHERE ref = ? AND owner_id = ? AND agent_id = ? AND lifecycle_state = 'active'`,
      )
      .get(thread.titleRef, input.ownerId, input.agentId) as
      | { dataClassification: ProductThreadMessage["dataClassification"] }
      | undefined;
    if (
      !titlePayload ||
      !sameClassification(titlePayload.dataClassification, input.dataClassification)
    ) {
      this.fail("PORT_INVALID_OPERATION", "Title projection cannot change Payload classification");
    }
    const transaction = this.database.transaction(() => {
      this.database
        .prepare(
          `DELETE FROM thread_title_search_projection
            WHERE thread_id = ? AND projection_version = ?`,
        )
        .run(input.threadId, input.projectionVersion);
      const statement = this.database.prepare(
        `INSERT INTO thread_title_search_projection (
          owner_id, agent_id, thread_id, title_revision, classification,
          token_ref, projection_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const tokenRef of input.tokenRefs) {
        statement.run(
          input.ownerId,
          input.agentId,
          input.threadId,
          input.titleRevision,
          input.dataClassification,
          tokenRef,
          input.projectionVersion,
        );
      }
    });
    transaction.immediate();
  }

  private assertProjectionTokens(tokenRefs: readonly string[], projectionVersion: string): void {
    if (
      tokenRefs.length === 0 ||
      new Set(tokenRefs).size !== tokenRefs.length ||
      tokenRefs.some((ref) => !ref || /\s/.test(ref)) ||
      !projectionVersion
    ) {
      this.fail("PORT_INVALID_OPERATION", "Search projection requires opaque unique token refs");
    }
  }

  private search(query: ThreadSearchQuery): readonly ProductThread[] {
    this.assertLimit(query.limit);
    if (
      query.tokenRefs.length === 0 ||
      new Set(query.tokenRefs).size !== query.tokenRefs.length ||
      !query.projectionVersion ||
      (query.updatedAfter !== null && Number.isNaN(Date.parse(query.updatedAfter))) ||
      (query.updatedBefore !== null && Number.isNaN(Date.parse(query.updatedBefore)))
    ) {
      this.fail("PORT_INVALID_OPERATION", "Thread search requires unique opaque token refs");
    }
    const lifecycle = this.lifecyclePredicate(query.statuses, "current_thread");
    const placeholders = query.tokenRefs.map(() => "?").join(", ");
    const conditions = [
      "tokens.owner_id = ?",
      "tokens.agent_id = ?",
      "tokens.projection_version = ?",
      `tokens.token_ref IN (${placeholders})`,
      "current_thread.origin = 'owner'",
      lifecycle,
    ];
    const parameters: unknown[] = [
      query.ownerId,
      query.agentId,
      query.projectionVersion,
      ...query.tokenRefs,
    ];
    if (query.afterThreadId !== null) {
      conditions.push("tokens.thread_id > ?");
      parameters.push(query.afterThreadId);
    }
    if (query.updatedAfter !== null) {
      conditions.push("current_thread.updated_at > ?");
      parameters.push(query.updatedAfter);
    }
    if (query.updatedBefore !== null) {
      conditions.push("current_thread.updated_at < ?");
      parameters.push(query.updatedBefore);
    }
    if (query.jobStatuses.length > 0) {
      const jobPlaceholders = query.jobStatuses.map(() => "?").join(", ");
      conditions.push(
        `EXISTS (
          SELECT 1 FROM scheduled_jobs AS job
          WHERE job.owner_id = tokens.owner_id AND job.agent_id = tokens.agent_id
            AND job.thread_id = tokens.thread_id AND job.status IN (${jobPlaceholders})
        )`,
      );
      parameters.push(...query.jobStatuses);
    }
    const ids = this.database
      .prepare(
        `SELECT tokens.thread_id AS threadId FROM (
          SELECT owner_id, agent_id, thread_id, token_ref, projection_version
            FROM thread_search_projection
          UNION ALL
          SELECT title_projection.owner_id, title_projection.agent_id,
            title_projection.thread_id, title_projection.token_ref,
            title_projection.projection_version
            FROM thread_title_search_projection AS title_projection
            JOIN threads AS title_thread
              ON title_thread.id = title_projection.thread_id
              AND title_thread.title_revision = title_projection.title_revision
        ) AS tokens
        JOIN threads AS current_thread ON current_thread.id = tokens.thread_id
        WHERE ${conditions.join(" AND ")}
        GROUP BY tokens.thread_id HAVING COUNT(DISTINCT tokens.token_ref) = ?
        ORDER BY tokens.thread_id LIMIT ?`,
      )
      .all(...parameters, query.tokenRefs.length, query.limit) as Array<{ threadId: string }>;
    return ids
      .map(({ threadId }) => this.read(query.ownerId, query.agentId, threadId as ThreadId))
      .filter((thread): thread is ProductThread => thread !== undefined);
  }
}
