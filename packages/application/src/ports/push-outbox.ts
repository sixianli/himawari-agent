import type { AgentId, OwnerId } from "@himawari-agent/domain";

export const PUSH_LOCALES = ["zh-CN", "en", "ja"] as const;
export type PushLocale = (typeof PUSH_LOCALES)[number];
export type PushKind = "reminder" | "approval" | "run";
export type PushAttemptStatus = "pending" | "sent" | "suppressed" | "expired" | "gone" | "failed";

export interface PushOutboxScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export interface PushOutboxItem extends PushOutboxScope {
  readonly sourceKey: string;
  readonly kind: PushKind;
  readonly sourceRef: string;
  readonly threadId: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly deferUntil?: string | null;
}

export interface PushAttempt {
  readonly sourceKey: string;
  readonly subscriptionId: string;
  readonly status: PushAttemptStatus;
  readonly attempts: number;
  readonly nextAttemptAt: string | null;
  readonly lastCode: string | null;
  readonly updatedAt: string;
}

export interface PushFinishedRun {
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

export interface PushOutboxStorePort {
  readKinds(input: PushOutboxScope): Promise<readonly PushKind[]>;
  setKind(
    input: PushOutboxScope & {
      readonly kind: PushKind;
      readonly enabled: boolean;
      readonly now: string;
    },
  ): Promise<readonly PushKind[]>;
  readCursor(input: PushOutboxScope & { readonly source: "finished-runs" }): Promise<string | null>;
  enqueue(
    input: PushOutboxScope & {
      readonly items: readonly PushOutboxItem[];
      readonly cursor: { readonly source: "finished-runs"; readonly value: string } | null;
      readonly now: string;
    },
  ): Promise<number>;
  listRecent(
    input: PushOutboxScope & { readonly since: string; readonly limit: number },
  ): Promise<readonly PushOutboxItem[]>;
  deferItem(
    input: PushOutboxScope & {
      readonly sourceKey: string;
      readonly deferUntil: string;
      readonly expiresAt: string;
      readonly ruleRefs: readonly string[];
      readonly now: string;
    },
  ): Promise<boolean>;
  listFinishedRuns(
    input: PushOutboxScope & { readonly afterCursor: string; readonly limit: number },
  ): Promise<readonly PushFinishedRun[]>;
  prune(
    input: PushOutboxScope & { readonly expiredBefore: string; readonly limit: number },
  ): Promise<number>;
}
