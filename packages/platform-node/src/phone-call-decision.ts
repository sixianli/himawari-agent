import {
  PHONE_AGREEMENT_QUESTION_NAME,
  PHONE_AGREEMENT_VERDICTS,
  PHONE_CONFIRMATION_QUESTION_NAME,
  PHONE_CONFIRMATION_VERDICTS,
  PHONE_FACTS_QUESTION_NAME,
  PHONE_FACTS_VERDICTS,
  type PhoneCallCard,
  type PhoneCallJudgePort,
  type PhoneConfirmationAnswer,
  type PhoneConfirmationQuestion,
  PhoneDecisionFailure,
  type PhoneLineAnswer,
  type PhoneLineQuestion,
  parsePhoneConfirmationDecision,
  parsePhoneLineDecision,
} from "@himawari-agent/application";
import {
  PHONE_AGREEMENT_QUESTION,
  PHONE_CONFIRMATION_QUESTION,
  PHONE_FACTS_QUESTION,
} from "@himawari-agent/prompt-catalog";
import {
  askGatewayDecision,
  type GatewayDecisionOptions,
  type GatewayDecisionRequest,
  gatewayChoiceQuestion,
} from "./gateway-decision.js";

function toldOnTheCard(card: PhoneCallCard) {
  const { shop, onBehalfOf, errand, bookingName, callbackNumber, mayAlsoTell } = card;
  return { shop, onBehalfOf, errand, bookingName, callbackNumber, mayAlsoTell };
}

function lineRequest({
  card,
  conversation,
  declared,
  line,
}: PhoneLineQuestion): GatewayDecisionRequest {
  return {
    questions: [
      gatewayChoiceQuestion(
        PHONE_AGREEMENT_QUESTION_NAME,
        PHONE_AGREEMENT_QUESTION.text,
        PHONE_AGREEMENT_VERDICTS,
      ),
      gatewayChoiceQuestion(
        PHONE_FACTS_QUESTION_NAME,
        PHONE_FACTS_QUESTION.text,
        PHONE_FACTS_VERDICTS,
      ),
    ],
    data: { card: toldOnTheCard(card), conversation, declared, line },
  };
}

function confirmationRequest({
  card,
  conversation,
  agreed,
}: PhoneConfirmationQuestion): GatewayDecisionRequest {
  return {
    questions: [
      gatewayChoiceQuestion(
        PHONE_CONFIRMATION_QUESTION_NAME,
        PHONE_CONFIRMATION_QUESTION.text,
        PHONE_CONFIRMATION_VERDICTS,
      ),
    ],
    data: { card: toldOnTheCard(card), conversation, agreed },
  };
}

export class PhoneCallDecision implements PhoneCallJudgePort {
  readonly #options: GatewayDecisionOptions;

  constructor(options: GatewayDecisionOptions) {
    this.#options = options;
  }

  async line(question: PhoneLineQuestion, signal: AbortSignal): Promise<PhoneLineAnswer> {
    return parsePhoneLineDecision(
      await this.#ask(lineRequest(question), signal),
      this.#options.model,
    );
  }

  async confirmation(
    question: PhoneConfirmationQuestion,
    signal: AbortSignal,
  ): Promise<PhoneConfirmationAnswer> {
    return parsePhoneConfirmationDecision(
      await this.#ask(confirmationRequest(question), signal),
      this.#options.model,
    );
  }

  #ask(request: GatewayDecisionRequest, signal: AbortSignal): Promise<unknown> {
    return askGatewayDecision(
      this.#options,
      request,
      signal,
      (reason) => new PhoneDecisionFailure(`PHONE_JUDGE_${reason}`),
    );
  }
}
