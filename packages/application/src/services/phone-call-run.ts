import {
  PHONE_ASK_OWNER_FIRST,
  PHONE_LEADS,
  PHONE_ONE_MOMENT,
  PHONE_SAY_AGAIN,
  PHONE_STILL_THERE,
  PHONE_THANKS,
} from "@himawari-agent/prompt-catalog";
import type {
  PhoneCallCard,
  PhoneCallJudgePort,
  PhoneCallPace,
  PhoneFrontPort,
  PhoneLine,
  PhoneLineEnding,
  PhoneLinePort,
  PhoneOwnerPort,
  PhoneTalkModelPort,
  PhoneTurn,
} from "../ports/phone-call.js";
import { PhoneCallConversation } from "./phone-call-conversation.js";
import { type PhoneCallOver, PhoneCallTurns } from "./phone-call-turns.js";

const FIXED_PHRASES = Object.freeze([
  ...PHONE_LEADS,
  PHONE_ASK_OWNER_FIRST.text,
  PHONE_ONE_MOMENT.text,
  PHONE_SAY_AGAIN.text,
  PHONE_STILL_THERE.text,
  PHONE_THANKS.text,
]);

export type PhoneCallStage = "getting_ready" | "dialing" | "ringing" | "talking";

export type PhoneNotAnswered = PhoneLineEnding | "not_ready" | "called_off";

export type PhoneCallReport =
  | { readonly answered: true; readonly over: PhoneCallOver }
  | { readonly answered: false; readonly why: PhoneNotAnswered };

export interface PhoneCallRunOptions {
  readonly fronts: PhoneFrontPort;
  readonly lines: PhoneLinePort;
  readonly model: PhoneTalkModelPort;
  readonly judge: PhoneCallJudgePort;
  readonly pace: PhoneCallPace;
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
}

export async function runPhoneCall(
  { fronts, lines, model, judge, pace, onFailure }: PhoneCallRunOptions,
  { callId, number, card, signal, onStage, owner, onSaid }: PhoneCallRequest,
): Promise<PhoneCallReport> {
  const conversation = new PhoneCallConversation({
    card,
    model,
    judge,
    ownerIsWatching: () => owner?.watching() ?? false,
  });
  let turns: PhoneCallTurns | null = null;
  let line: PhoneLine | null = null;
  let frontIsGone = false;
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
      if (!signal.aborted) onFailure(error);
      return null;
    });
  if (!front) return { answered: false, why: signal.aborted ? "called_off" : "not_ready" };
  signal.addEventListener("abort", calledOff, { once: true });
  try {
    if (signal.aborted) return { answered: false, why: "called_off" };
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
          });
          settle(turns);
        },
        sound: (pcm) => {
          if (turns) front.shopSound(pcm);
        },
        ended: (why) => {
          if (turns) turns.lineEnded();
          else settle(why);
        },
      },
    );
    front.useLine(line);
    if (signal.aborted) beforeAnswer("called_off");
    else if (frontIsGone) beforeAnswer("not_ready");
    const talk = await answer;
    if (typeof talk === "string") return { answered: false, why: talk };
    onStage("talking");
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
