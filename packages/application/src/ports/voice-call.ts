export interface VoiceFrontHandlers {
  onConnected(): void;
  onReady(): void;
  onSound(sound: Uint8Array): void;
  onEvent(event: VoiceFrontEvent): void;
  onGone(reason: VoiceFrontGoneReason): void;
}

export type VoiceFrontGoneReason = "credit" | "unreachable" | "failed";

export type VoiceFrontEvent =
  | { readonly type: "hearing" }
  | { readonly type: "heard"; readonly text: string }
  | { readonly type: "reply_started"; readonly reads: VoiceNote | null }
  | { readonly type: "reply_text"; readonly text: string }
  | { readonly type: "reply_written" }
  | { readonly type: "reply_stopped" }
  | { readonly type: "reply_done"; readonly text: string; readonly cut: boolean }
  | { readonly type: "handed_over"; readonly text: string }
  | ({ readonly type: "voice" } & VoiceInUse);

export interface VoiceInUse {
  readonly voice: "phone" | "machine";
  readonly why: VoiceFrontGoneReason | null;
}

export interface VoiceSaid {
  readonly role: "owner" | "himawari";
  readonly text: string;
}

export interface VoiceAnswerPart {
  readonly runId: string;
  readonly partId: string;
}

export type VoiceNote =
  | {
      readonly kind: "answer";
      readonly messageId: string | null;
      readonly part?: VoiceAnswerPart;
    }
  | { readonly kind: "progress" };

export type VoiceBrainAnswer = {
  readonly outcome: "done" | "failed" | "stopped";
  readonly text: string;
};

export interface VoiceAnswerPiece {
  readonly part: VoiceAnswerPart;
  readonly messageId: string | null;
  readonly text: string;
  readonly last: boolean;
}

export interface VoiceFront {
  begin(before: readonly VoiceSaid[]): void;
  phoneWords?(text: string): void;
  ownerStillSpeaks?(): void;
  phonePlayed?(): void;
  hear(sound: Uint8Array): void;
  alreadyAsked(text: string): void;
  answer(answer: VoiceBrainAnswer, messageId: string | null): void;
  readOn(piece: VoiceAnswerPiece): void;
  progress(text: string): void;
  asksOwner(title: string): void;
  beQuiet(): void;
  notForYou?(): void;
  close(): void;
}

export interface VoiceFrontPort {
  open(callId: string, handlers: VoiceFrontHandlers): VoiceFront;
}

export type VoiceCallEndReason =
  | "owner"
  | "quiet"
  | "phone_gone"
  | "elsewhere"
  | "credit"
  | "failed"
  | "microphone"
  | "closing";

export type VoiceCallState = "connecting" | "live";

export type VoicePhoneMessage =
  | ({ readonly type: "state"; readonly state: VoiceCallState } & Partial<VoiceInUse>)
  | { readonly type: "settle"; readonly throughMs: number }
  | {
      readonly type: "heard";
      readonly from: number;
      readonly to: number;
      readonly text: string;
      readonly final: boolean;
    }
  | {
      readonly type: "speaking";
      readonly reply: number;
      readonly readsMessageId: string | null;
      readonly voice?: VoiceInUse["voice"];
    }
  | { readonly type: "saying"; readonly reply: number; readonly text: string }
  | { readonly type: "stop"; readonly reply: number }
  | { readonly type: "said"; readonly reply: number }
  | {
      readonly type: "kept";
      readonly throughMs: number;
      readonly ownerMessageId: string | null;
      readonly reply: number | null;
      readonly replyMessageId: string | null;
    }
  | { readonly type: "ended"; readonly reason: VoiceCallEndReason };

export interface VoicePhone {
  send(message: VoicePhoneMessage): void;
  play(sound: Uint8Array): void;
  leave(): void;
}

export interface VoiceOwnerWords {
  readonly text: string;
  readonly alsoHeard: readonly string[];
}

export interface VoiceExchange {
  readonly turnId: string;
  readonly owner: VoiceOwnerWords;
  readonly reply: { readonly text: string; readonly cut: boolean } | null;
}

export type VoiceBrainNews =
  | {
      readonly type: "answered";
      readonly runId: string;
      readonly messageId: string | null;
      readonly answer: VoiceBrainAnswer;
    }
  | {
      readonly type: "writing";
      readonly runId: string;
      readonly partId: string;
      readonly soFar: string;
    }
  | { readonly type: "over"; readonly runId: string }
  | { readonly type: "doing"; readonly text: string }
  | { readonly type: "asks"; readonly approvalId: string; readonly title: string };

export interface VoiceBrainPort {
  ask(input: {
    readonly turnId: string;
    readonly owner: VoiceOwnerWords;
    readonly frontClaimed: string | null;
    readonly seen: string | null;
  }): Promise<{ readonly messageId: string; readonly runId: string }>;
  listen(listener: (news: VoiceBrainNews) => void): () => void;
}

export const VOICE_TURN_MEANINGS = Object.freeze(["hand_over", "only_chat", "be_quiet"] as const);
export type VoiceTurnMeaning = (typeof VOICE_TURN_MEANINGS)[number] | "not_for_you";

export interface VoiceTurnBefore {
  readonly owner: string | null;
  readonly reply: string | null;
}

export interface VoiceTurnJudgePort {
  meaning(input: {
    readonly owner: VoiceOwnerWords;
    readonly reply: string | null;
    readonly before: readonly VoiceTurnBefore[];
    readonly working: readonly string[];
  }): Promise<VoiceTurnMeaning>;
}

export interface VoiceClaimJudgePort {
  claims(input: {
    readonly before: readonly VoiceSaid[];
    readonly said: string;
    readonly reply: string;
  }): Promise<boolean>;
}

export interface VoiceTranscriptPort {
  keepExchange(
    exchange: VoiceExchange,
  ): Promise<{ readonly ownerMessageId: string; readonly replyMessageId: string | null }>;
  keepReply(input: {
    readonly turnId: string;
    readonly text: string;
    readonly cut: boolean;
  }): Promise<{ readonly messageId: string }>;
  stoppedReading(input: { readonly messageId: string; readonly lastWords: string }): Promise<void>;
}

export interface VoiceEar {
  writeDown(sound: Uint8Array): Promise<string>;
  close(): void;
}

export interface VoiceEarPort {
  open(): VoiceEar;
}

export interface VoiceCallReport {
  readonly reason: VoiceCallEndReason;
  readonly seconds: number;
  readonly micSeconds: number;
  readonly silentSeconds: number;
  readonly speechSeconds: number;
  readonly loudestDecibels: number | null;
  readonly phonePieces: number;
  readonly ownPieces: number;
  readonly withheldPieces: number;
  readonly slowestWritingMs: number;
  readonly firstWordsMs: number | null;
  readonly replies: number;
  readonly firstReplyMs: number | null;
  readonly phoneSpokeSeconds: number;
  readonly machineMs: number | null;
}

export interface VoiceClock {
  now(): number;
  after(milliseconds: number, run: () => void): () => void;
}
