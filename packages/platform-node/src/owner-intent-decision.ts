import {
  OUTSIDE_EFFECT_QUESTION_NAME,
  OUTSIDE_EFFECT_VERDICTS,
  OWNER_INTENT_QUESTION_NAME,
  type OwnerIntentCheckPort,
  type OwnerIntentCheckRequest,
  OwnerIntentDecisionFailure,
  parseOwnerIntentDecision,
} from "@himawari-agent/application";
import { OUTSIDE_EFFECT_QUESTION, OWNER_INTENT_QUESTION } from "@himawari-agent/prompt-catalog";
import {
  askDecisionGateway,
  type DecisionGatewayFailure,
  type DecisionGatewayOptions,
  type DecisionGatewayRequest,
  decisionGatewayBody,
} from "./decision-gateway.js";

const failure = (reason: DecisionGatewayFailure) =>
  new OwnerIntentDecisionFailure(`OWNER_INTENT_${reason}`);

function ownerIntentQuestions({
  ownerWords,
  action,
}: OwnerIntentCheckRequest): DecisionGatewayRequest {
  return {
    questions: [
      {
        name: OWNER_INTENT_QUESTION_NAME,
        instructions: OWNER_INTENT_QUESTION.text,
        choices: ["explicit", "not_explicit"],
      },
      ...(action.outsideEffectUnknown
        ? [
            {
              name: OUTSIDE_EFFECT_QUESTION_NAME,
              instructions: OUTSIDE_EFFECT_QUESTION.text,
              choices: OUTSIDE_EFFECT_VERDICTS,
            },
          ]
        : []),
    ],
    data: {
      ownerWords,
      action: {
        tool: action.tool,
        operation: action.operation,
        parameters: action.parameters,
      },
    },
  };
}

export function ownerIntentRequestBody(model: string, request: OwnerIntentCheckRequest): string {
  return decisionGatewayBody(model, ownerIntentQuestions(request), failure);
}

export class OwnerIntentDecision implements OwnerIntentCheckPort {
  readonly #options: DecisionGatewayOptions;

  constructor(options: DecisionGatewayOptions) {
    this.#options = options;
  }

  async check(request: OwnerIntentCheckRequest, signal: AbortSignal): Promise<unknown> {
    const body = await askDecisionGateway(
      this.#options,
      ownerIntentQuestions(request),
      signal,
      failure,
    );
    return parseOwnerIntentDecision(body, this.#options.model, {
      outsideEffect: request.action.outsideEffectUnknown === true,
    });
  }
}
