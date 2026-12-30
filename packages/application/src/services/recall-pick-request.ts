import type { PayloadRef } from "../ports/common.js";
import type { MemoryCandidate } from "../ports/intelligence.js";
import type { RecallPickRequest, RecallPickTurn, RecallTalkLine } from "../ports/recall-pick.js";

export const UNLISTED_MEMORY_CANDIDATES = 100;
const BEFORE_MESSAGES = 4;

type ReadText = (ref: PayloadRef) => Promise<string | undefined>;

export interface TalkMessage {
  readonly role: "user" | "assistant" | "system" | "tool";
  readonly payloadRef: PayloadRef;
}

export function unlistedCandidates(
  found: readonly MemoryCandidate[],
  listed: Iterable<string>,
): readonly MemoryCandidate[] {
  const shown = new Set<string>(listed);
  return found
    .filter(({ id }) => !shown.has(id))
    .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
}

export async function recallPickRequest(input: {
  readonly said: string;
  readonly memories: readonly Pick<MemoryCandidate, "id" | "contentRef">[];
  readonly turns: readonly RecallPickTurn[];
  readonly history: readonly TalkMessage[];
  readonly readText: ReadText;
}): Promise<RecallPickRequest> {
  const [shown, before] = await Promise.all([
    Promise.all(
      input.memories.map(async ({ id, contentRef }) => ({
        id,
        text: (await input.readText(contentRef)) ?? "",
      })),
    ),
    lastRound(input.history, input.readText),
  ]);
  return {
    said: input.said,
    before,
    memories: shown.filter(({ text }) => text.trim().length > 0),
    turns: input.turns,
  };
}

async function lastRound(
  history: readonly TalkMessage[],
  readText: ReadText,
): Promise<readonly RecallTalkLine[]> {
  const talk = history.filter(({ role }) => role === "user" || role === "assistant");
  const asked = talk.findLastIndex(({ role }) => role === "user");
  const [question, ...answers] = talk.slice(Math.max(0, asked));
  const round = question ? [question, ...answers.slice(1 - BEFORE_MESSAGES)] : [];
  const lines = await Promise.all(
    round.map(async ({ role, payloadRef }) => ({
      from: role === "user" ? ("user" as const) : ("himawari" as const),
      text: (await readText(payloadRef)) ?? "",
    })),
  );
  return lines.filter(({ text }) => text.trim().length > 0);
}
