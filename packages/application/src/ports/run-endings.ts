import type { AgentId, OwnerId, RunId } from "@himawari-agent/domain";
import type { RunStep } from "../services/run-account.js";
import type { RuntimeRequest } from "./intelligence.js";
import type { JudgmentAnswer, JudgmentSpread } from "./judgment.js";

export interface RunEndingReview {
  readonly request: RuntimeRequest;
  readonly reply: string;
  readonly steps: readonly RunStep[];
  readonly tools: readonly string[];
  readonly stepsAtNote: number | null;
  readonly unshownReply: string | null;
  readonly skipped?: true;
  readonly heldStepDropped?: true;
}

export type RunEndingVerdict =
  | { readonly goOn: string }
  | { readonly goOn: null; readonly showReply: boolean };

export interface RunEndingReviewPort {
  review(input: RunEndingReview): Promise<RunEndingVerdict>;
}

export const RUN_ENDING_CHOICES = Object.freeze([
  "delivered",
  "needs_user",
  "waiting",
  "cannot",
  "stopped_short",
  "asked_back",
  "promised_later",
] as const);
export type RunEndingChoice = (typeof RUN_ENDING_CHOICES)[number];

export const RUN_PROOF_CHOICES = Object.freeze(["untested", "fine"] as const);
export type RunProofChoice = (typeof RUN_PROOF_CHOICES)[number];

export const RUN_CLAIM_CHOICES = Object.freeze(["only_said", "fine"] as const);
export type RunClaimChoice = (typeof RUN_CLAIM_CHOICES)[number];

export interface RunEndingAnswer {
  readonly ending: JudgmentSpread<RunEndingChoice>;
  readonly proof: JudgmentAnswer<RunProofChoice>;
  readonly claim: JudgmentAnswer<RunClaimChoice>;
}

export interface RunEndingTalk {
  readonly from: "user" | "himawari";
  readonly text: string;
}

export interface RunEndingWait {
  readonly kind: "reminder" | "schedule" | "condition" | "subthread" | "command" | "job" | "tool";
  readonly title: string;
}

export interface RunEndingCheckRequest {
  readonly before: readonly RunEndingTalk[];
  readonly ask: readonly string[];
  readonly reply: string;
  readonly steps: readonly { readonly tool: string; readonly outcome: RunStep["outcome"] }[];
  readonly tools: readonly string[];
  readonly waiting: readonly RunEndingWait[];
}

export interface RunEndingCheckPort {
  check(request: RunEndingCheckRequest): Promise<RunEndingAnswer>;
}

export const RUN_ENDING_GAPS = Object.freeze([
  "untried",
  "unproven",
  "could_start",
  "promised",
  "only_said",
] as const);
export type RunEndingGap = (typeof RUN_ENDING_GAPS)[number];

export const RUN_ENDING_KINDS = Object.freeze([
  "done",
  "chat",
  "needs_owner",
  "waiting",
  "cannot",
  ...RUN_ENDING_GAPS,
  "unchecked",
] as const);
export type RunEndingKind = (typeof RUN_ENDING_KINDS)[number];

export interface RunEndingRecord {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly ending: RunEndingKind;
  readonly confidence: number | null;
  readonly stepsSucceeded: number;
  readonly stepsFailed: number;
  readonly waiting: number;
  readonly wouldGoOn: boolean;
  readonly wentOn: boolean;
  readonly uncheckedReason: string | null;
  readonly recordedAt: string;
}

export interface RunEndingStorePort {
  recordEnding(record: RunEndingRecord): Promise<void>;
}
