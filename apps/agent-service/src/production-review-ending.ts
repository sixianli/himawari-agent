import type {
  RunEndingReview,
  RunEndingReviewPort,
  RunEndingVerdict,
} from "@himawari-agent/application";
import {
  REVIEW_BOARD_NONE,
  REVIEW_ENDING_CHECK,
  REVIEW_ENDING_UNPROPOSED,
  REVIEW_ENDING_UNRECORDED,
  REVIEW_ENDING_UNSCHEDULED,
  REVIEW_ENDING_UNTOLD,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type { InboxRunRegistry } from "./production-inbox-delivery.js";
import { MISSED_RECORD_TOOL } from "./production-missed-records.js";
import {
  type ProductionReviews,
  REVIEW_EVENT_KIND,
  REVIEW_SCHEDULE_TOOL,
  stepsDone,
} from "./production-reviews.js";
import { SKILL_WRITE_TOOL } from "./production-skill-writer.js";
import { TELL_OWNER_TOOL } from "./production-tell-owner.js";

export interface ReviewEndingsOptions {
  readonly runs: Pick<InboxRunRegistry, "get">;
  readonly reviews: Pick<ProductionReviews, "board">;
  readonly others?: RunEndingReviewPort | undefined;
  readonly onFailure: (error: unknown) => void;
}

const STOP: RunEndingVerdict = Object.freeze({ goOn: null, showReply: false });

export function reviewEndingNote(
  steps: RunEndingReview["steps"],
  board: string,
): string | undefined {
  const did = (tool: string) =>
    steps.some(({ name, outcome }) => name === tool && outcome === "succeeded");
  const told = did(TELL_OWNER_TOOL);
  const scheduled = did(REVIEW_SCHEDULE_TOOL);
  const recorded = did(MISSED_RECORD_TOOL);
  const proposed = did(SKILL_WRITE_TOOL);
  if (told && scheduled && recorded && proposed) return undefined;
  return renderPrompt(REVIEW_ENDING_CHECK, {
    done: stepsDone(steps),
    untold: told ? "" : REVIEW_ENDING_UNTOLD.text,
    unscheduled: scheduled ? "" : renderPrompt(REVIEW_ENDING_UNSCHEDULED, { board }),
    missed: recorded ? "" : REVIEW_ENDING_UNRECORDED.text,
    unproposed: proposed ? "" : REVIEW_ENDING_UNPROPOSED.text,
  });
}

export function reviewEndings(options: ReviewEndingsOptions): RunEndingReviewPort {
  const heldAgainstRecord = async (
    input: RunEndingReview,
  ): Promise<RunEndingVerdict | undefined> => {
    const run = options.runs.get(input.request.runId);
    if (!run?.events.some(({ sourceKind }) => sourceKind === REVIEW_EVENT_KIND)) return undefined;
    if (input.unshownReply !== null) return { goOn: null, showReply: run.answering !== true };
    if (input.stepsAtNote !== null) return undefined;
    try {
      const board = (await options.reviews.board(run.threadId)) ?? REVIEW_BOARD_NONE.text;
      const goOn = reviewEndingNote(input.steps, board);
      return goOn === undefined ? undefined : { goOn };
    } catch (error) {
      options.onFailure(error);
      return undefined;
    }
  };
  return {
    review: async (input) =>
      (await heldAgainstRecord(input)) ?? (await options.others?.review(input)) ?? STOP,
  };
}
