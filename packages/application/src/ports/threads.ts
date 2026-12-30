import type {
  AgentId,
  IdempotencyKey,
  MessageId,
  OwnerId,
  ProductAuthorityFence,
  ProductThread,
  ProductThreadMessage,
  RunId,
  RunStatus,
  SessionId,
  ThreadId,
  TriggerId,
  TurnId,
} from "@himawari-agent/domain";
import type { DataClassification, PayloadRef } from "./common.js";
import type {
  ProductContextQuestion,
  ProductContextRunState,
  ProductContextSetAside,
} from "./context-projection.js";

export interface ThreadMutationReceipt {
  readonly commandId: string;
  readonly idempotencyKey: IdempotencyKey;
  readonly commandType: string;
  readonly semanticFingerprint: string;
  readonly threadId: ThreadId;
  readonly threadRevision: number;
  readonly resultRef: PayloadRef;
  readonly committedAt: string;
}

export interface ThreadCreateInput {
  readonly thread: ProductThread;
  readonly idempotencyKey: IdempotencyKey;
  readonly semanticFingerprint: string;
  readonly resultRef: PayloadRef;
  readonly authority: ProductAuthorityFence;
}

export interface ThreadUpdateInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly thread: ProductThread;
  readonly expectedRevision: number;
  readonly commandType: string;
  readonly idempotencyKey: IdempotencyKey;
  readonly semanticFingerprint: string;
  readonly resultRef: PayloadRef;
  readonly authority: ProductAuthorityFence;
}

export interface FoldOwnerRunsInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId?: RunId;
  readonly folded: readonly RunId[];
  readonly limit: number;
  readonly now: string;
  readonly whileRunning?: true;
  readonly meantForIt?: true;
}

export type FoldHeadState = "open" | "starting" | "running" | "closed";

export interface FoldOwnerRunsResult {
  readonly head: FoldHeadState;
  readonly runId: RunId | null;
  readonly fromOwner: boolean;
  readonly waitedForOwner: boolean;
  readonly folded: readonly FoldedOwnerMessage[];
}

export type RunSetAsideReason =
  | "owner_message"
  | "waited_for_owner"
  | "reminder"
  | "event"
  | "background_command";

export interface SetRunAsideInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly reason: RunSetAsideReason;
  readonly now: string;
}

export interface MakeWayInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly mainThreadId: ThreadId;
  readonly now: string;
  readonly ownerWaitMs: number;
  readonly reminderWaitMs: number;
  readonly eventWaitMs: number;
  readonly reminderKinds: readonly string[];
  readonly eventsHeldBack: boolean;
}

export interface MakeWayResult {
  readonly setAside: readonly RunId[];
  readonly nextInMs: number | null;
}

export interface RoundFactsQuery {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runIds: readonly RunId[];
}

export interface RoundFacts {
  readonly runId: RunId;
  readonly messageId: MessageId | null;
  readonly forMessageId: MessageId | null;
  readonly receivedAt: string;
  readonly startedAt: string | null;
  readonly claimedAt: string | null;
  readonly waitedForRunId: RunId | null;
  readonly setAside: boolean;
  readonly sourceKind: string | null;
  readonly receipt: OwnerWordsReceiptFacts | null;
  readonly foldedInto: MessageId | null;
  readonly answer: { readonly below: boolean; readonly startedAt: string } | null;
}

export const OWNER_WORDS_MEANT = Object.freeze([
  "this_job",
  "job_done",
  "something_else",
  "not_sure",
] as const);
export type OwnerWordsMeant = (typeof OWNER_WORDS_MEANT)[number];

export interface OwnerWordsReceipt {
  readonly messageId: MessageId;
  readonly jobRunId: RunId;
  readonly meant: OwnerWordsMeant;
  readonly saidAt: string;
  readonly heldAt: string | null;
  readonly heardAt: string | null;
}

export interface OwnerWordsReceiptFacts extends Omit<OwnerWordsReceipt, "messageId"> {
  readonly jobMessageId: MessageId | null;
  readonly jobStatus: ThreadRunSummaryRecord["status"];
}

export interface DecideOwnerWordsInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly messageId: MessageId;
  readonly jobRunId: RunId;
  readonly meant: OwnerWordsMeant;
  readonly saidAt: string;
  readonly now: string;
}

export interface MarkOwnerWordsInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly messageIds: readonly MessageId[];
  readonly now: string;
}

