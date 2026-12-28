import type { OwnerRuleScope } from "./owner-rules.js";

export const TOOL_RECOVERY_STATUSES = Object.freeze([
  "waiting",
  "recovered",
  "expired",
  "cancelled",
] as const);
export type ToolRecoveryStatus = (typeof TOOL_RECOVERY_STATUSES)[number];

export interface ToolRecoveryWait {
  readonly id: string;
  readonly messageId: string;
  readonly threadId: string;
  readonly messageRef: string;
  readonly tool: string;
  readonly contentRef: string;
  readonly status: ToolRecoveryStatus;
  readonly expiresAt: string;
  readonly tries: number;
  readonly trying: boolean;
  readonly nextTryAt: string;
  readonly toldAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

type One = OwnerRuleScope & { readonly id: string; readonly now: string };

export interface ToolRecoveryStorePort {
  wait(
    input: One & {
      readonly messageId: string;
      readonly tool: string;
      readonly contentRef: string;
      readonly expiresAt: string;
      readonly nextTryAt: string;
    },
  ): Promise<ToolRecoveryWait | "message_not_owners">;
  read(input: OwnerRuleScope & { readonly id: string }): Promise<ToolRecoveryWait | undefined>;
  list(
    input: OwnerRuleScope & {
      readonly statuses: readonly ToolRecoveryStatus[];
      readonly limit: number;
    },
  ): Promise<readonly ToolRecoveryWait[]>;
  open(input: OwnerRuleScope & { readonly limit: number }): Promise<readonly ToolRecoveryWait[]>;
  startTry(input: One): Promise<ToolRecoveryWait | undefined>;
  endTry(
    input: One & { readonly worked: boolean; readonly nextTryAt: string },
  ): Promise<ToolRecoveryWait | undefined>;
  hurry(
    input: OwnerRuleScope & {
      readonly tool: string;
      readonly untouchedSince: string;
      readonly now: string;
    },
  ): Promise<number>;
  expire(input: OwnerRuleScope & { readonly now: string }): Promise<number>;
  cancel(input: One): Promise<ToolRecoveryWait | undefined>;
  noteTold(input: One): Promise<void>;
}
