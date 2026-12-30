import { chatDeletionRoundsSchema } from "./chat-deletion-rounds.js";
import { DATA_CLASSIFICATIONS } from "./contracts.js";
import { PROCESS_STEP_LOCALES } from "./process-step.js";
import { STEP_FIELD_ROLES } from "./step-fields.js";
import {
  array,
  booleanValue,
  boundedString,
  ContractValidationError,
  codePointString,
  enumeration,
  type InferSchema,
  integer,
  literal,
  machineString,
  modelRefString,
  nullable,
  object,
  parseJson,
  type Schema,
  timestamp,
} from "./validation.js";

export const THREAD_GATEWAY_SCHEMA_VERSION = "gateway.thread.v3" as const;
export const THREAD_GATEWAY_MESSAGE_TYPES = [
  "thread.create",
  "thread.message.submit",
  "thread.message.submit_configured",
  "thread.run.cancel",
  "thread.message.commit_assistant",
  "thread.rename",
  "thread.pin",
  "thread.archive",
  "thread.restore",
  "thread.fork",
  "thread.set_answer_locale",
  "thread.trash",
  "thread.delete_permanently",
  "thread.task.resolve",
  "thread.option.choose",
  "thread.background.stop",
  "thread.run.retry",
  "thread.words.place",
  "thread.deletion_impact",
  "thread.events",
  "thread.execution_events",
  "thread.list",
  "thread.detail",
  "thread.main",
  "thread.execution",
  "thread.execution_snapshot",
  "thread.execution_state",
  "thread.execution_state_snapshot",
  "thread.background_work",
  "thread.background_work_snapshot",
  "thread.task_tree",
  "thread.task_tree_snapshot",
  "thread.step_results",
  "thread.step_results_snapshot",
  "thread.online_computer",
  "thread.online_computer_snapshot",
  "thread.rounds",
  "thread.rounds_snapshot",
  "thread.search",
  "thread.lineage",
  "thread.snapshot",
  "thread.collection_snapshot",
  "thread.main_snapshot",
  "thread.detail_snapshot",
  "thread.search_snapshot",
  "thread.lineage_snapshot",
  "thread.deletion_impact_snapshot",
  "thread.command_result",
  "thread.conflict",
  "thread.event",
  "thread.execution_changed",
  "thread.execution_text",
  "thread.execution_tool_content",
  "thread.execution_records",
] as const;
export type ThreadGatewayMessageType = (typeof THREAD_GATEWAY_MESSAGE_TYPES)[number];

const classificationSchema = enumeration(DATA_CLASSIFICATIONS);
const scopeSchema = object({ ownerId: machineString, agentId: machineString });
const authoritySchema = object({
  deploymentId: machineString,
  authorityEpoch: integer(1),
  fencingToken: integer(1),
});
const actorSchema = object({
  actorType: enumeration(["owner", "client", "system"]),
  actorId: machineString,
});
const answerLocaleSchema = enumeration(["zh-CN", "en", "ja"]);
const threadStatusSchema = enumeration([
  "active",
  "archived",
  "trashed",
  "deletion_pending",
  "deleted_verified",
]);
const threadCommandTypeSchema = enumeration([
  "thread.create",
  "thread.message.submit",
  "thread.message.submit_configured",
  "thread.run.cancel",
  "thread.message.commit_assistant",
  "thread.rename",
  "thread.pin",
  "thread.archive",
  "thread.restore",
  "thread.fork",
  "thread.set_answer_locale",
  "thread.trash",
  "thread.delete_permanently",
  "thread.task.resolve",
  "thread.option.choose",
  "thread.background.stop",
  "thread.run.retry",
  "thread.words.place",
]);
const runStatusSchema = enumeration([
  "accepted",
  "building_context",
  "running",
  "awaiting_approval",
  "reconciling_external_result",
  "completed",
  "failed",
  "cancelled",
]);

function envelope<const TKind extends string, const TType extends string>(
  kind: TKind,
  type: TType,
) {
  return {
    schemaVersion: literal(THREAD_GATEWAY_SCHEMA_VERSION),
    kind: literal(kind),
    type: literal(type),
    messageId: machineString,
    correlationId: machineString,
    causationId: nullable(machineString),
    scope: scopeSchema,
    authority: authoritySchema,
    actor: actorSchema,
  } as const;
}

function commandEnvelope<const TType extends string>(type: TType) {
  return { ...envelope("command", type), idempotencyKey: machineString } as const;
}

export const createThreadV3CommandSchema = object({
  ...commandEnvelope("thread.create"),
  payload: object({
    threadId: machineString,
    answerLocale: answerLocaleSchema,
    resultRef: machineString,
  }),
});

export const submitThreadMessageV3CommandSchema = object({
  ...commandEnvelope("thread.message.submit"),
  payload: object({
    threadId: machineString,
    expectedRevision: integer(1),
    messageId: machineString,
    turnId: machineString,
    runId: machineString,
    sessionId: machineString,
    contentRef: machineString,
    sourceProofRef: machineString,
    dataClassification: classificationSchema,
    occurredAt: timestamp,
    resultRef: machineString,
  }),
});

export const chooseThreadOptionV3CommandSchema = object({
  ...commandEnvelope("thread.option.choose"),
  payload: object({
    threadId: machineString,
    messageId: machineString,
    setId: machineString,
    optionId: machineString,
  }),
});

