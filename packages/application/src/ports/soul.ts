import type { OwnerRuleScope } from "./owner-rules.js";

export const SOUL_MAXIMUM_CHARACTERS = 1_500;
export const SOUL_PROPOSAL_DAYS = 14;

export type SoulVersionSource = "factory" | "owner_edit" | "chat" | "proposal" | "restored";
export type SoulProposalKind = "noticed" | "rules" | "factory";
export type SoulProposalState = "waiting" | "accepted" | "declined" | "expired" | "withdrawn";

export interface SoulVersion {
  readonly version: number;
  readonly contentRef: string;
  readonly digest: string;
  readonly source: SoulVersionSource;
  readonly evidenceRef: string | null;
  readonly requestKey: string;
  readonly runId: string | null;
  readonly restoredFrom: number | null;
  readonly createdAt: string;
}

export interface SoulProposal {
  readonly id: string;
  readonly kind: SoulProposalKind;
  readonly subjectDigest: string;
  readonly contentRef: string;
  readonly state: SoulProposalState;
  readonly runId: string;
  readonly toolCallId: string;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly settledAt: string | null;
}

export interface SoulStorePort {
  versions(input: OwnerRuleScope): Promise<readonly SoulVersion[]>;
  save(
    input: OwnerRuleScope &
      Omit<SoulVersion, "version" | "createdAt"> & {
        readonly expectedVersion: number | null;
        readonly now: string;
      },
  ): Promise<SoulVersion>;
  proposals(input: OwnerRuleScope): Promise<readonly SoulProposal[]>;
  propose(
    input: OwnerRuleScope &
      Omit<SoulProposal, "state" | "createdAt" | "settledAt"> & { readonly now: string },
  ): Promise<SoulProposal>;
  settleProposal(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly state: Exclude<SoulProposalState, "waiting">;
      readonly now: string;
    },
  ): Promise<boolean>;
}
