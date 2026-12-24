import type { OwnerRuleScope } from "./owner-rules.js";

export type InboxStatus = "queued" | "running" | "done" | "failed";

export interface StoredInboxEvent {
  readonly id: string;
  readonly sourceKind: string;
  readonly sourceRef: string;
  readonly sourceVersion: string;
  readonly externalContent: boolean;
  readonly fromOwner: boolean;
  readonly priority: number;
  readonly threadId: string | null;
  readonly subthreadId: string | null;
  readonly summaryRef: string | null;
  readonly status: InboxStatus;
  readonly outcome: string | null;
  readonly reasonCode: string | null;
  readonly runId: string | null;
  readonly attempts: number;
  readonly failures: number;
  readonly notBefore: string | null;
  readonly chatApp?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export { OWNER_INBOX_PRIORITY, OWNER_MESSAGE_INBOX_KIND } from "@himawari-agent/domain";

export interface InboxConversation {
  readonly threadId: string | null;
  readonly fromOwner: boolean;
}

export type InboxEnqueueOutcome =
  | { readonly outcome: "queued"; readonly entry: StoredInboxEvent }
  | { readonly outcome: "duplicate"; readonly entry: StoredInboxEvent };

export interface InboxUsage {
  readonly queued: number;
  readonly running: number;
  readonly byStatus: Readonly<Record<string, number>>;
}

export interface InboxUnhandledGroup {
  readonly sourceKind: string;
  readonly reasonCode: string;
  readonly count: number;
  readonly latestAt: string;
}

export interface InboxUnhandled {
  readonly count: number;
  readonly groups: readonly InboxUnhandledGroup[];
}

export interface InboxStorePort {
  enqueue(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly sourceKind: string;
      readonly sourceRef: string;
      readonly sourceVersion: string;
      readonly externalContent: boolean;
      readonly fromOwner: boolean;
      readonly priority: number;
      readonly threadId: string | null;
      readonly subthreadId?: string | null;
      readonly summaryRef: string;
      readonly now: string;
    },
  ): Promise<InboxEnqueueOutcome>;
  claimBatch(
    input: OwnerRuleScope & {
      readonly now: string;
      readonly limit: number;
      readonly skip?: readonly InboxConversation[];
      readonly fromOwnerOnly?: boolean;
    },
  ): Promise<readonly StoredInboxEvent[]>;
  finish(
    input: OwnerRuleScope & {
      readonly ids: readonly string[];
      readonly to: "done" | "failed";
      readonly outcome: string | null;
      readonly reasonCode: string;
      readonly runId: string | null;
      readonly now: string;
    },
  ): Promise<number>;
  noteRun(
    input: OwnerRuleScope & {
      readonly ids: readonly string[];
      readonly runId: string;
      readonly now: string;
    },
  ): Promise<number>;
  release(
    input: OwnerRuleScope & {
      readonly ids: readonly string[];
      readonly failed: boolean;
      readonly keepRun?: boolean;
      readonly retryAt: string | null;
      readonly now: string;
    },
  ): Promise<number>;
  unhandled(input: OwnerRuleScope & { readonly limit: number }): Promise<InboxUnhandled>;
  releaseRunning(
    input: OwnerRuleScope & { readonly sourceKinds: readonly string[]; readonly now: string },
  ): Promise<number>;
  recoverStalled(
    input: OwnerRuleScope & {
      readonly stalledBefore: string;
      readonly inHand: readonly string[];
      readonly maxAttempts: number;
      readonly now: string;
    },
  ): Promise<number>;
  usage(input: OwnerRuleScope): Promise<InboxUsage>;
  settledSummaries(
    input: OwnerRuleScope & { readonly limit: number },
  ): Promise<readonly { readonly id: string; readonly summaryRef: string }[]>;
  summaryReferenced(input: OwnerRuleScope & { readonly summaryRef: string }): Promise<boolean>;
  clearSummary(
    input: OwnerRuleScope & { readonly id: string; readonly summaryRef: string },
  ): Promise<boolean>;
  recordUrgency(
    input: OwnerRuleScope & {
      readonly messageId: string;
      readonly urgency: MessageUrgency;
      readonly now: string;
    },
  ): Promise<void>;
  readUrgency(
    input: OwnerRuleScope & { readonly messageIds: readonly string[] },
  ): Promise<Readonly<Record<string, MessageUrgency>>>;
}

export const MESSAGE_URGENCIES = ["low", "normal", "high"] as const;
export type MessageUrgency = (typeof MESSAGE_URGENCIES)[number];

export function isMessageUrgency(value: unknown): value is MessageUrgency {
  return typeof value === "string" && (MESSAGE_URGENCIES as readonly string[]).includes(value);
}
