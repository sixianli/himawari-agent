import {
  PHONE_ASK_OWNER_FIRST,
  PHONE_BACK_AGAIN,
  PHONE_LEADS,
  PHONE_ONE_MOMENT,
  PHONE_OWNER_COMES,
  PHONE_SAY_AGAIN,
  PHONE_STILL_THERE,
  PHONE_THANKS,
} from "@himawari-agent/prompt-catalog";
import {
  type PhoneCallCard,
  type PhoneCallControls,
  type PhoneCallJudgePort,
  type PhoneCallPace,
  type PhoneCallSounds,
  type PhoneFrontPort,
  type PhoneLine,
  type PhoneLineEnding,
  type PhoneLinePort,
  type PhoneOwnerOnLine,
  type PhoneOwnerPort,
  type PhoneTalkModelPort,
  type PhoneTurn,
  PhoneVoiceUsedUp,
} from "../ports/phone-call.js";
import { PhoneCallConversation } from "./phone-call-conversation.js";
import { type PhoneCallOver, PhoneCallTurns } from "./phone-call-turns.js";
import type { PhoneRecordings } from "./phone-recordings.js";

const FIXED_PHRASES = Object.freeze([
  ...PHONE_LEADS,
  PHONE_ASK_OWNER_FIRST.text,
  PHONE_BACK_AGAIN.text,
  PHONE_ONE_MOMENT.text,
  PHONE_OWNER_COMES.text,
  PHONE_SAY_AGAIN.text,
  PHONE_STILL_THERE.text,
  PHONE_THANKS.text,
]);

export type PhoneCallStage = "getting_ready" | "dialing" | "ringing" | "talking";

export type PhoneNotAnswered = PhoneLineEnding | "not_ready" | "voice_used_up" | "called_off";

export type PhoneCallReport =
  | { readonly answered: true; readonly over: PhoneCallOver }
  | { readonly answered: false; readonly why: PhoneNotAnswered };

export interface PhoneCallRunOptions {
  readonly fronts: PhoneFrontPort;
  readonly lines: PhoneLinePort;
  readonly model: PhoneTalkModelPort;
  readonly judge: PhoneCallJudgePort;
  readonly pace: PhoneCallPace;
  readonly recordings: Pick<PhoneRecordings, "record">;
  readonly onFailure: (error: unknown) => void;
}

export interface PhoneCallRequest {
  readonly callId: string;
  readonly number: string;
  readonly card: PhoneCallCard;
  readonly signal: AbortSignal;
  readonly onStage: (stage: PhoneCallStage) => void;
  readonly owner?: PhoneOwnerPort;
  readonly onSaid?: (saidSoFar: readonly PhoneTurn[]) => void;
  readonly onControls?: (controls: PhoneCallControls) => void;
  readonly onOwnerOnLine?: (now: PhoneOwnerOnLine) => void;
  readonly sounds?: PhoneCallSounds;
}

function overheard(line: PhoneLine, sounds: PhoneCallSounds): PhoneLine {
  return {
    play: (pcm) => {
      sounds.sound("himawari", pcm);
      return line.play(pcm);
    },
    stop: () => {
      sounds.hush();
      line.stop();
    },
    hangUp: () => line.hangUp(),
  };
}

export async function runPhoneCall(
  { fronts, lines, model, judge, pace, recordings, onFailure }: PhoneCallRunOptions,
  request: PhoneCallRequest,
): Promise<PhoneCallReport> {
  const { callId, number, card, signal, onStage, owner, onSaid, onControls, sounds } = request;
  let ownerIsOnLine = false;
  const conversation = new PhoneCallConversation({
    card,
    model,
    judge,
    ownerIsWatching: () => owner?.watching() ?? false,
  });
  let turns: PhoneCallTurns | null = null;
  let line: PhoneLine | null = null;
  let frontIsGone = false;
  let whyNotReady: "not_ready" | "voice_used_up" = "not_ready";
  let settle: (ending: PhoneCallTurns | PhoneNotAnswered) => void = () => undefined;
  const answer = new Promise<PhoneCallTurns | PhoneNotAnswered>((resolve) => {
    settle = resolve;
  });
  const beforeAnswer = (why: "not_ready" | "called_off") => {
    settle(why);
    line?.hangUp();
  };
  const calledOff = () => {
    if (turns) turns.giveUp();
    else beforeAnswer("called_off");
  };
  onStage("getting_ready");
  const front = await fronts
    .open(
      { callId, phrases: FIXED_PHRASES },
      {
        shopTalking: () => turns?.shopTalking(),
        shopQuiet: () => turns?.shopQuiet(),
        shopWords: (heard) => turns?.shopWords(heard),
        gone: () => {
          frontIsGone = true;
          if (turns) turns.giveUp();
          else beforeAnswer("not_ready");
        },
      },
      signal,
    )
    .catch((error: unknown) => {
      if (error instanceof PhoneVoiceUsedUp) whyNotReady = "voice_used_up";
      else if (!signal.aborted) onFailure(error);
      return null;
    });
  if (!front) return { answered: false, why: signal.aborted ? "called_off" : whyNotReady };
  signal.addEventListener("abort", calledOff, { once: true });
  try {
    if (signal.aborted) return { answered: false, why: "called_off" };
    if (!frontIsGone) await recordings.record(front, card.onBehalfOf).catch(onFailure);
    if (frontIsGone) return { answered: false, why: "not_ready" };
    onStage("dialing");
    line = await lines.dial(
      { callId, number },
      {
        ringing: () => onStage("ringing"),
        pickedUp: () => {
          turns = new PhoneCallTurns({
            conversation,
            voice: front,
            pace,
            onFailure,
            ...(owner ? { owner } : {}),
            ...(onSaid ? { onSaid } : {}),
            onOwnerOnLine: (now) => {
              ownerIsOnLine = now === "yes";
              request.onOwnerOnLine?.(now);
            },
          });
          settle(turns);
        },
        sound: (pcm) => {
          if (!turns) return;
          front.shopSound(pcm);
          sounds?.sound("shop", pcm);
        },
        ended: (why) => {
          if (turns) turns.lineEnded();
          else settle(why);
        },
      },
    );
    front.useLine(sounds ? overheard(line, sounds) : line);
    if (signal.aborted) beforeAnswer("called_off");
    else if (frontIsGone) beforeAnswer("not_ready");
    const talk = await answer;
    if (typeof talk === "string") return { answered: false, why: talk };
    onStage("talking");
    const dialed = line;
    onControls?.({
      write: (note) => talk.ownerWrote(note),
      takeOver: () => talk.ownerTakesOver(),
      handBack: () => talk.ownerHandsBack(),
      ownerSound: (pcm) => {
        if (ownerIsOnLine) dialed.play(pcm).catch(onFailure);
      },
    });
    talk.pickedUp();
    return { answered: true, over: await talk.over };
  } catch (error) {
    onFailure(error);
    return { answered: false, why: "failed" };
  } finally {
    signal.removeEventListener("abort", calledOff);
    front.close();
  }
}
