import type { OwnerRuleScope } from "./owner-rules.js";

export const OWN_MAIL_SENDERS = ["owner", "site", "other", "himawari", "delivery"] as const;

export type OwnMailSender = (typeof OWN_MAIL_SENDERS)[number];

export interface OwnMailAddress {
  readonly address: string;
  readonly site: string | null;
  readonly closedAt: string | null;
  readonly createdAt: string;
  readonly registrationStartedAt: string | null;
}

export interface OwnMail {
  readonly id: string;
  readonly address: string;
  readonly site: string | null;
  readonly sender: OwnMailSender;
  readonly conversation: string;
  readonly contentRef: string;
  readonly bytes: number;
  readonly receivedAt: string;
}

export interface OwnMailFile {
  readonly position: number;
  readonly contentRef: string;
  readonly bytes: number;
}

export interface OwnMailRead {
  readonly runId: string;
  readonly mailId: string;
  readonly sender: OwnMailSender;
}

export interface OwnMailboxStorePort {
  addAddress(
    input: OwnerRuleScope & {
      readonly address: string;
      readonly site: string | null;
      readonly now: string;
    },
  ): Promise<"added" | "already_yours" | "taken">;
  readAddress(
    input: OwnerRuleScope & { readonly address: string },
  ): Promise<OwnMailAddress | undefined>;
  listAddresses(input: OwnerRuleScope): Promise<readonly OwnMailAddress[]>;
  setAddressClosed(
    input: OwnerRuleScope & {
      readonly address: string;
      readonly closed: boolean;
      readonly now: string;
    },
  ): Promise<OwnMailAddress | undefined>;
  startRegistration(
    input: OwnerRuleScope & {
      readonly site: string;
      readonly now: string;
      readonly overBefore: string;
    },
  ): Promise<void>;
  pausedAt(input: OwnerRuleScope): Promise<string | null>;
  setPaused(
    input: OwnerRuleScope & { readonly paused: boolean; readonly now: string },
  ): Promise<void>;
  onBehalfOf(input: OwnerRuleScope): Promise<string | null>;
  setOnBehalfOf(
    input: OwnerRuleScope & { readonly name: string | null; readonly now: string },
  ): Promise<void>;
  addMail(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly address: string;
      readonly sender: OwnMailSender;
      readonly messageKey: string | null;
      readonly answers: readonly string[];
      readonly identity: string;
      readonly contentRef: string;
      readonly files: readonly { readonly contentRef: string; readonly bytes: number }[];
      readonly bytes: number;
      readonly receivedAt: string;
      readonly told: boolean;
    },
  ): Promise<{ readonly outcome: "stored" | "duplicate"; readonly mail: OwnMail }>;
  readMail(input: OwnerRuleScope & { readonly id: string }): Promise<OwnMail | undefined>;
  listMails(
    input: OwnerRuleScope & {
      readonly direction: "received" | "sent" | "both";
      readonly before: { readonly receivedAt: string; readonly id: string } | null;
      readonly limit: number;
    },
  ): Promise<readonly OwnMail[]>;
  listConversation(
    input: OwnerRuleScope & { readonly conversation: string; readonly limit: number },
  ): Promise<readonly OwnMail[]>;
  listFiles(input: OwnerRuleScope & { readonly mailId: string }): Promise<readonly OwnMailFile[]>;
  listUntold(input: OwnerRuleScope & { readonly limit: number }): Promise<readonly OwnMail[]>;
  markTold(input: OwnerRuleScope & { readonly id: string; readonly now: string }): Promise<void>;
  markRead(
    input: OwnerRuleScope & {
      readonly ids: readonly string[];
      readonly runId: string;
      readonly now: string;
    },
  ): Promise<void>;
  listRead(
    input: OwnerRuleScope & { readonly ids: readonly string[]; readonly runId: string },
  ): Promise<readonly string[]>;
  listReadInRuns(
    input: OwnerRuleScope & { readonly runIds: readonly string[] },
  ): Promise<readonly OwnMailRead[]>;
}
