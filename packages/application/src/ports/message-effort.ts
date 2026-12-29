import type { RunId } from "@himawari-agent/domain";

export const MESSAGE_EFFORT_VERDICTS = Object.freeze(["hard", "plain"] as const);
export type MessageEffortVerdict = (typeof MESSAGE_EFFORT_VERDICTS)[number];

export interface MessageEffortPort {
  needsMoreThought(input: {
    readonly runId: RunId;
    readonly signal: AbortSignal;
  }): Promise<boolean>;
}
