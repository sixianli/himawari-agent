import type {
  AgentId,
  MessageId,
  OwnerId,
  RunId,
  SessionId,
  ThreadId,
  TriggerId,
  VoiceHeardAloud,
} from "@himawari-agent/domain";
import type { DataClassification, PayloadRef } from "./common.js";

export const RUN_THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export type RunThinkingLevel = (typeof RUN_THINKING_LEVELS)[number];
export interface RunModelSelection {
  readonly modelRef: string;
  readonly thinkingLevel: RunThinkingLevel | null;
  readonly inherited?: true;
}

export interface RunExecutionSource {
  readonly modelSelection?: RunModelSelection;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly sessionId: SessionId;
  readonly threadId: ThreadId | null;
  readonly triggerId: TriggerId;
  readonly sourceType: "user_message" | "schedule" | "external_event";
  readonly sourceId: string;
  readonly payloadRef: PayloadRef;
  readonly dataClassification: DataClassification;
  readonly occurredAt: string;
  readonly viaPhoneVoice?: true;
  readonly viaTalk?: true;
  readonly viaCall?: true;
  readonly aloud?: VoiceHeardAloud;
  readonly chatApp?: string;
  readonly retryOf?: {
    readonly runId: RunId;
    readonly messageId: MessageId;
    readonly moved?: {
      readonly to: "own" | "job_done";
      readonly askedRef: PayloadRef | null;
    };
  };
}

export interface RunExecutionSourcePort {
  read(runId: RunId): Promise<RunExecutionSource | undefined>;
}