export interface MoveOwnerWordsInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly messageId: MessageId;
  readonly jobRunId: RunId;
  readonly meant: Exclude<OwnerWordsMeant, "not_sure">;
  readonly saidAt: string;
  readonly now: string;
}

export interface OwnerWordsMoved {
  readonly to: "own" | "job_done";
  readonly aboutRunId: RunId;
}

export type UnheardOwnerWords = Pick<OwnerWordsReceipt, "messageId" | "jobRunId" | "meant">;

export interface FoldedOwnerMessage {
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly contentRef: PayloadRef;
  readonly dataClassification: DataClassification;
  readonly position: number;
  readonly viaPhoneVoice?: true;
  readonly viaTalk?: true;
  readonly viaCall?: true;
  readonly chatApp?: string;
}

export interface CarryOwnerWordsInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly fromRunId: RunId;
  readonly runId: RunId;
  readonly now: string;
}

export interface CarriedOwnerWord extends FoldedOwnerMessage {
  readonly threadId: ThreadId;
}

export type CarriedOwnerWords =
  | { readonly state: "not_in_background" | "finished" | "nothing_said" }
  | {
      readonly state: "carried";
      readonly waitingForOwner: boolean;
      readonly words: readonly CarriedOwnerWord[];
    };

export interface RunOwnerMessage {
  readonly messageId: MessageId;
  readonly came: "asked" | "joined" | "passed_on";
}

export interface RetryableQuestion {
  readonly messageId: MessageId;
  readonly contentRef: PayloadRef;
  readonly dataClassification: DataClassification;
  readonly sourceProofRef: string;
  readonly retriedByRunId: RunId | null;
}

export interface AdmitOwnerMessageInput {
  readonly triggerSource?: "user_message" | "schedule" | "external_event";
  readonly modelSelection?: import("./run-execution-source.js").RunModelSelection;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly expectedThreadRevision: number;
  readonly messageId: MessageId;
  readonly turnId: TurnId;
  readonly triggerId: TriggerId;
  readonly runId: RunId;
  readonly sessionId: SessionId;
  readonly idempotencyKey: IdempotencyKey;
  readonly semanticFingerprint: string;
  readonly contentRef: PayloadRef;
  readonly sourceProofRef: string;
  readonly dataClassification: DataClassification;
  readonly occurredAt: string;
  readonly resultRef: PayloadRef;
  readonly authority: ProductAuthorityFence;
  readonly internal?: true;
  readonly visibleAnswer?: true;
  readonly inboxEntryId?: string;
  readonly call?: CallSpeechRef;
  readonly retryOf?: RunId;
  readonly moved?: OwnerWordsMoved;
}

export interface CommitAssistantMessageInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly expectedThreadRevision: number;
  readonly messageId: MessageId;
  readonly turnId: TurnId;
  readonly runId: RunId;
  readonly idempotencyKey: IdempotencyKey;
  readonly semanticFingerprint: string;
  readonly contentRef: PayloadRef;
  readonly dataClassification: DataClassification;
  readonly committedAt: string;
  readonly resultRef: PayloadRef;
  readonly authority: ProductAuthorityFence;
}

export interface ForkThreadInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly sourceThreadId: ThreadId;
  readonly sourceTurnId: TurnId;
  readonly sourceWatermark: number;
  readonly targetThread: ProductThread;
  readonly summaryRefs: readonly PayloadRef[];
  readonly policyRefs: readonly string[];
  readonly idempotencyKey: IdempotencyKey;
  readonly semanticFingerprint: string;
  readonly resultRef: PayloadRef;
  readonly authority: ProductAuthorityFence;
}

export interface ThreadListQuery {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly statuses: readonly ProductThread["status"][];
  readonly pinnedOnly: boolean;
  readonly afterThreadId: ThreadId | null;
  readonly limit: number;
}

export interface ThreadSearchQuery {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly tokenRefs: readonly string[];
  readonly projectionVersion: string;
  readonly statuses: readonly ProductThread["status"][];
  readonly jobStatuses: readonly ("active" | "paused" | "revoked")[];
  readonly updatedAfter: string | null;
  readonly updatedBefore: string | null;
  readonly afterThreadId: ThreadId | null;
  readonly limit: number;
}

export interface ThreadSearchProjectionInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly sequence: number;
  readonly dataClassification: DataClassification;
  readonly tokenRefs: readonly string[];
  readonly projectionVersion: string;
}

