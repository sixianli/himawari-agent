export interface VoiceSightQuestion {
  readonly owner: { readonly text: string; readonly alsoHeard: readonly string[] };
  readonly before: readonly { readonly owner: string; readonly reply: string | null }[];
}

export type VoiceSightKind = "glance" | "think" | "act" | "elsewhere";

export interface VoiceSightJudgePort {
  kindOf(question: VoiceSightQuestion, signal: AbortSignal): Promise<VoiceSightKind>;
}
