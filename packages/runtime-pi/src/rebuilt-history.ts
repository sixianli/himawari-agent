import type { RuntimeProjection } from "@himawari-agent/application/runtime-port";
import { idleCompactionTokens } from "./compaction-prefix.js";

type HistoryMessage = RuntimeProjection["history"][number];

function mostTokens(message: HistoryMessage): number {
  return message.content.reduce(
    (total, item) => total + (item.type === "text" ? Buffer.byteLength(item.text, "utf8") : 0),
    0,
  );
}

export interface FittedHistory {
  readonly history: readonly HistoryMessage[];
  readonly earlierLeftOut: boolean;
}

export function fitRebuiltHistory(
  projection: RuntimeProjection,
  contextWindow: number,
): FittedHistory {
  const limit =
    projection.historyRecovery?.continuedFrom === "thread_messages"
      ? idleCompactionTokens(contextWindow)
      : undefined;
  if (limit === undefined) return { history: projection.history, earlierLeftOut: false };
  let first = projection.history.length;
  let used = 0;
  while (first > 0) {
    used += mostTokens(projection.history[first - 1] as HistoryMessage);
    if (used > limit) break;
    first -= 1;
  }
  return { history: projection.history.slice(first), earlierLeftOut: first > 0 };
}
