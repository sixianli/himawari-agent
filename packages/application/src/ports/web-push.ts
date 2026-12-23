import type { AgentId, OwnerId } from "@himawari-agent/domain";

export const WEB_PUSH_LOCALES = ["zh-CN", "en", "ja"] as const;
export type WebPushLocale = (typeof WEB_PUSH_LOCALES)[number];
export type WebPushKind = "reminder" | "approval" | "run";
export type WebPushAttemptStatus =
  | "pending"
  | "sent"
  | "suppressed"
  | "expired"
  | "gone"
  | "failed";

export interface WebPushScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export interface WebPushOutboxItem extends WebPushScope {
  readonly sourceKey: string;
  readonly kind: WebPushKind;
  readonly sourceRef: string;
  readonly threadId: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly deferUntil?: string | null;
}

export interface WebPushAttempt {
  readonly sourceKey: string;
  readonly subscriptionId: string;
  readonly status: WebPushAttemptStatus;
  readonly attempts: number;
  readonly nextAttemptAt: string | null;
  readonly lastCode: string | null;
  readonly updatedAt: string;
}

export const WEB_PUSH_REACTIONS = ["opened", "dismissed"] as const;
export type WebPushReaction = (typeof WEB_PUSH_REACTIONS)[number];

export interface WebPushReactionEvent {
  readonly tag: string;
  readonly reaction: WebPushReaction;
  readonly occurredAt: string;
}

export interface WebPushFeedback {
  readonly sourceKey: string;
  readonly tag: string;
  readonly kind: WebPushKind;
  readonly sourceRef: string;
  readonly threadId: string | null;
  readonly channel: "web_push" | "apns";
  readonly firstSentAt: string;
  readonly devices: number;
  readonly openedAt: string | null;
  readonly dismissedAt: string | null;
}

export interface WebPushFinishedRun {
  readonly runId: string;
  readonly threadId: string;
  readonly status: "completed" | "failed";
  readonly resultUnconfirmed: boolean;
  readonly startedBy: "user_message" | "schedule" | "external_event";
  readonly answersOwner: boolean;
  readonly replyMessageId: string | null;
  readonly finishedAt: string;
  readonly cursor: string;
}

export interface WebPushStorePort {
  readKinds(input: WebPushScope): Promise<readonly WebPushKind[]>;
  setKind(
    input: WebPushScope & {
      readonly kind: WebPushKind;
      readonly enabled: boolean;
      readonly now: string;
    },
  ): Promise<readonly WebPushKind[]>;
  readCursor(input: WebPushScope & { readonly source: "finished-runs" }): Promise<string | null>;
  enqueue(
    input: WebPushScope & {
      readonly items: readonly WebPushOutboxItem[];
      readonly cursor: { readonly source: "finished-runs"; readonly value: string } | null;
      readonly now: string;
    },
  ): Promise<number>;
  listRecent(
    input: WebPushScope & { readonly since: string; readonly limit: number },
  ): Promise<readonly WebPushOutboxItem[]>;
  deferItem(
    input: WebPushScope & {
      readonly sourceKey: string;
      readonly deferUntil: string;
      readonly expiresAt: string;
      readonly ruleRefs: readonly string[];
      readonly now: string;
    },
  ): Promise<boolean>;
  recordReactions(
    input: WebPushScope & {
      readonly reactions: readonly WebPushReactionEvent[];
      readonly now: string;
    },
  ): Promise<number>;
  listFeedback(
    input: WebPushScope & { readonly sentFrom: string; readonly limit: number },
  ): Promise<readonly WebPushFeedback[]>;
  listFinishedRuns(
    input: WebPushScope & { readonly afterCursor: string; readonly limit: number },
  ): Promise<readonly WebPushFinishedRun[]>;
  prune(
    input: WebPushScope & { readonly expiredBefore: string; readonly limit: number },
  ): Promise<number>;
}
