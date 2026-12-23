import { VOICE_SIGHT_QUESTION } from "@himawari-agent/prompt-catalog";
import type { JudgmentAnswer, JudgmentPort } from "../ports/judgment.js";
import type {
  VoiceSightJudgePort,
  VoiceSightKind,
  VoiceSightQuestion,
} from "../ports/voice-sight.js";

export const VOICE_SIGHT_CHOICES = Object.freeze([
  "one_look",
  "needs_thought",
  "needs_work",
  "not_about_picture",
] as const);
export type VoiceSightChoice = (typeof VOICE_SIGHT_CHOICES)[number];

const KIND: Readonly<Record<VoiceSightChoice, VoiceSightKind>> = Object.freeze({
  one_look: "glance",
  needs_thought: "think",
  needs_work: "act",
  not_about_picture: "elsewhere",
});

export function voiceSightKind(
  { choice, confidence }: JudgmentAnswer<VoiceSightChoice>,
  minimumConfidence: number,
): VoiceSightKind {
  return confidence < minimumConfidence ? "think" : KIND[choice];
}

export class VoiceSightJudgment implements VoiceSightJudgePort {
  readonly #judge: JudgmentPort;
  readonly #minimumConfidence: number;

  constructor(judge: JudgmentPort, minimumConfidence: number) {
    this.#judge = judge;
    this.#minimumConfidence = minimumConfidence;
  }

  ask(
    { owner, before }: VoiceSightQuestion,
    signal?: AbortSignal,
  ): Promise<JudgmentAnswer<VoiceSightChoice>> {
    return this.#judge.judge(
      {
        kind: "voiceSight",
        instructions: VOICE_SIGHT_QUESTION.text,
        choices: VOICE_SIGHT_CHOICES,
        data: {
          before: before.map((turn) => ({ said: turn.owner, reply: turn.reply })),
          said: owner.text,
          alsoHeard: owner.alsoHeard,
        },
      },
      signal,
    );
  }

  async kindOf(question: VoiceSightQuestion, signal: AbortSignal): Promise<VoiceSightKind> {
    return voiceSightKind(await this.ask(question, signal), this.#minimumConfidence);
  }
}
