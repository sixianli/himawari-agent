import type { OwnerRuleScope } from "./owner-rules.js";

export interface MailAllowanceStorePort {
  rememberFree(input: {
    readonly month: string;
    readonly free: number;
    readonly now: string;
  }): Promise<void>;
  freeIn(input: { readonly month: string }): Promise<number | undefined>;
  reserve(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly month: string;
      readonly mails: number;
      readonly free: number;
      readonly now: string;
    },
  ): Promise<boolean>;
  used(input: { readonly month: string }): Promise<number>;
  release(input: { readonly id: string }): Promise<void>;
}
