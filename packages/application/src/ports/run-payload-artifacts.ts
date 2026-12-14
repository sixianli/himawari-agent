import type { AgentId, OwnerId, ProductAuthorityFence, RunId } from "@himawari-agent/domain";
import type { DataClassification, PayloadRef } from "./common.js";
import type { PayloadRecord } from "./observability.js";
import type { AuthorityFence } from "./persistence.js";
import { type RunArtifactKey, runArtifactKey } from "./run-artifact-registry.js";

export const RUN_PAYLOAD_ARTIFACT_PURPOSES = [
  "trace",
  "runtime_history",
  "context",
  "final_answer",
  "worker_result",
] as const;

export type RunPayloadArtifactPurpose = (typeof RUN_PAYLOAD_ARTIFACT_PURPOSES)[number];

export const TOOL_DISPLAY_IMAGE_MEDIA_TYPES = ["image/jpeg", "image/png"] as const;

export function toolDisplayImageKey(runId: string, toolCallId: string): RunArtifactKey {
  return runArtifactKey("runtime-tool-display-image", JSON.stringify([runId, toolCallId]));
}

export interface RunPayloadArtifactAuthority {
  readonly product: ProductAuthorityFence;
  readonly lease: AuthorityFence;
}

export interface RunPayloadArtifactLookupInput {
  readonly runId: RunId;
  readonly purpose: RunPayloadArtifactPurpose;
  readonly operationKey: RunArtifactKey;
}

export interface RunPayloadArtifact extends RunPayloadArtifactLookupInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly payloadRef: PayloadRef;
  readonly contentDigest: string;
  readonly contentType: string;
  readonly dataClassification: DataClassification;
  readonly createdAt: string;
}

export interface RunPayloadArtifactCommitInput extends RunPayloadArtifactLookupInput {
  readonly payload: PayloadRecord;
}

export interface RunPayloadArtifactCommitResult {
  readonly ref: PayloadRef;
  readonly replayed: boolean;
  readonly artifact: RunPayloadArtifact;
}

export interface ConversationItem {
  readonly position: number;
  readonly messageRunId: RunId;
  readonly operationKey: string;
}

export interface ConversationAppendInput {
  readonly runId: RunId;
  readonly segmentId: string;
  readonly parent?: { readonly segmentId: string; readonly length: number };
  readonly items: readonly ConversationItem[];
  readonly length: number;
  readonly dataClassification: DataClassification;
  readonly baseRunId?: RunId;
  readonly coveredRunIds: readonly RunId[];
}

export interface ConversationListItem extends ConversationItem {
  readonly payloadRef: PayloadRef;
  readonly dataClassification: DataClassification;
}

export interface ConversationList {
  readonly items: readonly ConversationListItem[];
  readonly coveredRunIds: readonly RunId[];
}

export interface ConversationHead {
  readonly runId: RunId;
  readonly segmentId: string;
  readonly length: number;
  readonly dataClassification: DataClassification;
}

export interface RunPayloadArtifactPort {
  lookup(input: RunPayloadArtifactLookupInput): Promise<RunPayloadArtifact | undefined>;
  commit(input: RunPayloadArtifactCommitInput): Promise<RunPayloadArtifactCommitResult>;
  appendConversation(input: ConversationAppendInput): Promise<ConversationHead>;
  readConversation(head: ConversationHead): Promise<ConversationList>;
  conversationHead(runId: RunId): Promise<ConversationHead | undefined>;
}
