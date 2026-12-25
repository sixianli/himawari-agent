import type { JudgmentKind } from "./judgment.js";

export const RECALL_PICK_KIND = "recallPick" satisfies JudgmentKind;

export interface RecallTalkLine {
  readonly from: "user" | "himawari";
  readonly text: string;
}

export interface RecallPickMemory {
  readonly id: string;
  readonly text: string;
}

export interface RecallPickTurn {
  readonly id: string;
  readonly day: string;
  readonly lines: readonly RecallTalkLine[];
}

export interface RecallPickRequest {
  readonly said: string;
  readonly before: readonly RecallTalkLine[];
  readonly memories: readonly RecallPickMemory[];
  readonly turns: readonly RecallPickTurn[];
}

export interface RecallPick {
  readonly memories: ReadonlySet<string>;
  readonly turns: ReadonlySet<string>;
  readonly complete: boolean;
}

export interface RecallPickPort {
  pick(request: RecallPickRequest, signal?: AbortSignal): Promise<RecallPick>;
}
