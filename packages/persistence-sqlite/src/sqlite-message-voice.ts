import type { FoldedOwnerMessage } from "@himawari-agent/application";
import { CALL_PROOF_PREFIX, chatAppOfProof, heardAloudOfProof } from "@himawari-agent/domain";

const PHONE_VOICE_PROOF_PREFIX = "device-voice:";
const TALK_PROOF_PREFIX = "device-talk:";

export function spokenThrough(
  sourceProofRef: string | null,
): Pick<FoldedOwnerMessage, "viaPhoneVoice" | "viaTalk" | "viaCall" | "aloud" | "chatApp"> {
  const chatApp = chatAppOfProof(sourceProofRef);
  const aloud = heardAloudOfProof(sourceProofRef);
  return {
    ...(sourceProofRef?.startsWith(PHONE_VOICE_PROOF_PREFIX)
      ? { viaPhoneVoice: true as const }
      : {}),
    ...(sourceProofRef?.startsWith(TALK_PROOF_PREFIX) ? { viaTalk: true as const } : {}),
    ...(sourceProofRef?.startsWith(CALL_PROOF_PREFIX) ? { viaCall: true as const } : {}),
    ...(aloud === undefined ? {} : { aloud }),
    ...(chatApp === undefined ? {} : { chatApp }),
  };
}
