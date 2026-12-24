import type { OwnerRuleScope } from "./owner-rules.js";

export type MainThreadReviewStatus = "active" | "paused" | "cancelled" | "fired";

export type MainThreadReviewSetBy = "himawari" | "launch";

export interface MainThreadReview {
  readonly id: string;
  readonly dueAt: string;
  readonly aboutRef: string | null;
  readonly basisRef: string | null;
  readonly setBy: MainThreadReviewSetBy;
  readonly status: MainThreadReviewStatus;
  readonly createdByRunId: string | null;
  readonly firedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface LapsedMainThreadReviews {
  readonly last: MainThreadReview;
  readonly firstCreatedAt: string;
  readonly lastOwnFiredAt: string | null;
  readonly ownCount: number;
}

export interface MainThreadReviewStorePort {
  create(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly dueAt: string;
      readonly aboutRef: string | null;
      readonly basisRef: string;
      readonly createdByRunId: string | null;
      readonly now: string;
    },
  ): Promise<MainThreadReview>;
  listDue(
    input: OwnerRuleScope & { readonly now: string; readonly limit: number },
  ): Promise<readonly MainThreadReview[]>;
  listOpen(
    input: OwnerRuleScope & { readonly limit: number },
  ): Promise<readonly MainThreadReview[]>;
  readLapsed(input: OwnerRuleScope): Promise<LapsedMainThreadReviews | undefined>;
  read(input: OwnerRuleScope & { readonly id: string }): Promise<MainThreadReview | undefined>;
  change(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly to: MainThreadReviewStatus;
      readonly now: string;
    },
  ): Promise<MainThreadReview | undefined>;
}

export interface MissedRecord {
  readonly id: string;
  readonly runId: string;
  readonly recordRef: string;
  readonly quotedMessages: number;
  readonly quotedMemories: number;
  readonly createdAt: string;
}

export interface MissedRecordStorePort {
  create(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly runId: string;
      readonly recordRef: string;
      readonly quotedMessages: number;
      readonly quotedMemories: number;
      readonly now: string;
    },
  ): Promise<MissedRecord>;
  latest(input: OwnerRuleScope & { readonly limit: number }): Promise<readonly MissedRecord[]>;
}
