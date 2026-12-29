import { VOICE_TURN_QUESTION } from "@himawari-agent/prompt-catalog";
import type { JudgmentPort } from "../ports/judgment.js";
import {
  VOICE_TURN_MEANINGS,
  type VoiceTurnJudgePort,
  type VoiceTurnMeaning,
} from "../ports/voice-call.js";
import { assertJudgmentDataFits } from "./judgment-data.js";

export class VoiceTurnJudgment implements VoiceTurnJudgePort {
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
    const { choice, confidence } = await this.#judge.judge({
      kind: "voiceTurn",
      instructions: VOICE_TURN_QUESTION.text,
      choices: VOICE_TURN_MEANINGS,
      data,
    });
    const sureEnough = this.#judge.settings("voiceTurn")?.minConfidence;
    return sureEnough === undefined || confidence < sureEnough ? "hand_over" : choice;
  }
}
