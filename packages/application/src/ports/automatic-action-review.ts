import type { RunId } from "@himawari-agent/domain";
import type { PayloadRef } from "./common.js";
import type { GovernedActionIntent } from "./authorization.js";
import type { RunExecutionLeaseClaim } from "./run-dispatch.js";

export interface AutomaticReviewRequest {
  readonly schemaVersion: "automatic-review.v1";
  readonly reviewId: string;
  readonly runId: RunId;
  readonly inputRef: PayloadRef;
  readonly intentFingerprint: string;
  readonly policyVersion: string;
  readonly configurationVersion: string;
  readonly modelRef: string;
  readonly deadlineAt: string;
  readonly approvalExpiresAt: string;
}

interface ReviewDecisionIdentity {
  readonly schemaVersion: "automatic-review.v1";
  readonly reviewId: string;
  readonly intentFingerprint: string;
  readonly policyVersion: string;
  readonly configurationVersion: string;
  readonly modelRef: string;
  readonly reasonCode: string;
  readonly confidence?: number;
}
export type AutomaticReviewDecision = ReviewDecisionIdentity &
  (
    | { readonly decision: "approve" | "deny" | "human" }
    | { readonly decision: "alternative"; readonly suggestion: string }
  );

export interface AutomaticActionReviewerPort {
  review(request: AutomaticReviewRequest, signal: AbortSignal): Promise<unknown>;
}

export interface AutomaticReviewDelegation {
  readonly kind: "automatic-review.v1";
  readonly enabled: boolean;
  readonly configurationVersion: string;
  readonly modelRef: string;
  readonly policyVersion: string;
  readonly intentFingerprints: readonly string[];
  readonly expiresAt: string;
}

export interface AutomaticReviewStart {
  readonly request: AutomaticReviewRequest;
  readonly intent: GovernedActionIntent;
  readonly delegation: { readonly key: string; readonly revision: number };
  readonly executionLease: RunExecutionLeaseClaim;
  readonly startedAt: string;
}

export interface AutomaticReviewRecord extends AutomaticReviewStart {
  readonly status: "pending" | "finished";
  readonly result: null | {
    readonly decision: AutomaticReviewDecision["decision"];
    readonly reasonCode: string;
    readonly confidence?: number;
    readonly suggestionRef: string | null;
    readonly outputRef: PayloadRef;
    readonly completedAt: string;
    readonly approvalRequestId: string | null;
  };
}

export interface AutomaticReviewFinish {
  readonly reviewId: string;
  readonly decision: AutomaticReviewDecision;
  readonly outputRef: PayloadRef;
  readonly executionLease: RunExecutionLeaseClaim;
  readonly completedAt: string;
}

export interface AutomaticReviewStorePort {
  readDelegation(input: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly key: string;
  }): Promise<{ readonly revision: number; readonly value: AutomaticReviewDelegation } | undefined>;
  claim(
    input: AutomaticReviewStart,
  ): Promise<{ readonly record: AutomaticReviewRecord; readonly claimed: boolean } | undefined>;
  finish(input: AutomaticReviewFinish): Promise<AutomaticReviewRecord>;
  get(reviewId: string): Promise<AutomaticReviewRecord | undefined>;
}
