import { OWN_RECORD_QUESTION } from "@himawari-agent/prompt-catalog";
import type { JudgmentPort } from "../ports/judgment.js";
import { assertJudgmentDataFits } from "./judgment-data.js";

const OWN_RECORD_CHOICES = ["own_record", "tell"] as const;
const STARTED_CHARACTERS = 1_500;
const OPENING_CHARACTERS = 1_200;
const FILES_AT_ONCE = 5;

export interface QuietlyWrittenFiles {
  readonly startedBy: "user" | "schedule" | "event";
  readonly started: string;
  readonly files: readonly {
    readonly path: string;
    readonly isNew: boolean;
    readonly text: string;
  }[];
}

export async function areAllOwnRecords(
  judge: Pick<JudgmentPort, "judgeEach">,
  { startedBy, started, files }: QuietlyWrittenFiles,
  minimumConfidence: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (files.length === 0 || files.length > FILES_AT_ONCE) return false;
  const items = files.map(({ path, isNew, text }, index) => ({
    id: `f${index + 1}`,
    path,
    change: isNew ? "new" : "changed",
    opening: text.slice(0, OPENING_CHARACTERS),
  }));
  const data = { startedBy, started: started.slice(0, STARTED_CHARACTERS), items };
  assertJudgmentDataFits(data);
  const answers = await judge.judgeEach(
    {
      kind: "ownRecord",
      instructions: OWN_RECORD_QUESTION.text,
      choices: OWN_RECORD_CHOICES,
      data,
      ids: items.map(({ id }) => id),
    },
    signal,
  );
  return items.every(({ id }) => {
    const answer = answers.get(id);
    return answer?.choice === "own_record" && answer.confidence >= minimumConfidence;
  });
}
