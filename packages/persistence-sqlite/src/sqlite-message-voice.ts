import type { FoldedOwnerMessage } from "@himawari-agent/application";
import { chatAppOfProof } from "@himawari-agent/domain";

const PHONE_VOICE_PROOF_PREFIX = "device-voice:";
const TALK_PROOF_PREFIX = "device-talk:";

export function spokenThrough(
  sourceProofRef: string | null,
): Pick<FoldedOwnerMessage, "viaPhoneVoice" | "viaTalk" | "chatApp"> {
  const chatApp = chatAppOfProof(sourceProofRef);
  return {
    ...(sourceProofRef?.startsWith(PHONE_VOICE_PROOF_PREFIX)
      ? { viaPhoneVoice: true as const }
      : {}),
    ...(sourceProofRef?.startsWith(TALK_PROOF_PREFIX) ? { viaTalk: true as const } : {}),
    ...(chatApp === undefined ? {} : { chatApp }),
  };
}
