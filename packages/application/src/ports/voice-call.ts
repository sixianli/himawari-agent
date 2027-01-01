import type { VoiceHeardAloud } from "@himawari-agent/domain";
import type { RuntimeProjectionImage } from "./intelligence.js";

export const VOICE_CALL_SOURCE_ATTRIBUTE = 'source="voice-call"';

export type { VoiceHeardAloud };

export const ALOUD_ATTRIBUTES: Readonly<Record<VoiceHeardAloud, string>> = {
  owner: 'aloud="true"',
  maybe_owner: 'aloud="true" speaker="unsure"',
};

export type VoiceCallEndReason =
  | "owner"
  | "quiet"
  | "phone_gone"
  | "elsewhere"
  | "failed"
  | "microphone"
  | "closing";

export type VoiceCallState = "connecting" | "live";

export type VoiceCallNow =
  | { readonly now: "listening" | "thinking" | "speaking" }
  | { readonly now: "working" | "asking"; readonly about: string };

export type VoicePhoneMessage =
  | ({
      readonly type: "state";
      readonly state: VoiceCallState;
      readonly sees?: true;
    } & VoiceCallNow)
  | { readonly type: "view"; readonly state: "close" }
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
      readonly voice: "phone";
    }
  | { readonly type: "saying"; readonly reply: number; readonly text: string }
  | { readonly type: "stop"; readonly reply: number }
  | { readonly type: "said"; readonly reply: number }
  | {
      readonly type: "kept";
      readonly throughMs: number;
      readonly ownerMessageId: string | null;
      readonly reply: null;
      readonly replyMessageId: null;
    }
  | { readonly type: "ended"; readonly reason: VoiceCallEndReason };

export interface VoicePhone {
  send(message: VoicePhoneMessage): void;
  leave(): void;
}

export interface VoiceSentence {
  readonly turnId: string;
  readonly text: string;
  readonly aloud?: VoiceHeardAloud;
}

export type VoiceBrainAnswer = {
  readonly outcome: "done" | "failed" | "stopped";
  readonly text: string;
};

export type VoiceBrainNews =
  | { readonly type: "started"; readonly runId: string }
  | {
      readonly type: "writing";
      readonly runId: string;
      readonly partId: string;
      readonly soFar: string;
      readonly over: boolean;
    }
  | { readonly type: "doing"; readonly runId: string; readonly what: string }
  | { readonly type: "steps"; readonly runId: string; readonly allOver: boolean }
  | { readonly type: "urges"; readonly runId: string; readonly jobRunId: string }
  | { readonly type: "takes_back"; readonly runId: string }
  | { readonly type: "sent_away"; readonly runId: string }
  | { readonly type: "trying_again"; readonly runId: string }
  | {
      readonly type: "answered";
      readonly runId: string;
      readonly messageId: string | null;
      readonly answer: VoiceBrainAnswer;
    }
  | { readonly type: "over"; readonly runId: string }
  | {
      readonly type: "asks";
      readonly approvals: readonly {
        readonly approvalId: string;
        readonly runId: string;
        readonly title: string;
      }[];
    }
  | { readonly type: "stops_looking" }
  | { readonly type: "hangs_up"; readonly runId: string };

export interface VoiceBrainPort {
  askAhead(sentence: VoiceSentence): void;
  dropAhead(): void;
  ask(sentence: VoiceSentence): {
    readonly runId: string;
    readonly kept: Promise<{ readonly messageId: string }>;
  };
  speaks(runId: string): void;
  leaves(runId: string): void;
  listen(listener: (news: VoiceBrainNews) => void): () => void;
}

export interface VoiceReadingPort {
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
  readonly sentences: number;
  readonly replies: number;
  readonly answerWaitsMs: readonly number[];
  readonly hungUpAfterMs: number | null;
  readonly phoneSpokeSeconds: number;
  readonly cutIns: number;
}

export interface RunInCallPort {
  spokenInCall(runId: string): Promise<boolean>;
  sentAway?(runId: string): Promise<boolean>;
  pictureSaidWith?(runId: string): Promise<RuntimeProjectionImage | undefined>;
  hangUp(runId: string): void;
  tryingAgain(runId: string): void;
}

export interface VoiceClock {
  now(): number;
  after(milliseconds: number, run: () => void): () => void;
}
