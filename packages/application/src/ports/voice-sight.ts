import type { LivePicture } from "./picture-glance.js";
import type { VoiceOwnerWords } from "./voice-call.js";

export interface CoveredArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CallPicture extends LivePicture {
  readonly takenAtMs: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly orientation: "up" | "down" | "left" | "right";
  readonly covered: readonly CoveredArea[];
}

export interface VoiceSightQuestion {
  readonly owner: VoiceOwnerWords;
  readonly before: readonly { readonly owner: string | null; readonly reply: string | null }[];
}

export type VoiceSightKind = "glance" | "think" | "act" | "elsewhere";

export interface VoiceSightJudgePort {
  kindOf(question: VoiceSightQuestion, signal: AbortSignal): Promise<VoiceSightKind>;
}

export type VoiceSightLook =
  | { readonly kind: "elsewhere" }
  | { readonly kind: "answered"; readonly text: Promise<string | null> }
  | { readonly kind: "act"; readonly seen: Promise<string | null> };

export interface VoiceSightPort {
  look(question: VoiceSightQuestion): Promise<VoiceSightLook> | null;
  stop(): void;
}
