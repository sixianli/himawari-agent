import type { FoldedOwnerMessage } from "@himawari-agent/application";
import { chatAppOfProof } from "@himawari-agent/domain";

const PHONE_VOICE_PROOF_PREFIX = "device-voice:";
const TALK_PROOF_PREFIX = "device-talk:";
const CALL_PROOF_PREFIX = "device-call:";

export function spokenThrough(
  sourceProofRef: string | null,
): Pick<FoldedOwnerMessage, "viaPhoneVoice" | "viaTalk" | "viaCall" | "chatApp"> {
  const chatApp = chatAppOfProof(sourceProofRef);
  return {
    ...(sourceProofRef?.startsWith(PHONE_VOICE_PROOF_PREFIX)
      ? { viaPhoneVoice: true as const }
      : {}),
    ...(sourceProofRef?.startsWith(TALK_PROOF_PREFIX) ? { viaTalk: true as const } : {}),
    ...(sourceProofRef?.startsWith(CALL_PROOF_PREFIX) ? { viaCall: true as const } : {}),
    ...(chatApp === undefined ? {} : { chatApp }),
  };
}
