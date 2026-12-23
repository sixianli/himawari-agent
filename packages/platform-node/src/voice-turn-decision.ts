import {
  parseVoiceTurnDecision,
  VOICE_TURN_HAND_OVER,
  VOICE_TURN_ONLY_CHAT,
  VOICE_TURN_QUESTION_NAME,
  VoiceTurnDecisionFailure,
  type VoiceTurnJudgePort,
} from "@himawari-agent/application";
import { VOICE_TURN_QUESTION } from "@himawari-agent/prompt-catalog";
import { redactForExternalText, sequentialPlaceholderTag } from "@himawari-agent/sensitive-capture";
import { type DecisionGatewayOptions, requestDecision } from "./decision-gateway.js";

type Turn = Parameters<VoiceTurnJudgePort["needsBrain"]>[0];

export function voiceTurnRequestBody(model: string, turn: Turn): string {
  const options = { known: new Map<string, string>(), tag: sequentialPlaceholderTag() };
  const redact = (text: string) => redactForExternalText(text, options).text;
  const maybe = (text: string | null) => (text === null ? null : redact(text));
  return JSON.stringify({
    model,
    questions: [
      {
        type: "choice",
        name: VOICE_TURN_QUESTION_NAME,
        instructions: VOICE_TURN_QUESTION.text,
        choices: [{ value: VOICE_TURN_HAND_OVER }, { value: VOICE_TURN_ONLY_CHAT }],
      },
    ],
    input: [
      {
        role: "user",
        content: [
          {
            type: "input_json",
            data: {
              before: turn.before.map(({ owner, reply }) => ({
                said: redact(owner),
                reply: maybe(reply),
              })),
              said: redact(turn.owner.text),
              alsoHeard: turn.owner.alsoHeard.map(redact),
              reply: maybe(turn.reply),
            },
          },
        ],
      },
    ],
    providerOptions: { gateway: { zeroDataRetention: true } },
  });
}

export class VoiceTurnDecision implements VoiceTurnJudgePort {
  readonly #options: DecisionGatewayOptions & { readonly waitMs: number };

  constructor(options: DecisionGatewayOptions & { readonly waitMs: number }) {
    this.#options = options;
  }

  async needsBrain(turn: Turn): Promise<boolean> {
    const body = await requestDecision(this.#options, {
      body: voiceTurnRequestBody(this.#options.model, turn),
      signal: AbortSignal.timeout(this.#options.waitMs),
      failure: (code) => new VoiceTurnDecisionFailure(`VOICE_TURN_${code}`),
    });
    return parseVoiceTurnDecision(body, this.#options.model).needsBrain;
  }
}
