import {
  OWNER_INTENT_QUESTION_NAME,
  type OwnerIntentCheckPort,
  type OwnerIntentCheckRequest,
  OwnerIntentDecisionFailure,
  parseOwnerIntentDecision,
} from "@himawari-agent/application";
import { OWNER_INTENT_QUESTION } from "@himawari-agent/prompt-catalog";
import {
  askDecisionGateway,
  type DecisionGatewayFailure,
  type DecisionGatewayOptions,
  type DecisionGatewayQuestion,
  decisionGatewayBody,
} from "./decision-gateway.js";

const failure = (reason: DecisionGatewayFailure) =>
  new OwnerIntentDecisionFailure(`OWNER_INTENT_${reason}`);

function ownerIntentQuestion(request: OwnerIntentCheckRequest): DecisionGatewayQuestion {
  return {
    name: OWNER_INTENT_QUESTION_NAME,
    instructions: OWNER_INTENT_QUESTION.text,
    choices: ["explicit", "not_explicit"],
    data: {
      ownerWords: request.ownerWords,
      action: {
        tool: request.action.tool,
        operation: request.action.operation,
        parameters: request.action.parameters,
      },
    },
  };
}

export function ownerIntentRequestBody(model: string, request: OwnerIntentCheckRequest): string {
  return decisionGatewayBody(model, ownerIntentQuestion(request), failure);
}

export class OwnerIntentDecision implements OwnerIntentCheckPort {
  readonly #options: DecisionGatewayOptions;

  constructor(options: DecisionGatewayOptions) {
    this.#options = options;
  }

  async check(request: OwnerIntentCheckRequest, signal: AbortSignal): Promise<unknown> {
    const body = await askDecisionGateway(
      this.#options,
      ownerIntentQuestion(request),
      signal,
      failure,
    );
    return parseOwnerIntentDecision(body, this.#options.model);
  }
}
