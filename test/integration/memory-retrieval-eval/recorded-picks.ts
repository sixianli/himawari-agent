import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { RecallPickPort } from "@himawari-agent/application";
import { RECALL_PICK_EACH, RECALL_PICK_QUESTION } from "@himawari-agent/prompt-catalog";

export const RECORDED_PICKS = "evals/memory-retrieval/recorded-picks.json";

export interface RecordedPicks {
  readonly schema: "himawari-recorded-picks.v1";
  readonly modelRef: string;
  readonly questionSha256: string;
  readonly picked: Readonly<Record<string, readonly string[]>>;
}

interface AskedConversations {
  readonly turns: readonly { readonly id: string; readonly owner: string }[];
  readonly queries: readonly { readonly id: string; readonly text: string }[];
}

const questionSha256 = () =>
  createHash("sha256")
    .update(`${RECALL_PICK_QUESTION.text}\n\n${RECALL_PICK_EACH.text}`, "utf8")
    .digest("hex");

export function recordPicks(
  modelRef: string,
  outcomes: readonly { readonly id: string; readonly picked: readonly string[] }[],
): RecordedPicks {
  return {
    schema: "himawari-recorded-picks.v1",
    modelRef,
    questionSha256: questionSha256(),
    picked: Object.fromEntries(outcomes.map(({ id, picked }) => [id, picked])),
  };
}

export function picksAsRecorded(
  recorded: RecordedPicks,
  { turns, queries }: AskedConversations,
): RecallPickPort {
  if (recorded.questionSha256 !== questionSha256())
    throw new Error(
      `MEMORY_GATE_QUESTION_CHANGED 挑旧对话的题目说明改了，${RECORDED_PICKS} 里判断模型的回答已经不算数；先重考 scripts/evals/recall-pick-live.eval.ts，再换上它写出的 recorded-picks.json`,
    );
  const questions = new Map(queries.map(({ id, text }) => [text, id]));
  const names = new Map(turns.map(({ id, owner }) => [owner, id]));
  return {
    pick: async ({ said, turns: offered }) => {
      const question = questions.get(said);
      const answer = question === undefined ? undefined : recorded.picked[question];
      if (answer === undefined) throw new Error(`MEMORY_GATE_PICK_NOT_RECORDED ${question}`);
      return {
        memories: new Set(),
        turns: new Set(
          offered
            .filter(({ lines }) => answer.includes(names.get(lines[0]?.text ?? "") ?? ""))
            .map(({ id }) => id),
        ),
        complete: true,
      };
    },
  };
}

export function readPicksAsRecorded(root: string, dataset: string): RecallPickPort {
  const read = (file: string) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
  return picksAsRecorded(read(RECORDED_PICKS), read(dataset));
}
