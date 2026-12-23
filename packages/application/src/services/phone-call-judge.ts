import {
  PHONE_AGREEMENT_QUESTION,
  PHONE_CONFIRMATION_QUESTION,
  PHONE_FACTS_QUESTION,
} from "@himawari-agent/prompt-catalog";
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

const CERTAIN = 1000;

export interface PhoneJudgeQuestion {
  readonly name: string;
  readonly instructions: string;
  readonly choices: readonly string[];
}

export interface PhoneJudgeRequest {
  readonly questions: readonly PhoneJudgeQuestion[];
  readonly data: unknown;
}

export interface PhoneJudgeAnswer {
  readonly name: string;
  readonly choice: string;
  readonly confidence: number;
}

export type AskPhoneJudge = (
  request: PhoneJudgeRequest,
  signal: AbortSignal,
) => Promise<readonly PhoneJudgeAnswer[]>;

const AGREEMENT: PhoneJudgeQuestion = Object.freeze({
  name: "agreement",
  instructions: PHONE_AGREEMENT_QUESTION.text,
  choices: PHONE_AGREEMENT_VERDICTS,
});
const FACTS: PhoneJudgeQuestion = Object.freeze({
  name: "facts",
  instructions: PHONE_FACTS_QUESTION.text,
  choices: PHONE_FACTS_VERDICTS,
});
const CONFIRMATION: PhoneJudgeQuestion = Object.freeze({
  name: "confirmation",
  instructions: PHONE_CONFIRMATION_QUESTION.text,
  choices: PHONE_CONFIRMATION_VERDICTS,
});

function verdictOf<Choice extends string>(
  answers: readonly PhoneJudgeAnswer[],
  { name }: PhoneJudgeQuestion,
  choices: readonly Choice[],
): PhoneVerdict<Choice> {
  const mine = answers.filter((answer) => answer.name === name);
  const [answer] = mine;
  const verdict = choices.find((choice) => choice === answer?.choice);
  if (
    mine.length !== 1 ||
    !answer ||
    verdict === undefined ||
    !Number.isFinite(answer.confidence) ||
    answer.confidence < 0 ||
    answer.confidence > CERTAIN
  )
    throw new Error("PHONE_JUDGE_ANSWER_INVALID");
  return Object.freeze({ verdict, confidence: answer.confidence });
}

export function readPhoneLineAnswer(answers: readonly PhoneJudgeAnswer[]): PhoneLineAnswer {
  return Object.freeze({
    agreement: verdictOf(answers, AGREEMENT, PHONE_AGREEMENT_VERDICTS),
    facts: verdictOf(answers, FACTS, PHONE_FACTS_VERDICTS),
  });
}

export function readPhoneConfirmationAnswer(
  answers: readonly PhoneJudgeAnswer[],
): PhoneConfirmationAnswer {
  return verdictOf(answers, CONFIRMATION, PHONE_CONFIRMATION_VERDICTS);
}

function toldOnTheCard(card: PhoneCallCard) {
  const { shop, onBehalfOf, errand, bookingName, callbackNumber, mayAlsoTell } = card;
  const wanted = card.mayAgreeTo;
  return { shop, onBehalfOf, errand, wanted, bookingName, callbackNumber, mayAlsoTell };
}

export class PhoneCallJudge implements PhoneCallJudgePort {
  readonly #ask: AskPhoneJudge;

  constructor(ask: AskPhoneJudge) {
    this.#ask = ask;
  }

  async line(
    { card, conversation, declared, line }: PhoneLineQuestion,
    signal: AbortSignal,
  ): Promise<PhoneLineAnswer> {
    const data = { card: toldOnTheCard(card), conversation, declared, line };
    return readPhoneLineAnswer(await this.#ask({ questions: [AGREEMENT, FACTS], data }, signal));
  }

  async confirmation(
    { card, conversation, agreed }: PhoneConfirmationQuestion,
    signal: AbortSignal,
  ): Promise<PhoneConfirmationAnswer> {
    const data = { card: toldOnTheCard(card), conversation, agreed };
    return readPhoneConfirmationAnswer(
      await this.#ask({ questions: [CONFIRMATION], data }, signal),
    );
  }
}
