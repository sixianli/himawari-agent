import { VOICE_TURN_QUESTION } from "@himawari-agent/prompt-catalog";
import type { JudgmentPort } from "../ports/judgment.js";
import type { VoiceTurnJudgePort } from "../ports/voice-call.js";
import { assertJudgmentDataFits } from "./judgment-data.js";

const VOICE_TURN_CHOICES = Object.freeze(["hand_over", "only_chat"] as const);

export class VoiceTurnJudgment implements VoiceTurnJudgePort {
  readonly #judge: JudgmentPort;

  constructor(judge: JudgmentPort) {
    this.#judge = judge;
  }

  async needsBrain(turn: Parameters<VoiceTurnJudgePort["needsBrain"]>[0]): Promise<boolean> {
    const data = {
      before: turn.before.map(({ owner, reply }) => ({ said: owner, reply })),
      said: turn.owner.text,
      alsoHeard: turn.owner.alsoHeard,
      reply: turn.reply,
    };
    assertJudgmentDataFits(data);
    const { choice, confidence } = await this.#judge.judge({
      kind: "voiceTurn",
      instructions: VOICE_TURN_QUESTION.text,
      choices: VOICE_TURN_CHOICES,
      data,
    });
    const sureEnough = this.#judge.settings("voiceTurn")?.minConfidence;
    return choice !== "only_chat" || sureEnough === undefined || confidence < sureEnough;
  }
}
