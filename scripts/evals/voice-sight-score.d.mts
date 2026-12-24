import type { VoiceSightChoice, VoiceSightKind } from "@himawari-agent/application";

export interface VoiceSightCase {
  readonly id: string;
  readonly expect: VoiceSightChoice;
  readonly careful?: boolean;
  readonly withoutPicture?: boolean;
}
export type VoiceSightFault = "lostWork" | "blind" | "careless" | "misplaced" | "unanswered";
export const VOICE_SIGHT_PASS_SHARE: number;
export function faultOf(asked: VoiceSightCase, kind: VoiceSightKind | null): VoiceSightFault | null;
export function scoreVoiceSight(
  outcomes: readonly { readonly case: VoiceSightCase; readonly kind: VoiceSightKind | null }[],
): {
  readonly total: number;
  readonly right: number;
  readonly faults: Readonly<Record<VoiceSightFault, readonly string[]>>;
  readonly problems: readonly string[];
};
