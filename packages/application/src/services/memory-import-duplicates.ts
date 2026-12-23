import {
  MEMORY_IMPORT_CONFLICT_QUESTION,
  MEMORY_IMPORT_DUPLICATE_QUESTION,
} from "@himawari-agent/prompt-catalog";
import type { ImportDuplicateSettings } from "../ports/configuration.js";
import type { JudgmentPort } from "../ports/judgment.js";

export const IMPORT_DUPLICATE_NONE = "none";

export type ImportDuplicateVerdict = "same" | "unsure" | "different" | "skipped";

export interface ImportDuplicateAnswer {
  readonly matchKey: string | null;
  readonly confidence: number;
}

export type ImportComparison = "same" | "conflict";

const QUESTIONS: Readonly<Record<ImportComparison, string>> = {
  same: MEMORY_IMPORT_DUPLICATE_QUESTION.text,
  conflict: MEMORY_IMPORT_CONFLICT_QUESTION.text,
};

export interface ImportDuplicateDecisionPort {
  decide(input: {
    readonly asks: ImportComparison;
    readonly existing: readonly { readonly key: string; readonly text: string }[];
    readonly candidates: readonly { readonly text: string }[];
    readonly signal?: AbortSignal;
  }): Promise<readonly (ImportDuplicateAnswer | undefined)[]>;
}

const candidateId = (index: number) => `c${index}`;

export class ImportDuplicateJudgment implements ImportDuplicateDecisionPort {
  readonly #judge: JudgmentPort;

  constructor(judge: JudgmentPort) {
    this.#judge = judge;
  }

  async decide({
    asks,
    existing,
    candidates,
    signal,
  }: Parameters<ImportDuplicateDecisionPort["decide"]>[0]) {
    const ids = candidates.map((_, index) => candidateId(index));
    const answers = await this.#judge.judgeEach(
      {
        kind: "importDuplicate",
        instructions: QUESTIONS[asks],
        choices: [...existing.map(({ key }) => key), IMPORT_DUPLICATE_NONE],
        ids,
        data: {
          existing: existing.map(({ key, text }) => ({ id: key, text })),
          candidates: candidates.map(({ text }, index) => ({ id: candidateId(index), text })),
        },
      },
      signal,
    );
    return ids.map((id) => {
      const answer = answers.get(id);
      return (
        answer && {
          matchKey: answer.choice === IMPORT_DUPLICATE_NONE ? null : answer.choice,
          confidence: answer.confidence,
        }
      );
    });
  }
}

export function importDuplicateVerdict(
  answer: ImportDuplicateAnswer | undefined,
  { minConfidence }: Pick<ImportDuplicateSettings, "minConfidence">,
): ImportDuplicateVerdict {
  if (answer === undefined) return "skipped";
  if (answer.matchKey === null) return "different";
  return answer.confidence >= minConfidence ? "same" : "unsure";
}
