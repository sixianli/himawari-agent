import type { PushLocale } from "./push-outbox.js";

export type PushLanding =
  | {
      readonly to: "message";
      readonly messageId: string;
      readonly threadId?: string;
      readonly projectId?: string;
    }
  | {
      readonly to: "run";
      readonly runId: string;
      readonly threadId: string;
      readonly projectId?: string;
    }
  | { readonly to: "approval"; readonly approvalRequestId: string }
  | { readonly to: "tasks" }
  | { readonly to: "device"; readonly deviceId: string }
  | { readonly to: "data_export" }
  | { readonly to: "vault" }
  | { readonly to: "agent_grant" }
  | { readonly to: "device_action" };

export type LockScreenReason = "needs_you" | "waiting_for_it";

export type PushReason = LockScreenReason | "settled";

export type OwnerNoticeReach = PushReason | "chat_only";

export function interruptionOf(
  reason: PushReason,
  ringing: "active" | "time-sensitive" | "passive",
): { readonly sound?: "default"; readonly "interruption-level": string } {
  return reason === "settled"
    ? { "interruption-level": "passive" }
    : { sound: "default", "interruption-level": ringing };
}

const OVER = "over-";

export function systemNoticeId(tag: string, reason: PushReason): string {
  return `${reason === "settled" ? OVER : "standing-"}${tag}`;
}

export function isOverSystemNotice(notificationId: string): boolean {
  return notificationId.startsWith(OVER);
}

export interface OwnerNoticeWords {
  readonly title: string;
  readonly body: string;
}

export interface OwnerNotice {
  readonly id: string;
  readonly at: string;
  readonly words: Readonly<Record<PushLocale, OwnerNoticeWords>>;
}

export interface OwnerNoticeOccurrence {
  readonly kind: string;
  readonly occurrence: string;
  readonly at: string;
  readonly words: (locale: PushLocale) => OwnerNoticeWords;
}

export function ownerNoticeMessageId(noticeId: string): string {
  return `message:notice:${noticeId}`;
}