export const stopBackgroundWorkV3CommandSchema = object({
  ...commandEnvelope("thread.background.stop"),
  payload: object({
    threadId: machineString,
    matter: nullable(boundedString(128)),
    resultRef: machineString,
  }),
});

export const submitConfiguredThreadMessageSchema = object({
  ...commandEnvelope("thread.message.submit_configured"),
  payload: object({
    modelRef: modelRefString,
    thinkingLevel: nullable(
      enumeration(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
    ),
    threadId: machineString,
    expectedRevision: integer(1),
    messageId: machineString,
    turnId: machineString,
    runId: machineString,
    sessionId: machineString,
    contentRef: machineString,
    sourceProofRef: machineString,
    dataClassification: classificationSchema,
    occurredAt: timestamp,
    resultRef: machineString,
  }),
});

const cancelThreadRunSchema = object({
  ...commandEnvelope("thread.run.cancel"),
  payload: object({
    threadId: machineString,
    runId: machineString,
    expectedRunRevision: integer(1),
    resultRef: machineString,
  }),
});

const retryThreadRunSchema = object({
  ...commandEnvelope("thread.run.retry"),
  payload: object({
    threadId: machineString,
    runId: machineString,
    resultRef: machineString,
  }),
});

export const placeThreadWordsSchema = object({
  ...commandEnvelope("thread.words.place"),
  payload: object({
    threadId: machineString,
    messageId: machineString,
    jobRunId: nullable(machineString),
    resultRef: machineString,
  }),
});

export const commitAssistantMessageV3CommandSchema = object({
  ...commandEnvelope("thread.message.commit_assistant"),
  payload: object({
    threadId: machineString,
    expectedRevision: integer(1),
    messageId: machineString,
    turnId: machineString,
    runId: machineString,
    contentRef: machineString,
    dataClassification: classificationSchema,
    committedAt: timestamp,
    resultRef: machineString,
  }),
});

export const renameThreadV3CommandSchema = object({
  ...commandEnvelope("thread.rename"),
  payload: object({
    threadId: machineString,
    expectedRevision: integer(1),
    titleRef: machineString,
    titleSource: enumeration(["automatic", "owner"]),
    resultRef: machineString,
  }),
});

export const pinThreadV3CommandSchema = object({
  ...commandEnvelope("thread.pin"),
  payload: object({
    threadId: machineString,
    expectedRevision: integer(1),
    pinOrder: nullable(integer(0)),
    resultRef: machineString,
  }),
});

function lifecycleCommand<const TType extends "thread.archive" | "thread.restore" | "thread.trash">(
  type: TType,
) {
  return object({
    ...commandEnvelope(type),
    payload: object({
      threadId: machineString,
      expectedRevision: integer(1),
      reasonCode: machineString,
      resultRef: machineString,
    }),
  });
}

export const archiveThreadV3CommandSchema = lifecycleCommand("thread.archive");
export const restoreThreadV3CommandSchema = lifecycleCommand("thread.restore");
export const trashThreadV3CommandSchema = lifecycleCommand("thread.trash");
export const deleteThreadPermanentlyV3CommandSchema = object({
  ...commandEnvelope("thread.delete_permanently"),
  payload: object({
    threadId: machineString,
    expectedRevision: integer(1),
    reasonCode: machineString,
    authorizationRef: machineString,
    recentAuthenticationRef: machineString,
    resultRef: machineString,
  }),
});

const resolveThreadTaskPayloadSchema = object({
  threadId: machineString,
  taskId: machineString,
  expectedTaskRevision: integer(0),
  action: enumeration(["pause", "cancel", "rebind"]),
  targetThreadId: nullable(machineString),
  reasonCode: machineString,
  resultRef: machineString,
});

export const resolveThreadTaskV3CommandSchema = object({
  ...commandEnvelope("thread.task.resolve"),
  payload: {
    parse(input, path = "$.payload") {
      const payload = resolveThreadTaskPayloadSchema.parse(input, path);
      if ((payload.action === "rebind") !== (payload.targetThreadId !== null)) {
        throw new ContractValidationError(
          `${path}.targetThreadId`,
          "must be present only for a rebind resolution",
        );
      }
      if (payload.targetThreadId === payload.threadId) {
        throw new ContractValidationError(`${path}.targetThreadId`, "must differ from threadId");
      }
      return payload;
    },
  },
});

export const forkThreadV3CommandSchema = object({
  ...commandEnvelope("thread.fork"),
  payload: object({
    sourceThreadId: machineString,
    sourceTurnId: machineString,
    sourceWatermark: integer(1),
    targetThreadId: machineString,
    summaryRefs: array(machineString),
    policyRefs: array(machineString),
    resultRef: machineString,
  }),
});

export const setThreadAnswerLocaleV3CommandSchema = object({
  ...commandEnvelope("thread.set_answer_locale"),
  payload: object({
    threadId: machineString,
    expectedRevision: integer(1),
    answerLocale: answerLocaleSchema,
    resultRef: machineString,
  }),
});

const page = { afterCursor: nullable(machineString), limit: integer(1, 1000) } as const;
export const listThreadsV3QuerySchema = object({
  ...envelope("query", "thread.list"),
  payload: object({ statuses: array(threadStatusSchema), pinnedOnly: booleanValue, ...page }),
});
export const threadDetailV3QuerySchema = object({
  ...envelope("query", "thread.detail"),
  payload: object({ threadId: machineString, afterSequence: integer(0), limit: integer(1, 1000) }),
});
export const mainThreadV3QuerySchema = object({
  ...envelope("query", "thread.main"),
  payload: object({}),
});
export const searchThreadsV3QuerySchema = object({
  ...envelope("query", "thread.search"),
  payload: object({
    queryRef: machineString,
    tokenRefs: array(machineString),
    projectionVersion: machineString,
    statuses: array(threadStatusSchema),
    jobStatuses: array(enumeration(["active", "paused", "revoked"])),
    updatedAfter: nullable(timestamp),
    updatedBefore: nullable(timestamp),
    ...page,
  }),
});
export const threadLineageV3QuerySchema = object({
  ...envelope("query", "thread.lineage"),
  payload: object({ threadId: machineString }),
});
export const threadDeletionImpactV3QuerySchema = object({
  ...envelope("query", "thread.deletion_impact"),
  payload: object({ threadId: machineString }),
});
export const threadEventsV3SubscriptionSchema = object({
  ...envelope("subscription", "thread.events"),
  payload: object({ afterCursor: nullable(machineString) }),
});

export const threadExecutionEventsSubscriptionSchema = object({
  ...envelope("subscription", "thread.execution_events"),
  payload: object({ threadId: machineString }),
});

export const threadSnapshotV3Schema = object({
  ...envelope("snapshot", "thread.snapshot"),
  payload: object({
    threadId: machineString,
    revision: integer(1),
    status: threadStatusSchema,
    titleRef: nullable(machineString),
    titleSource: nullable(enumeration(["automatic", "owner"])),
    pinOrder: nullable(integer(0)),
    answerLocale: answerLocaleSchema,
    messageWatermark: integer(0),
    lineageRef: nullable(machineString),
    snapshotRef: machineString,
    generatedAt: timestamp,
  }),
});

export const threadSummaryV3Schema = object({
  threadId: machineString,
  revision: integer(1),
  status: threadStatusSchema,
  titleRef: nullable(machineString),
  titleSource: nullable(enumeration(["automatic", "owner"])),
  titleRevision: integer(0),
  pinOrder: nullable(integer(0)),
  answerLocale: answerLocaleSchema,
  messageWatermark: integer(0),
  removalRevision: integer(0),
  sourceThreadId: nullable(machineString),
  sourceWatermark: nullable(integer(1)),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export const MESSAGE_OPTION_LAUNCHES = ["connect_gmail", "delete_chats"] as const;

export const messageOptionsV3Schema = object({
  setId: machineString,
  items: array(
    object({
      optionId: machineString,
      label: boundedString(200),
      reason: nullable(boundedString(500)),
      action: nullable(object({ tool: machineString, summary: boundedString(1000) })),
      ownerPresence: booleanValue,
      launch: nullable(enumeration(MESSAGE_OPTION_LAUNCHES)),
      chatDeletion: nullable(chatDeletionRoundsSchema),
      state: enumeration(["open", "chosen", "stale"]),
    }),
  ),
});
export type MessageOptionsV3 = InferSchema<typeof messageOptionsV3Schema>;

export const chosenOptionV3Schema = object({ setId: machineString, optionId: machineString });

export const messageFileV3Schema = object({
  fileId: machineString,
  name: boundedString(256),
  kind: enumeration(["document", "code", "web", "image", "pdf", "data", "other"]),
  mediaType: boundedString(128),
  sizeBytes: integer(0),
  version: integer(1),
});
export type MessageFileV3 = InferSchema<typeof messageFileV3Schema>;

export const MESSAGE_FILES_PER_MESSAGE = 20;

export const messageMemoryNoticeV3Schema = object({
  batchId: machineString,
  batchIds: array(machineString),
  kind: enumeration(["dream", "cascade", "import"]),
  stored: integer(0),
  changed: integer(0),
  trashed: integer(0),
  unsure: integer(0),
  stale: integer(0),
  rulesChanged: integer(0),
  rulesWaiting: integer(0),
  rulesUnsure: integer(0),
});
export type MessageMemoryNoticeV3 = InferSchema<typeof messageMemoryNoticeV3Schema>;

export const messageCallV3Schema = object({
  callId: machineString,
  cut: booleanValue,
  lastWordsRef: nullable(machineString),
});
export type MessageCallV3 = InferSchema<typeof messageCallV3Schema>;

export const messageLetterV3Schema = object({
  mailId: machineString,
  sender: enumeration(["owner", "site", "other", "delivery"]),
});
export type MessageLetterV3 = InferSchema<typeof messageLetterV3Schema>;

export const messageSkillNoticeV3Schema = object({
  name: machineString,
  title: codePointString(200),
  version: integer(1),
});
export type MessageSkillNoticeV3 = InferSchema<typeof messageSkillNoticeV3Schema>;
export const messageOwedNoticeV3Schema = object({
  itemId: machineString,
  missing: codePointString(60),
});
export type MessageOwedNoticeV3 = InferSchema<typeof messageOwedNoticeV3Schema>;

export const messageWaitNoticeV3Schema = object({
  itemId: machineString,
  tool: codePointString(128),
});
export type MessageWaitNoticeV3 = InferSchema<typeof messageWaitNoticeV3Schema>;

const soulLine = codePointString(100_000, { allowLineBreaks: true });
export const messageSoulNoticeV3Schema = object({
  version: integer(1),
  current: booleanValue,
  changes: array(object({ before: nullable(soulLine), after: nullable(soulLine) })),
});
export type MessageSoulNoticeV3 = InferSchema<typeof messageSoulNoticeV3Schema>;

export const movedWordsV3Schema = object({
  direction: enumeration(["to_main", "from_project"]),
  projectId: machineString,
  project: boundedString(200),
});
export type MovedWordsV3 = InferSchema<typeof movedWordsV3Schema>;

export const threadMessageSummaryV3Schema = object({
  messageId: machineString,
  sequence: integer(1),
  role: enumeration(["owner", "agent", "system"]),
  contentRef: machineString,
  dataClassification: classificationSchema,
  status: enumeration(["committed", "partial", "failed"]),
  turnId: nullable(machineString),
  runId: nullable(machineString),
  committedAt: timestamp,
  options: nullable(messageOptionsV3Schema),
  chosenFrom: nullable(chosenOptionV3Schema),
  spoken: booleanValue,
  call: nullable(messageCallV3Schema),
  saidInMainChat: booleanValue,
  moved: nullable(movedWordsV3Schema),
  files: array(messageFileV3Schema),
  memoryNotices: array(messageMemoryNoticeV3Schema),
  letters: array(messageLetterV3Schema),
  projects: array(machineString),
  skillNotices: array(messageSkillNoticeV3Schema),
  soulNotices: array(messageSoulNoticeV3Schema),
  fromChatApp: nullable(boundedString(64)),
  sentToChatApp: nullable(boundedString(64)),
  answersBelow: nullable(booleanValue),
  owedNotices: array(messageOwedNoticeV3Schema),
  waitNotices: array(messageWaitNoticeV3Schema),
});

const displayText: Schema<string> = {
  parse(value, path = "$") {
    if (typeof value !== "string" || value.length > 65536)
      throw new ContractValidationError(path, "expected bounded display text");
    return value;
  },
};

const roundLineSchemas = {
  queued: object({ kind: literal("queued") }),
  working: object({
    kind: literal("working"),
    doing: object({
      activity: enumeration(["preparing", "thinking", "answering", "step", "stalled"]),
      text: nullable(displayText),
      icon: displayText,
      startedAt: timestamp,
      again: booleanValue,
    }),
  }),
  waiting: object({ kind: literal("waiting") }),
  failed: object({
    kind: literal("failed"),
    reasonCode: machineString,
    triedAgain: booleanValue,
  }),
  stopped: object({ kind: literal("stopped") }),
  done: object({ kind: literal("done") }),
};

type RoundLine = {
  [TKind in keyof typeof roundLineSchemas]: InferSchema<(typeof roundLineSchemas)[TKind]>;
}[keyof typeof roundLineSchemas];

const roundLineSchema: Schema<RoundLine> = {
  describe: () => ({
    anyOf: Object.values(roundLineSchemas).map((schema) => schema.describe?.()),
  }),
  parse(input, path = "$") {
    const kind =
      input !== null && typeof input === "object" && !Array.isArray(input)
        ? (input as { kind?: unknown }).kind
        : undefined;
    if (typeof kind !== "string" || !Object.hasOwn(roundLineSchemas, kind))
      throw new ContractValidationError(`${path}.kind`, "expected a known round line");
    return roundLineSchemas[kind as keyof typeof roundLineSchemas].parse(input, path) as RoundLine;
  },
};

const ownerWordsReceiptSchema = object({
  kind: enumeration(["sending", "waiting_for_step", "joined", "job_done", "separate"]),
  jobRunId: machineString,
  jobMessageId: nullable(machineString),
  heardAt: nullable(timestamp),
});

export const threadRoundProgressSchema = object({
  messageId: nullable(machineString),
  forMessageId: nullable(machineString),
  receivedAt: timestamp,
  startedAt: nullable(timestamp),
  waitedForRunId: nullable(machineString),
  inBackground: booleanValue,
  line: roundLineSchema,
  receipt: nullable(ownerWordsReceiptSchema),
  foldedInto: nullable(machineString),
  answer: nullable(object({ below: booleanValue, startedAt: timestamp })),
});
export type ThreadRoundProgress = InferSchema<typeof threadRoundProgressSchema>;

export const threadRunSummaryV3Schema = object({
  runId: machineString,
  revision: integer(1),
  status: runStatusSchema,
  createdAt: timestamp,
  updatedAt: timestamp,
  background: nullable(
    object({
      count: integer(1, 16),
      startedAt: timestamp,
      deadlineAt: timestamp,
    }),
  ),
  backgroundCommands: array(
    object({
      taskRef: machineString,
      commandRef: nullable(machineString),
      outputRef: nullable(machineString),
      startedAt: timestamp,
      deadlineAt: timestamp,
      endedAt: nullable(timestamp),
      outcome: nullable(
        enumeration(["completed", "failed", "stopped", "timed_out", "interrupted"]),
      ),
      noticeRunId: nullable(machineString),
    }),
  ),
  progress: threadRoundProgressSchema,
});

export const threadCollectionSnapshotV3Schema = object({
  ...envelope("snapshot", "thread.collection_snapshot"),
  payload: object({
    threads: array(threadSummaryV3Schema),
    nextCursor: nullable(machineString),
    snapshotRef: machineString,
    generatedAt: timestamp,
  }),
});

export const mainThreadSnapshotV3Schema = object({
  ...envelope("snapshot", "thread.main_snapshot"),
  payload: object({
    thread: threadSummaryV3Schema,
    snapshotRef: machineString,
    generatedAt: timestamp,
  }),
});

export const threadDetailSnapshotV3Schema = object({
  ...envelope("snapshot", "thread.detail_snapshot"),
  payload: object({
    thread: threadSummaryV3Schema,
    messages: array(threadMessageSummaryV3Schema),
    runs: array(threadRunSummaryV3Schema),
    nextSequence: nullable(integer(1)),
    snapshotRef: machineString,
    generatedAt: timestamp,
  }),
});

export const threadSearchSnapshotV3Schema = object({
  ...envelope("snapshot", "thread.search_snapshot"),
  payload: object({
    queryRef: machineString,
    projectionVersion: machineString,
    threads: array(threadSummaryV3Schema),
    nextCursor: nullable(machineString),
    degraded: booleanValue,
    reasonCode: nullable(machineString),
    snapshotRef: machineString,
    generatedAt: timestamp,
  }),
});

export const threadLineageSnapshotV3Schema = object({
  ...envelope("snapshot", "thread.lineage_snapshot"),
  payload: object({
    threadId: machineString,
    sourceThreadId: nullable(machineString),
    sourceTurnId: nullable(machineString),
    sourceWatermark: nullable(integer(1)),
    summaryRefs: array(machineString),
    policyRefs: array(machineString),
    sourceContentAvailable: booleanValue,
    forkedAt: nullable(timestamp),
    snapshotRef: machineString,
    generatedAt: timestamp,
  }),
});

const threadTaskBindingV3Schema = object({
  taskId: machineString,
  revision: integer(0),
  threadId: machineString,
  status: enumeration(["active", "paused", "cancelled"]),
});

export const threadDeletionImpactSnapshotV3Schema = object({
  ...envelope("snapshot", "thread.deletion_impact_snapshot"),
  payload: object({
    threadId: machineString,
    threadRevision: integer(1),
    associatedTasks: array(threadTaskBindingV3Schema),
    activeTaskIds: array(machineString),
    deletionAllowed: booleanValue,
    snapshotRef: machineString,
    generatedAt: timestamp,
  }),
});

export const threadCommandResultV3Schema = object({
  ...envelope("result", "thread.command_result"),
  payload: object({
    commandType: threadCommandTypeSchema,
    commandId: machineString,
    threadId: machineString,
    threadRevision: integer(1),
    resultRef: machineString,
    replayed: booleanValue,
    committedAt: timestamp,
  }),
});

export const threadConflictV3Schema = object({
  ...envelope("conflict", "thread.conflict"),
  payload: object({
    commandType: threadCommandTypeSchema,
    threadId: machineString,
    reasonCode: machineString,
    latest: nullable(threadSummaryV3Schema),
    generatedAt: timestamp,
  }),
});

export const threadEventV3Schema = object({
  ...envelope("event", "thread.event"),
  payload: object({
    eventId: machineString,
    threadId: machineString,
    revision: integer(1),
    cursor: machineString,
    causationCommandId: machineString,
    eventType: machineString,
    payloadRef: nullable(machineString),
    occurredAt: timestamp,
  }),
});

export const threadExecutionChangedSchema = object({
  ...envelope("event", "thread.execution_changed"),
  payload: object({
    threadId: machineString,
    runId: machineString,
    runRevision: integer(1),
    traceSequence: integer(0),
    observedAt: timestamp,
  }),
});

export const threadExecutionTextSchema = object({
  ...envelope("event", "thread.execution_text"),
  payload: object({
    threadId: machineString,
    runId: machineString,
    itemId: machineString,
    offset: integer(0),
    text: displayText,
    emittedAt: nullable(timestamp),
    observedAt: timestamp,
  }),
});

export const threadExecutionToolContentSchema = object({
  ...envelope("event", "thread.execution_tool_content"),
  payload: object({
    threadId: machineString,
    runId: machineString,
    itemId: machineString,
    offset: integer(0),
    text: displayText,
    observedAt: timestamp,
  }),
});

export const threadExecutionRecordSchema = object({
  id: machineString,
  sequence: integer(1),
  itemId: machineString,
  kind: enumeration(["message", "tool", "status"]),
  phase: enumeration([
    "started",
    "updated",
    "completed",
    "failed",
    "waiting",
    "stopped",
    "unavailable",
  ]),
  name: displayText,
  text: displayText,
  input: displayText,
  output: displayText,
  activity: displayText,
  activityIcon: displayText,
  fields: array(
    object({ key: displayText, label: displayText, role: enumeration(STEP_FIELD_ROLES) }),
  ),
  motion: displayText,
  occurredAt: timestamp,
});
export type ThreadExecutionRecord = InferSchema<typeof threadExecutionRecordSchema>;

export const threadExecutionRecordsSchema = object({
  ...envelope("event", "thread.execution_records"),
  payload: object({
    threadId: machineString,
    runId: machineString,
    runRevision: integer(1),
    runStatus: machineString,
    afterSequence: integer(0),
    traceSequence: integer(0),
    records: array(threadExecutionRecordSchema),
    progress: threadRoundProgressSchema,
    observedAt: timestamp,
  }),
});
const threadExecutionQuerySchema = object({
  ...envelope("query", "thread.execution"),
  payload: object({
    threadId: machineString,
    runId: machineString,
    afterSequence: integer(0),
    limit: integer(1, 1000),
  }),
});
const threadExecutionSnapshotSchema = object({
  ...envelope("snapshot", "thread.execution_snapshot"),
  payload: object({
    threadId: machineString,
    runId: machineString,
    records: array(threadExecutionRecordSchema),
    nextSequence: nullable(integer(1)),
    generatedAt: timestamp,
  }),
});

export const threadExecutionDisplayPhaseSchema = enumeration([
  "preparing",
  "awaiting_approval",
  "reviewing",
  "model_waiting",
  "model_thinking",
  "model_output",
  "completed",
  "failed",
  "stopped",
  "unresolved",
  "not_dispatched",
]);
const executionTimingSchema = object({
  reviewMilliseconds: nullable(integer(0)),
  executionMilliseconds: nullable(integer(0)),
});
const executionEffectSchema = enumeration([
  "succeeded",
  "failed",
  "unknown",
  "not_dispatched",
  "pending",
]);
export const threadExecutionStateSchema = object({
  runRevision: integer(1),
  revision: machineString,
  lastObservedAt: timestamp,
  displayPhase: threadExecutionDisplayPhaseSchema,
  reasonCode: machineString,
  availableActions: array(enumeration(["stop", "review_approval", "retry_cleanup"])),
  needsAttention: booleanValue,
  timing: executionTimingSchema,
  effectSummary: array(object({ itemId: machineString, outcome: executionEffectSchema })),
  operations: array(
    object({
      itemId: machineString,
      displayPhase: threadExecutionDisplayPhaseSchema,
      reasonCode: machineString,
      lastObservedAt: timestamp,
      executionMilliseconds: nullable(integer(0)),
    }),
  ),
});
export type ThreadExecutionState = InferSchema<typeof threadExecutionStateSchema>;
const threadExecutionStateQuerySchema = object({
  ...envelope("query", "thread.execution_state"),
  payload: object({ threadId: machineString, runId: machineString }),
});
const threadExecutionStateSnapshotSchema = object({
  ...envelope("snapshot", "thread.execution_state_snapshot"),
  payload: object({
    threadId: machineString,
    runId: machineString,
    state: threadExecutionStateSchema,
    generatedAt: timestamp,
  }),
});

export const threadBackgroundWorkSchema = object({
  matters: array(
    object({
      matter: boundedString(128),
      subthreads: array(
        object({
          subthreadId: machineString,
          parentSubthreadId: nullable(machineString),
          openedByRunId: machineString,
          forMessageId: nullable(machineString),
          openedByStepId: nullable(machineString),
          layer: integer(2),
          onlineComputer: booleanValue,
          waitingApproval: booleanValue,
          doing: nullable(object({ text: nullable(displayText), icon: displayText })),
          status: enumeration(["open", "returned", "stopped"]),
          activity: enumeration([
            "queued",
            "running",
            "waiting_answer",
            "waiting_result",
            "idle",
            "over_budget",
            "finished",
          ]),
          openedAt: timestamp,
          updatedAt: timestamp,
          progress: nullable(codePointString(2000, { allowLineBreaks: true })),
          progressAt: nullable(timestamp),
          runCount: integer(0),
          spentMicros: integer(0),
          budgetMicros: integer(1),
          title: nullable(boundedString(20)),
          startedBy: enumeration(["owner", "self"]),
          own: nullable(
            object({
              basis: nullable(codePointString(500, { allowLineBreaks: true })),
              told: nullable(booleanValue),
              reason: nullable(codePointString(2000, { allowLineBreaks: true })),
            }),
          ),
          runs: array(
            object({
              runId: machineString,
              status: enumeration([
                "accepted",
                "building_context",
                "running",
                "awaiting_approval",
                "reconciling_external_result",
                "completed",
                "failed",
                "cancelled",
              ]),
              startedAt: timestamp,
              updatedAt: timestamp,
            }),
          ),
          exchanges: array(
            object({
              direction: enumeration(["to_subthread", "to_main"]),
              kind: enumeration([
                "brief",
                "message",
                "result_board",
                "progress",
                "question",
                "stuck",
                "result",
                "budget",
              ]),
              text: codePointString(2000, { allowLineBreaks: true }),
              at: timestamp,
            }),
          ),
          tasks: array(
            object({
              number: integer(1),
              status: enumeration(["pending", "in_progress", "completed"]),
              subject: nullable(codePointString(400, { allowLineBreaks: true })),
              activeForm: nullable(codePointString(400, { allowLineBreaks: true })),
            }),
          ),
        }),
      ),
    }),
  ),
});
export type ThreadBackgroundWork = InferSchema<typeof threadBackgroundWorkSchema>;
export const threadBackgroundRoundsSchema = array(
  object({
    runId: machineString,
    threadId: machineString,
    revision: integer(1),
    status: runStatusSchema,
    title: nullable(boundedString(120)),
    startedBy: enumeration(["owner", "self", "other"]),
    progress: threadRoundProgressSchema,
  }),
);
export type ThreadBackgroundRounds = InferSchema<typeof threadBackgroundRoundsSchema>;
const threadBackgroundWorkQuerySchema = object({
  ...envelope("query", "thread.background_work"),
  payload: object({}),
});
const threadBackgroundWorkSnapshotSchema = object({
  ...envelope("snapshot", "thread.background_work_snapshot"),
  payload: object({
    work: threadBackgroundWorkSchema,
    rounds: threadBackgroundRoundsSchema,
    generatedAt: timestamp,
  }),
});

const threadTaskTreeQuerySchema = object({
  ...envelope("query", "thread.task_tree"),
  payload: object({ runId: machineString }),
});
export const threadTaskTreeRunsSchema = array(
  object({
    runId: machineString,
    startedAt: timestamp,
    kind: enumeration(["owner", "follow_up"]),
    causedBy: array(machineString),
  }),
);
export type ThreadTaskTreeRuns = InferSchema<typeof threadTaskTreeRunsSchema>;
const threadTaskTreeSnapshotSchema = object({
  ...envelope("snapshot", "thread.task_tree_snapshot"),
  payload: object({
    runId: machineString,
    work: threadBackgroundWorkSchema,
    runs: threadTaskTreeRunsSchema,
    generatedAt: timestamp,
  }),
});

const onlineSiteName = codePointString(300);
export const threadOnlineComputerSchema = object({
  putAway: booleanValue,
  onlyTheseSites: array(onlineSiteName),
  files: array(
    object({
      name: codePointString(1024),
      sizeBytes: integer(0),
      because: enumeration(["agreed", "attached", "from_online"]),
    }),
  ),
  traffic: nullable(
    object({
      sites: array(object({ host: onlineSiteName, submitted: booleanValue, agreed: booleanValue })),
      blocked: array(
        object({
          host: onlineSiteName,
          method: nullable(codePointString(32)),
          path: nullable(codePointString(300)),
          reason: enumeration([
            "LEAVES_SOMETHING_BEHIND",
            "NOT_JUDGED",
            "BODY_NOT_SHOWN",
            "SITE_NOT_ALLOWED",
          ]),
        }),
      ),
      more: booleanValue,
    }),
  ),
  back: array(object({ path: codePointString(4096), sizeBytes: integer(0) })),
  left: array(object({ name: codePointString(1024), reason: codePointString(300) })),
});
export type ThreadOnlineComputer = InferSchema<typeof threadOnlineComputerSchema>;
const threadOnlineComputerQuerySchema = object({
  ...envelope("query", "thread.online_computer"),
  payload: object({ subthreadId: machineString }),
});
const threadOnlineComputerSnapshotSchema = object({
  ...envelope("snapshot", "thread.online_computer_snapshot"),
  payload: object({
    subthreadId: machineString,
    computer: threadOnlineComputerSchema,
    generatedAt: timestamp,
  }),
});

const threadRoundsQuerySchema = object({
  ...envelope("query", "thread.rounds"),
  payload: object({ runIds: array(machineString) }),
});
export const threadRoundsSchema = array(
  object({
    runId: machineString,
    title: nullable(boundedString(120)),
    subthreadCount: integer(0),
  }),
);
export type ThreadRounds = InferSchema<typeof threadRoundsSchema>;
const threadRoundsSnapshotSchema = object({
  ...envelope("snapshot", "thread.rounds_snapshot"),
  payload: object({ rounds: threadRoundsSchema, generatedAt: timestamp }),
});

const threadStepResultsQuerySchema = object({
  ...envelope("query", "thread.step_results"),
  payload: object({
    threadId: machineString,
    runId: machineString,
    locale: enumeration(PROCESS_STEP_LOCALES),
    itemIds: array(machineString),
    write: booleanValue,
  }),
});
export const threadStepResultsSchema = array(
  object({
    itemId: machineString,
    title: nullable(boundedString(200)),
    result: boundedString(300),
  }),
);
export type ThreadStepResults = InferSchema<typeof threadStepResultsSchema>;
const threadStepResultsSnapshotSchema = object({
  ...envelope("snapshot", "thread.step_results_snapshot"),
  payload: object({
    runId: machineString,
    results: threadStepResultsSchema,
    generatedAt: timestamp,
  }),
});

const schemasByType = {
  "thread.step_results": threadStepResultsQuerySchema,
  "thread.step_results_snapshot": threadStepResultsSnapshotSchema,
  "thread.online_computer": threadOnlineComputerQuerySchema,
  "thread.online_computer_snapshot": threadOnlineComputerSnapshotSchema,
  "thread.rounds": threadRoundsQuerySchema,
  "thread.rounds_snapshot": threadRoundsSnapshotSchema,
  "thread.background_work": threadBackgroundWorkQuerySchema,
  "thread.background_work_snapshot": threadBackgroundWorkSnapshotSchema,
  "thread.task_tree": threadTaskTreeQuerySchema,
  "thread.task_tree_snapshot": threadTaskTreeSnapshotSchema,
  "thread.message.submit_configured": submitConfiguredThreadMessageSchema,
  "thread.run.cancel": cancelThreadRunSchema,
  "thread.execution": threadExecutionQuerySchema,
  "thread.execution_state": threadExecutionStateQuerySchema,
  "thread.execution_state_snapshot": threadExecutionStateSnapshotSchema,
  "thread.execution_snapshot": threadExecutionSnapshotSchema,
  "thread.create": createThreadV3CommandSchema,
  "thread.message.submit": submitThreadMessageV3CommandSchema,
  "thread.message.commit_assistant": commitAssistantMessageV3CommandSchema,
  "thread.rename": renameThreadV3CommandSchema,
  "thread.pin": pinThreadV3CommandSchema,
  "thread.archive": archiveThreadV3CommandSchema,
  "thread.restore": restoreThreadV3CommandSchema,
  "thread.fork": forkThreadV3CommandSchema,
  "thread.set_answer_locale": setThreadAnswerLocaleV3CommandSchema,
  "thread.trash": trashThreadV3CommandSchema,
  "thread.delete_permanently": deleteThreadPermanentlyV3CommandSchema,
  "thread.task.resolve": resolveThreadTaskV3CommandSchema,
  "thread.option.choose": chooseThreadOptionV3CommandSchema,
  "thread.background.stop": stopBackgroundWorkV3CommandSchema,
  "thread.run.retry": retryThreadRunSchema,
  "thread.words.place": placeThreadWordsSchema,
  "thread.deletion_impact": threadDeletionImpactV3QuerySchema,
  "thread.events": threadEventsV3SubscriptionSchema,
  "thread.execution_events": threadExecutionEventsSubscriptionSchema,
  "thread.list": listThreadsV3QuerySchema,
  "thread.detail": threadDetailV3QuerySchema,
  "thread.main": mainThreadV3QuerySchema,
  "thread.search": searchThreadsV3QuerySchema,
  "thread.lineage": threadLineageV3QuerySchema,
  "thread.snapshot": threadSnapshotV3Schema,
  "thread.collection_snapshot": threadCollectionSnapshotV3Schema,
  "thread.main_snapshot": mainThreadSnapshotV3Schema,
  "thread.detail_snapshot": threadDetailSnapshotV3Schema,
  "thread.search_snapshot": threadSearchSnapshotV3Schema,
  "thread.lineage_snapshot": threadLineageSnapshotV3Schema,
  "thread.deletion_impact_snapshot": threadDeletionImpactSnapshotV3Schema,
  "thread.command_result": threadCommandResultV3Schema,
  "thread.conflict": threadConflictV3Schema,
  "thread.event": threadEventV3Schema,
  "thread.execution_changed": threadExecutionChangedSchema,
  "thread.execution_text": threadExecutionTextSchema,
  "thread.execution_tool_content": threadExecutionToolContentSchema,
  "thread.execution_records": threadExecutionRecordsSchema,
} as const satisfies Record<ThreadGatewayMessageType, Schema<unknown>>;

type SchemaByType = typeof schemasByType;
export type ThreadGatewayMessage = InferSchema<SchemaByType[keyof SchemaByType]>;
export type ThreadGatewayCommand = Extract<ThreadGatewayMessage, { kind: "command" }>;
export type ThreadGatewayQuery = Extract<ThreadGatewayMessage, { kind: "query" }>;
export type ThreadGatewaySubscription = Extract<ThreadGatewayMessage, { type: "thread.events" }>;
export type ThreadExecutionEventsSubscription = Extract<
  ThreadGatewayMessage,
  { type: "thread.execution_events" }
>;
export type ThreadGatewaySnapshot = Extract<ThreadGatewayMessage, { kind: "snapshot" }>;
export type ThreadGatewayEvent = Extract<ThreadGatewayMessage, { type: "thread.event" }>;
export type ThreadExecutionChangedEvent = Extract<
  ThreadGatewayMessage,
  { type: "thread.execution_changed" }
>;
export type ThreadExecutionTextEvent = Extract<
  ThreadGatewayMessage,
  { type: "thread.execution_text" }
>;
export type ThreadExecutionToolContentEvent = Extract<
  ThreadGatewayMessage,
  { type: "thread.execution_tool_content" }
>;
export type ThreadExecutionRecordsEvent = Extract<
  ThreadGatewayMessage,
  { type: "thread.execution_records" }
>;
export type ThreadExecutionStreamEvent =
  | ThreadExecutionChangedEvent
  | ThreadExecutionTextEvent
  | ThreadExecutionToolContentEvent
  | ThreadExecutionRecordsEvent;
export type ThreadGatewayRequestResult = Extract<
  ThreadGatewayMessage,
  { kind: "snapshot" | "result" | "conflict" }
>;

function readType(input: unknown): ThreadGatewayMessageType {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new ContractValidationError("$", "expected a Thread Gateway message object");
  }
  return enumeration(THREAD_GATEWAY_MESSAGE_TYPES).parse(
    (input as { readonly type?: unknown }).type,
    "$.type",
  );
}

function parseThreadGatewayMessage(input: unknown): ThreadGatewayMessage {
  return schemasByType[readType(input)].parse(input, "$") as ThreadGatewayMessage;
}

export const threadGatewayMessageSchema = Object.freeze({
  schemaVersion: THREAD_GATEWAY_SCHEMA_VERSION,
  parse: parseThreadGatewayMessage,
  parseJson(json: string): ThreadGatewayMessage {
    return parseJson({ parse: parseThreadGatewayMessage }, json);
  },
  serialize(message: ThreadGatewayMessage): string {
    return JSON.stringify(parseThreadGatewayMessage(message));
  },
});