export interface ThreadContextSnapshotQuery {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly afterSequence: number;
  readonly limit: number;
}

export interface ThreadContextSnapshot {
  readonly thread: ProductThread;
  readonly messages: readonly ProductThreadMessage[];
  readonly runStates: readonly ProductContextRunState[];
  readonly runtimeHistory?: import("./context-projection.js").ProductContextEnvelopeV1["runtimeHistory"];
  readonly sourceWatermark: number | null;
  readonly setAsides: readonly ProductContextSetAside[];
  readonly lateResults: readonly LateResult[];
}

export interface LateResult {
  readonly messageId: MessageId;
  readonly question: ProductContextQuestion | null;
}

export interface ThreadCommittedMessagesByIdsQuery {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly messageIds: readonly MessageId[];
}

export interface ThreadRunAnswersQuery {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly runIds: readonly RunId[];
}

export interface ThreadTitleSearchProjectionInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly titleRevision: number;
  readonly dataClassification: DataClassification;
  readonly tokenRefs: readonly string[];
  readonly projectionVersion: string;
}

export interface ThreadTaskBinding {
  readonly taskId: string;
  readonly revision: number;
  readonly threadId: ThreadId;
  readonly status: "active" | "paused" | "cancelled";
}

export interface ThreadDeletionImpact {
  readonly threadId: ThreadId;
  readonly threadRevision: number;
  readonly associatedTasks: readonly ThreadTaskBinding[];
  readonly activeTaskIds: readonly string[];
}

export interface ThreadRunBackgroundSummary {
  readonly count: number;
  readonly startedAt: string;
  readonly deadlineAt: string;
}

export interface ThreadRunBackgroundCommand {
  readonly taskRef: string;
  readonly commandRef: string | null;
  readonly outputRef: string | null;
  readonly startedAt: string;
  readonly deadlineAt: string;
  readonly endedAt: string | null;
  readonly outcome: "completed" | "failed" | "stopped" | "timed_out" | "interrupted" | null;
  readonly noticeRunId: string | null;
}

export interface ThreadRunSummaryRecord {
  readonly runId: RunId;
  readonly revision: number;
  readonly status: RunStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly setAside: boolean;
  readonly background: ThreadRunBackgroundSummary | null;
  readonly backgroundCommands: readonly ThreadRunBackgroundCommand[];
}

export interface ThreadRunSelection {
  readonly unfinished?: true;
  readonly changedSince?: string;
  readonly runIds?: readonly RunId[];
  readonly started?: { readonly after: string | null; readonly through: string | null };
}

export interface ThreadGatewayEventRecord {
  readonly cursorSequence: number;
  readonly cursor: string;
  readonly eventId: string;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly authority: ProductAuthorityFence;
  readonly threadId: ThreadId;
  readonly revision: number;
  readonly causationCommandId: string;
  readonly eventType: string;
  readonly payloadRef: PayloadRef | null;
  readonly occurredAt: string;
}

export type ThreadTaskResolution =
  | { readonly action: "pause" }
  | { readonly action: "cancel" }
  | { readonly action: "rebind"; readonly targetThreadId: ThreadId };

export interface ResolveThreadTaskInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly taskId: string;
  readonly expectedTaskRevision: number;
  readonly resolution: ThreadTaskResolution;
  readonly reasonCode: string;
  readonly idempotencyKey: IdempotencyKey;
  readonly semanticFingerprint: string;
  readonly resultRef: PayloadRef;
  readonly resolvedAt: string;
  readonly authority: ProductAuthorityFence;
}

export interface RequestThreadDeletionInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly expectedThreadRevision: number;
  readonly mode: "trash" | "permanent";
  readonly reasonCode: string;
  readonly authorizationRef: string | null;
  readonly recentAuthenticationRef: string | null;
  readonly idempotencyKey: IdempotencyKey;
  readonly semanticFingerprint: string;
  readonly resultRef: PayloadRef;
  readonly requestedAt: string;
  readonly authority: ProductAuthorityFence;
}

export interface ThreadDetailSnapshotQuery {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly afterSequence: number;
  readonly limit: number;
  readonly runs?: "page";
}

export interface ThreadDetailSnapshot {
  readonly thread: ProductThread;
  readonly messages: readonly ProductThreadMessage[];
  readonly saidInMainChat: readonly ProductThreadMessage[];
  readonly runs: readonly ThreadRunSummaryRecord[];
}

