import type { MemoryEvidenceQuestion } from "../ports/memory-evidence.js";
import { yesPermilleOf } from "./yes-no-answer.js";

export const MEMORY_EVIDENCE_QUESTION_NAMES: Readonly<
  Record<MemoryEvidenceQuestion["asks"], string>
> = {
  meaning: "memory_meaning",
  store_file: "memory_store_file",
  passage: "memory_passage",
};

export class MemoryEvidenceDecisionFailure extends Error {
  constructor(code: string) {
    super(code);
    this.name = "MemoryEvidenceDecisionFailure";
  }
}

export function parseMemoryEvidenceDecision(
  body: unknown,
  model: string,
  asks: MemoryEvidenceQuestion["asks"],
): number {
  return yesPermilleOf(
    body,
    { model, questionName: MEMORY_EVIDENCE_QUESTION_NAMES[asks] },
    (reason) => new MemoryEvidenceDecisionFailure(`MEMORY_EVIDENCE_${reason}`),
  );
}
