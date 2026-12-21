import type { AgentId, MessageId, OwnerId, ThreadId } from "@himawari-agent/domain";
import type { DataClassification, PayloadRef } from "./common.js";

export interface ThreadMessageRecord {
  readonly id: MessageId;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly threadId: ThreadId;
  readonly revision: number;
  readonly sequence: number;
  readonly role: "owner" | "agent" | "system";
  readonly contentRef: PayloadRef;
  readonly dataClassification: DataClassification;
  readonly committedAt: string;
}

export interface ThreadMessageStorePort {
  append(
    message: Omit<ThreadMessageRecord, "revision">,
    expectedThreadRevision: number,
  ): Promise<ThreadMessageRecord>;
  list(
    threadId: ThreadId,
    afterSequence: number,
    limit: number,
  ): Promise<readonly ThreadMessageRecord[]>;
}