export interface ClaimMainThreadInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly claimedAt: string;
}

export interface PostAgentMessageInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly idempotencyKey: IdempotencyKey;
  readonly semanticFingerprint: string;
  readonly contentRef: PayloadRef;
  readonly dataClassification: DataClassification;
  readonly committedAt: string;
  readonly resultRef: PayloadRef;
  readonly authority: ProductAuthorityFence;
  readonly afterRunEnded?: true;
  readonly role?: "system";
}

export interface CallSpeechRef {
  readonly callId: string;
  readonly notesRef: PayloadRef | null;
}

export interface KeepCallLinesInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly callId: string;
  readonly lines: readonly {
    readonly messageId: MessageId;
    readonly role: "owner" | "agent";
    readonly contentRef: PayloadRef;
    readonly notesRef: PayloadRef | null;
    readonly cut: boolean;
    readonly dataClassification: DataClassification;
  }[];
  readonly saidAt: string;
  readonly idempotencyKey: IdempotencyKey;
  readonly semanticFingerprint: string;
  readonly authority: ProductAuthorityFence;
}

export interface StopCallReadingInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly callId: string;
  readonly messageId: MessageId;
  readonly lastWordsRef: PayloadRef;
  readonly stoppedAt: string;
  readonly idempotencyKey: IdempotencyKey;
  readonly semanticFingerprint: string;
  readonly authority: ProductAuthorityFence;
}

export interface CallSpeechRecord extends CallSpeechRef {
  readonly messageId: MessageId;
  readonly cut: boolean;
}

export interface CallTalkLine {
  readonly messageId: MessageId;
  readonly role: "owner" | "agent";
  readonly contentRef: PayloadRef;
  readonly dataClassification: DataClassification;
}

export interface ThreadMessageSpansQuery {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly spans: readonly {
    readonly threadId: ThreadId;
    readonly afterSequence: number;
    readonly limit: number;
  }[];
}

