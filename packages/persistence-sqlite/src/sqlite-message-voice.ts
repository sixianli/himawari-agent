import type { FoldedOwnerMessage } from "@himawari-agent/application";

const PHONE_VOICE_PROOF_PREFIX = "device-voice:";
const TALK_PROOF_PREFIX = "device-talk:";

export function spokenThrough(
  sourceProofRef: string | null,
): Pick<FoldedOwnerMessage, "viaPhoneVoice" | "viaTalk"> {
  return {
    ...(sourceProofRef?.startsWith(PHONE_VOICE_PROOF_PREFIX)
      ? { viaPhoneVoice: true as const }
      : {}),
    ...(sourceProofRef?.startsWith(TALK_PROOF_PREFIX) ? { viaTalk: true as const } : {}),
  };
}
