import {
  PHONE_AGREEMENT_QUESTION,
  PHONE_CONFIRMATION_QUESTION,
  PHONE_FACTS_QUESTION,
} from "@himawari-agent/prompt-catalog";
import { JudgmentFailure, type JudgmentPort, type JudgmentQuestion } from "../ports/judgment.js";
import {
  PHONE_AGREEMENT_VERDICTS,
  PHONE_CONFIRMATION_VERDICTS,
  PHONE_FACTS_VERDICTS,
  type PhoneCallCard,
  type PhoneCallJudgePort,
  type PhoneConfirmationAnswer,
  type PhoneConfirmationQuestion,
  type PhoneLineAnswer,
  type PhoneLineQuestion,
  type PhoneVerdict,
} from "../ports/phone-call.js";

export const PHONE_JUDGMENT_KINDS = Object.freeze([
  "phoneAgreement",
  "phoneFacts",
  "phoneConfirmation",
] as const);

function toldOnTheCard(card: PhoneCallCard) {
  const { shop, onBehalfOf, errand, bookingName, callbackNumber, mayAlsoTell } = card;
  const wanted = card.mayAgreeTo;
  return { shop, onBehalfOf, errand, wanted, bookingName, callbackNumber, mayAlsoTell };
}

export class PhoneCallJudge implements PhoneCallJudgePort {
  readonly #judge: JudgmentPort;

  constructor(judge: JudgmentPort) {
    this.#judge = judge;
  }

  async line(
    { card, conversation, declared, line }: PhoneLineQuestion,
    signal: AbortSignal,
  ): Promise<PhoneLineAnswer> {
    const data = { card: toldOnTheCard(card), conversation, declared, line };
    const [agreement, facts] = await Promise.all([
      this.#verdict(
        {
          kind: "phoneAgreement",
          instructions: PHONE_AGREEMENT_QUESTION.text,
          choices: PHONE_AGREEMENT_VERDICTS,
          data,
        },
        signal,
      ),
      this.#verdict(
        {
          kind: "phoneFacts",
          instructions: PHONE_FACTS_QUESTION.text,
          choices: PHONE_FACTS_VERDICTS,
          data,
        },
        signal,
      ),
    ]);
    return Object.freeze({ agreement, facts });
  }

  confirmation(
    { card, conversation, agreed }: PhoneConfirmationQuestion,
    signal: AbortSignal,
  ): Promise<PhoneConfirmationAnswer> {
    return this.#verdict(
      {
        kind: "phoneConfirmation",
        instructions: PHONE_CONFIRMATION_QUESTION.text,
        choices: PHONE_CONFIRMATION_VERDICTS,
        data: { card: toldOnTheCard(card), conversation, agreed },
      },
      signal,
    );
  }

  async #verdict<Choice extends string>(
    question: JudgmentQuestion<Choice>,
    signal: AbortSignal,
  ): Promise<PhoneVerdict<Choice>> {
    const settings = this.#judge.settings(question.kind);
    if (settings === undefined) throw new JudgmentFailure("NOT_CONFIGURED");
    const { choice, confidence } = await this.#judge.judge(question, signal);
    return Object.freeze({
      verdict: choice,
      confidence,
      sure: confidence >= settings.minConfidence,
    });
  }
}