export interface ThreadRepositoryPort {
  readDetailSnapshot(query: ThreadDetailSnapshotQuery): Promise<ThreadDetailSnapshot | undefined>;
  create(
    input: ThreadCreateInput,
  ): Promise<{ thread: ProductThread; receipt: ThreadMutationReceipt }>;
  read(ownerId: OwnerId, agentId: AgentId, threadId: ThreadId): Promise<ProductThread | undefined>;
  update(
    input: ThreadUpdateInput,
  ): Promise<{ thread: ProductThread; receipt: ThreadMutationReceipt }>;
  findReceipt(
    ownerId: OwnerId,
    agentId: AgentId,
    idempotencyKey: IdempotencyKey,
  ): Promise<ThreadMutationReceipt | undefined>;
  admitOwnerMessage(input: AdmitOwnerMessageInput): Promise<{
    thread: ProductThread;
    message: ProductThreadMessage;
    receipt: ThreadMutationReceipt;
  }>;
  foldOwnerRuns(input: FoldOwnerRunsInput): Promise<FoldOwnerRunsResult>;
  setRunAside(input: SetRunAsideInput): Promise<boolean>;
  makeWay(input: MakeWayInput): Promise<MakeWayResult>;
  listSetAside(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly runIds: readonly RunId[];
  }): Promise<readonly RunId[]>;
  listRoundsInBackground(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
  ): Promise<readonly ThreadRunSummaryRecord[]>;
  readRoundFacts(query: RoundFactsQuery): Promise<readonly RoundFacts[]>;
  noteAnswerStarted(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly runId: RunId;
    readonly startedAt: string;
  }): Promise<void>;
  decideOwnerWords(input: DecideOwnerWordsInput): Promise<void>;
  markOwnerWords(
    input: MarkOwnerWordsInput & { readonly as: "held" | "heard" },
  ): Promise<readonly OwnerWordsReceipt[]>;
  moveOwnerWords(input: MoveOwnerWordsInput): Promise<{ readonly takenFrom: RunId | null }>;
  readTakenBackOwnerWords(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly runId: RunId;
  }): Promise<readonly CarriedOwnerWord[]>;
  unheardOwnerWords(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly runId: RunId;
  }): Promise<readonly UnheardOwnerWords[]>;
  passOnOwnerRun(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly runId: RunId;
    readonly now: string;
  }): Promise<boolean>;
  unfoldOwnerRun(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly runId: RunId;
    readonly foldedRunId: RunId;
  }): Promise<boolean>;
  readFoldedOwnerMessages(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly runId: RunId;
  }): Promise<readonly FoldedOwnerMessage[]>;
  carryOwnerWords(input: CarryOwnerWordsInput): Promise<CarriedOwnerWords>;
  readRunOwnerMessages(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly runId: RunId;
  }): Promise<readonly RunOwnerMessage[]>;
  readCarriedOwnerWords(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly runId: RunId;
  }): Promise<readonly CarriedOwnerWord[]>;
  readRetryableQuestion(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly moved?: true;
  }): Promise<RetryableQuestion | undefined>;
  commitAssistantMessage(input: CommitAssistantMessageInput): Promise<{
    thread: ProductThread;
    message: ProductThreadMessage;
    receipt: ThreadMutationReceipt;
  }>;
  fork(input: ForkThreadInput): Promise<{ thread: ProductThread; receipt: ThreadMutationReceipt }>;
  list(query: ThreadListQuery): Promise<readonly ProductThread[]>;
  listMessages(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
    afterSequence: number,
    limit: number,
  ): Promise<readonly ProductThreadMessage[]>;
  listMessageSpans(
    query: ThreadMessageSpansQuery,
  ): Promise<readonly (readonly ProductThreadMessage[])[]>;
  readContextSnapshot(
    query: ThreadContextSnapshotQuery,
  ): Promise<ThreadContextSnapshot | undefined>;
  readLatestRuntimeHistory(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
  ): Promise<ThreadContextSnapshot["runtimeHistory"]>;
  readRuntimeHistoryBefore(
    ownerId: OwnerId,
    agentId: AgentId,
    runId: RunId,
  ): Promise<ThreadContextSnapshot["runtimeHistory"]>;
  readCommittedMessagesByIds(
    query: ThreadCommittedMessagesByIdsQuery,
  ): Promise<readonly ProductThreadMessage[]>;
  listRunAnswers(query: ThreadRunAnswersQuery): Promise<readonly ProductThreadMessage[]>;
  listRuns(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
    only?: ThreadRunSelection,
  ): Promise<readonly ThreadRunSummaryRecord[]>;
  listGatewayEvents(
    ownerId: OwnerId,
    agentId: AgentId,
    afterCursor: string | null,
    limit: number,
  ): Promise<readonly ThreadGatewayEventRecord[]>;
  hasCommittedTurn(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
    turnId: TurnId,
    atOrBeforeWatermark: number,
  ): Promise<boolean>;
  projectSearch(input: ThreadSearchProjectionInput): Promise<void>;
  projectTitleSearch(input: ThreadTitleSearchProjectionInput): Promise<void>;
  search(query: ThreadSearchQuery): Promise<readonly ProductThread[]>;
  inspectDeletionImpact(
    ownerId: OwnerId,
    agentId: AgentId,
    threadId: ThreadId,
  ): Promise<ThreadDeletionImpact>;
  resolveDeletionTask(input: ResolveThreadTaskInput): Promise<{
    impact: ThreadDeletionImpact;
    task: ThreadTaskBinding;
    receipt: ThreadMutationReceipt;
  }>;
  readMain(ownerId: OwnerId, agentId: AgentId): Promise<ThreadId | undefined>;
  claimMain(input: ClaimMainThreadInput): Promise<ThreadId>;
  readRunThought(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
  }): Promise<{ readonly contentRef: PayloadRef } | undefined>;
  postAgentMessage(input: PostAgentMessageInput): Promise<{
    thread: ProductThread;
    message: ProductThreadMessage;
    receipt: ThreadMutationReceipt;
  }>;
  keepCallLines(input: KeepCallLinesInput): Promise<ThreadMutationReceipt>;
  stopCallReading(input: StopCallReadingInput): Promise<ThreadMutationReceipt>;
  readCallSpeech(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly messageIds: readonly MessageId[];
  }): Promise<readonly CallSpeechRecord[]>;
  readCallTalkBefore(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly messageId: MessageId;
  }): Promise<readonly CallTalkLine[]>;
  requestDeletion(input: RequestThreadDeletionInput): Promise<{
    thread: ProductThread;
    impact: ThreadDeletionImpact;
    receipt: ThreadMutationReceipt;
  }>;
}
