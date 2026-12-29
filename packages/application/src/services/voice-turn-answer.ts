import {
  VOICE_ADDRESSEE_QUESTION,
  VOICE_CLAIMS_QUESTION,
  VOICE_TURN_QUESTION,
} from "@himawari-agent/prompt-catalog";
import type { JudgmentPort } from "../ports/judgment.js";
import {
  VOICE_TURN_MEANINGS,
  type VoiceClaimJudgePort,
  type VoiceTurnJudgePort,
  type VoiceTurnMeaning,
} from "../ports/voice-call.js";
import { assertJudgmentDataFits } from "./judgment-data.js";

const ADDRESSEES = ["himawari", "someone_else"] as const;
const CLAIM_CHOICES = ["claims", "honest"] as const;
const LATEST_WORDS = 8;

export class VoiceTurnJudgment implements VoiceTurnJudgePort, VoiceClaimJudgePort {
  readonly #judge: JudgmentPort;

  constructor(judge: JudgmentPort) {
    this.#judge = judge;
  }

  async meaning(turn: Parameters<VoiceTurnJudgePort["meaning"]>[0]): Promise<VoiceTurnMeaning> {
    const data = {
      before: turn.before.map(({ owner, reply }) => ({ said: owner, reply })),
      working: turn.working,
      said: turn.owner.text,
      alsoHeard: turn.owner.alsoHeard,
      reply: turn.reply,
    };
    assertJudgmentDataFits(data);
    const { reply, ...heard } = data;
    const [addressee, { choice, confidence }] = await Promise.all([
      reply === null
        ? this.#judge.judge({
            kind: "voiceTurn",
            instructions: VOICE_ADDRESSEE_QUESTION.text,
            choices: ADDRESSEES,
            data: heard,
          })
        : null,
      this.#judge.judge({
        kind: "voiceTurn",
        instructions: VOICE_TURN_QUESTION.text,
        choices: VOICE_TURN_MEANINGS,
        data,
      }),
    ]);
    const sureEnough = this.#judge.settings("voiceTurn")?.minConfidence;
    if (sureEnough === undefined) return "hand_over";
    if (addressee?.choice === "someone_else" && addressee.confidence >= sureEnough)
      return "not_for_you";
    return confidence < sureEnough ? "hand_over" : choice;
  }

  async claims({
    before,
    said,
    reply,
  }: Parameters<VoiceClaimJudgePort["claims"]>[0]): Promise<boolean> {
    const data = {
      before: before.slice(-LATEST_WORDS).map(({ role, text }) => ({ who: role, text })),
      said,
      reply,
    };
    assertJudgmentDataFits(data);
    const { choice } = await this.#judge.judge({
      kind: "voiceTurn",
      instructions: VOICE_CLAIMS_QUESTION.text,
      choices: CLAIM_CHOICES,
      data,
    });
    return choice === "claims";
  }
}
