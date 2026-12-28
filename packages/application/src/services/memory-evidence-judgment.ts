import {
  MEMORY_MEANING_QUESTION,
  MEMORY_PASSAGE_QUESTION,
  MEMORY_STORE_FILE_QUESTION,
} from "@himawari-agent/prompt-catalog";
import { type JudgmentAnswer, JudgmentFailure, type JudgmentPort } from "../ports/judgment.js";
import type { MemoryEvidenceAnswer, MemoryEvidenceQuestion } from "../ports/memory-evidence.js";
import { assertJudgmentDataFits } from "./judgment-data.js";

const OWNER_MESSAGE_CHARACTERS = 4_000;
const HIMAWARI_BEFORE_CHARACTERS = 2_000;
const TURN_CHARACTERS = 1_500;
export const MEMORY_PASSAGE_CHARACTERS = 4_000;
const FILE_START_CHARACTERS = 500;
const MEMORY_EVIDENCE_CHOICES = Object.freeze(["yes", "no"] as const);

export type MemoryEvidenceJudgment = JudgmentAnswer<(typeof MEMORY_EVIDENCE_CHOICES)[number]>;

const INSTRUCTIONS: Readonly<Record<MemoryEvidenceQuestion["asks"], string>> = {
  meaning: MEMORY_MEANING_QUESTION.text,
  store_file: MEMORY_STORE_FILE_QUESTION.text,
  passage: MEMORY_PASSAGE_QUESTION.text,
};

function questionData(question: MemoryEvidenceQuestion): Readonly<Record<string, unknown>> {
  switch (question.asks) {
    case "meaning":
      return {
        ownerMessage: question.ownerMessage.slice(0, OWNER_MESSAGE_CHARACTERS),
        saidOn: question.saidOn,
        quote: question.quote,
        himawariBefore: question.himawariBefore?.slice(-HIMAWARI_BEFORE_CHARACTERS) ?? null,
        memory: question.memory,
      };
    case "store_file":
      return {
        conversation: question.conversation.map(({ from, text }) => ({
          from,
          text: text.slice(0, TURN_CHARACTERS),
        })),
        fileName: question.fileName,
        passage: question.passage?.slice(0, MEMORY_PASSAGE_CHARACTERS) ?? null,
      };
    case "passage":
      return {
        fileName: question.fileName,
        fileStart: question.fileStart.slice(0, FILE_START_CHARACTERS),
        passage: question.passage.slice(0, MEMORY_PASSAGE_CHARACTERS),
        memory: question.memory,
      };
  }
}

export async function judgeMemoryEvidence(
  judge: JudgmentPort,
  question: MemoryEvidenceQuestion,
  signal?: AbortSignal,
): Promise<MemoryEvidenceJudgment> {
  const data = questionData(question);
  assertJudgmentDataFits(data);
  return judge.judge(
    {
      kind: "memoryEvidence",
      instructions: INSTRUCTIONS[question.asks],
      choices: MEMORY_EVIDENCE_CHOICES,
      data,
    },
    signal,
  );
}

export function memoryEvidenceIsConfirmed(
  { choice, confidence }: MemoryEvidenceJudgment,
  minimumConfidence: number,
): boolean {
  return choice === "yes" && confidence >= minimumConfidence;
}

export function memoryEvidenceConfirmer(
  judge: JudgmentPort | undefined,
): ((question: MemoryEvidenceQuestion) => Promise<MemoryEvidenceAnswer>) | undefined {
  const settings = judge?.settings("memoryEvidence");
  if (!judge || !settings) return undefined;
  return async (question) => {
    try {
      const answer = await judgeMemoryEvidence(judge, question);
      return memoryEvidenceIsConfirmed(answer, settings.minConfidence)
        ? "confirmed"
        : "not_confirmed";
    } catch (error) {
      if (error instanceof JudgmentFailure) return "unanswered";
      throw error;
    }
  };
}
