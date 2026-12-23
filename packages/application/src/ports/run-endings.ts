import type { AgentId, OwnerId, RunId } from "@himawari-agent/domain";
import type { RunStep } from "../services/run-account.js";
import type { RuntimeRequest } from "./intelligence.js";

export interface RunEndingReview {
  readonly request: RuntimeRequest;
  readonly reply: string;
  readonly steps: readonly RunStep[];
  readonly tools: readonly string[];
  readonly stepsAtNote: number | null;
  readonly unshownReply: string | null;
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

export interface RunEndingAnswer {
  readonly ending: Readonly<Record<RunEndingChoice, number>>;
  readonly proof: { readonly choice: RunProofChoice; readonly confidence: number };
}

export interface RunEndingTalk {
  readonly from: "user" | "himawari";
  readonly text: string;
}

export interface RunEndingWait {
  readonly kind: "reminder" | "schedule" | "condition" | "subthread" | "command";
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
  check(request: RunEndingCheckRequest, signal: AbortSignal): Promise<RunEndingAnswer>;
}

export const RUN_ENDING_GAPS = Object.freeze([
  "untried",
  "unproven",
  "could_start",
  "promised",
] as const);
export type RunEndingGap = (typeof RUN_ENDING_GAPS)[number];

export const RUN_STOP_KINDS = Object.freeze([
  "done",
  "chat",
  "needs_owner",
  "waiting",
  "cannot",
  ...RUN_ENDING_GAPS,
  "unchecked",
] as const);
export type RunStopKind = (typeof RUN_STOP_KINDS)[number];

export interface RunEndingRecord {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly ending: RunStopKind;
  readonly confidence: number | null;
  readonly stepsSucceeded: number;
  readonly stepsFailed: number;
  readonly waiting: number;
  readonly wentOn: boolean;
  readonly uncheckedReason: string | null;
  readonly recordedAt: string;
}

export interface RunEndingStorePort {
  recordEnding(record: RunEndingRecord): Promise<void>;
}
