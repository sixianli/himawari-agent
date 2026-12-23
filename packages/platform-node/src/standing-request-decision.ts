import {
  parseStandingRequestDecision,
  STANDING_REQUEST_CHOICES,
  STANDING_REQUEST_QUESTION_NAME,
  StandingRequestDecisionFailure,
  type StandingRequestDecisionPort,
  type StandingRequestQuestion,
} from "@himawari-agent/application";
import { STANDING_REQUEST_QUESTION } from "@himawari-agent/prompt-catalog";
import {
  askDecisionGateway,
  type DecisionGatewayOptions,
  type DecisionGatewayRequest,
} from "./decision-gateway.js";

const OWNER_MESSAGE_CHARACTERS = 4_000;
const HIMAWARI_BEFORE_CHARACTERS = 2_000;

function standingRequest(question: StandingRequestQuestion): DecisionGatewayRequest {
  return {
    questions: [
      {
        name: STANDING_REQUEST_QUESTION_NAME,
        instructions: STANDING_REQUEST_QUESTION.text,
        choices: STANDING_REQUEST_CHOICES,
      },
    ],
    data: {
      change: question.change,
      ownerMessage: question.ownerMessage.slice(0, OWNER_MESSAGE_CHARACTERS),
      quote: question.quote,
      himawariBefore: question.himawariBefore?.slice(-HIMAWARI_BEFORE_CHARACTERS) ?? null,
      rule: question.rule,
      existing: question.existing,
    },
  };
}

export class StandingRequestDecision implements StandingRequestDecisionPort {
  readonly #options: DecisionGatewayOptions;

  constructor(options: DecisionGatewayOptions) {
    this.#options = options;
  }

  async yesPermille(question: StandingRequestQuestion, signal: AbortSignal): Promise<number> {
    const { model } = this.#options;
    return parseStandingRequestDecision(
      await askDecisionGateway(
        this.#options,
        standingRequest(question),
        signal,
        (reason) => new StandingRequestDecisionFailure(`STANDING_REQUEST_${reason}`),
      ),
      model,
    );
  }
}
