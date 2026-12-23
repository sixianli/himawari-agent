import { readChoiceDecision } from "./choice-decision.js";

export const VOICE_TURN_QUESTION_NAME = "voice_turn";
export const VOICE_TURN_HAND_OVER = "hand_over";
export const VOICE_TURN_ONLY_CHAT = "only_chat";

export class VoiceTurnDecisionFailure extends Error {
  constructor(code: string) {
    super(code);
    this.name = "VoiceTurnDecisionFailure";
  }
}

export function parseVoiceTurnDecision(body: unknown, model: string): { needsBrain: boolean } {
  const probabilities = readChoiceDecision(body, {
    model,
    name: VOICE_TURN_QUESTION_NAME,
    choices: [VOICE_TURN_HAND_OVER, VOICE_TURN_ONLY_CHAT],
    failure: (fault) => new VoiceTurnDecisionFailure(`VOICE_TURN_${fault}`),
  });
  const handOver = probabilities.get(VOICE_TURN_HAND_OVER) as number;
  return { needsBrain: handOver >= (probabilities.get(VOICE_TURN_ONLY_CHAT) as number) };
}
