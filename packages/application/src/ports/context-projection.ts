import type {
  AgentId,
  MessageId,
  OwnerId,
  RunId,
  RunStatus,
  SessionId,
  ThreadId,
} from "@himawari-agent/domain";
import { isDataClassification, RUN_STATUSES } from "@himawari-agent/domain";
import type { DataClassification, PayloadRef } from "./common.js";
import type { MemoryDates } from "./memory-dates.js";
import { type RunArtifactKey, runArtifactKey } from "./run-artifact-registry.js";
import type { ConversationHead } from "./run-payload-artifacts.js";
import type { RuntimeHistoryReference } from "./runtime-history.js";

export type ProductContextTriggerSource = "user_message" | "schedule" | "external_event";

export type ProductContextMessageRole = "owner" | "agent" | "system";

export interface ProductContextRunState {
  readonly runId: RunId;
  readonly status: RunStatus;
}

export function isProductContextRunState(value: unknown): value is ProductContextRunState {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record["runId"] === "string" &&
    record["runId"].trim().length > 0 &&
    typeof record["status"] === "string" &&
    (RUN_STATUSES as readonly string[]).includes(record["status"])
  );
}

export interface ProductContextHistoryItem {
  readonly messageId: MessageId;
  readonly role: ProductContextMessageRole;
  readonly contentRef: PayloadRef;
  readonly occurredAt: string;
  readonly dataClassification: DataClassification;
  readonly runState?: ProductContextRunState;
  readonly late?: {
    readonly question: ProductContextQuestion | null;
    readonly step?: StepLeftOpen;
  };
}

export interface StepLeftOpen {
  readonly leftAt: ConversationHead;
  readonly doneAt: ConversationHead;
}

export interface ProductContextQuestion {
  readonly messageId: MessageId;
  readonly contentRef: PayloadRef;
  readonly dataClassification: DataClassification;
}

export interface ProductContextSetAside {
  readonly runState: ProductContextRunState;
  readonly question: ProductContextQuestion | null;
}

export interface ProductContextPrompt {
  readonly id: string;
  readonly sourceType: ProductContextTriggerSource;
  readonly payloadRef: PayloadRef;
  readonly occurredAt: string;
}

export interface ProductContextSystemPolicyRef {
  readonly ref: string;
  readonly payloadRef: PayloadRef;
  readonly kind: "policy" | "answer-locale";
}

export type ProductContextBlockKind =
  | "owner-rules"
  | "owner-profile"
  | "memory-snapshot"
  | "memory-changes"
  | "owner-agenda"
  | "memory"
  | "conversation-recall"
  | "capability-summary"
  | "background-jobs"
  | "runtime-environment";

export const TURN_SEARCH_RESULT_KINDS: ReadonlySet<string> = new Set<ProductContextBlockKind>([
  "memory",
  "conversation-recall",
]);

export const RUNTIME_ENVIRONMENT_BLOCK_REF = "runtime-environment";
export const CONVERSATION_RECALL_BLOCK_REF = "conversation-recall";
export const BACKGROUND_JOBS_BLOCK_REF = "background-jobs";

export interface ProductContextBlock {
  readonly kind: ProductContextBlockKind;
  readonly ref: string;
  readonly payloadRef: PayloadRef;
  readonly sourceRef?: string;
  readonly dataClassification: DataClassification;
  readonly dates?: MemoryDates;
}

export interface ProductContextEnvelopeV1 {
  readonly schemaVersion: "context.v1";
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly sessionId: SessionId;
  readonly threadId: ThreadId | null;
  readonly runId: RunId;
  readonly formedAt: string;
  readonly sourceWatermark: number | null;
  readonly policyVersion: string;
  readonly history: readonly ProductContextHistoryItem[];
  readonly runtimeHistory?: {
    readonly reference: RuntimeHistoryReference;
    readonly runState: ProductContextRunState;
  };
  readonly setAsides?: readonly ProductContextSetAside[];
  readonly prompt: ProductContextPrompt;
  readonly systemPolicyRefs: readonly ProductContextSystemPolicyRef[];
  readonly contextBlocks: readonly ProductContextBlock[];
  readonly needsMoreThought?: true;
}

function isProductContextQuestion(value: unknown): value is ProductContextQuestion {
  if (typeof value !== "object" || value === null) return false;
  const { messageId, contentRef, dataClassification } = value as Record<string, unknown>;
  return (
    typeof messageId === "string" &&
    messageId.length > 0 &&
    typeof contentRef === "string" &&
    contentRef.length > 0 &&
    isDataClassification(dataClassification)
  );
}

export function isLateMark(value: unknown): value is ProductContextHistoryItem["late"] {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null || !("question" in value)) return false;
  return value.question === null || isProductContextQuestion(value.question);
}

export function isProductContextSetAsides(
  value: unknown,
): value is ProductContextEnvelopeV1["setAsides"] {
  if (value === undefined) return true;
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        typeof item === "object" &&
        item !== null &&
        "runState" in item &&
        "question" in item &&
        isProductContextRunState(item.runState) &&
        (item.question === null || isProductContextQuestion(item.question)),
    )
  );
}

export function contextArtifactOperationKey(runId: RunId): RunArtifactKey {
  return runArtifactKey("context", runId);
}
