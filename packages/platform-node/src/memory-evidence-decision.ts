import {
  MEMORY_EVIDENCE_QUESTION_NAMES,
  MemoryEvidenceDecisionFailure,
  type MemoryEvidenceDecisionPort,
  type MemoryEvidenceQuestion,
  parseMemoryEvidenceDecision,
  YES_NO_CHOICES,
} from "@himawari-agent/application";
import {
  MEMORY_MEANING_QUESTION,
  MEMORY_PASSAGE_QUESTION,
  MEMORY_STORE_FILE_QUESTION,
} from "@himawari-agent/prompt-catalog";
import { askDecisionGateway, type DecisionGatewayOptions } from "./decision-gateway.js";

const OWNER_MESSAGE_CHARACTERS = 4_000;
const HIMAWARI_BEFORE_CHARACTERS = 2_000;
const TURN_CHARACTERS = 1_500;
const PASSAGE_CHARACTERS = 4_000;
const FILE_START_CHARACTERS = 500;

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
        passage: question.passage?.slice(0, PASSAGE_CHARACTERS) ?? null,
      };
    case "passage":
      return {
        fileName: question.fileName,
        fileStart: question.fileStart.slice(0, FILE_START_CHARACTERS),
        passage: question.passage.slice(0, PASSAGE_CHARACTERS),
        memory: question.memory,
      };
  }
}

export class MemoryEvidenceDecision implements MemoryEvidenceDecisionPort {
  readonly #options: DecisionGatewayOptions;

  constructor(options: DecisionGatewayOptions) {
    this.#options = options;
  }

  async yesPermille(question: MemoryEvidenceQuestion, signal: AbortSignal): Promise<number> {
    return parseMemoryEvidenceDecision(
      await askDecisionGateway(
        this.#options,
        {
          questions: [
            {
              name: MEMORY_EVIDENCE_QUESTION_NAMES[question.asks],
              instructions: INSTRUCTIONS[question.asks],
              choices: YES_NO_CHOICES,
            },
          ],
          data: questionData(question),
        },
        signal,
        (reason) => new MemoryEvidenceDecisionFailure(`MEMORY_EVIDENCE_${reason}`),
      ),
      this.#options.model,
      question.asks,
    );
  }
}
