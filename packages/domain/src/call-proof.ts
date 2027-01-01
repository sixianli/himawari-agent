export const CALL_PROOF_PREFIX = "device-call:";

export const HEARD_ALOUD = Object.freeze(["owner", "maybe_owner"] as const);
export type VoiceHeardAloud = (typeof HEARD_ALOUD)[number];

const aloudPrefix = (aloud: VoiceHeardAloud) => `${CALL_PROOF_PREFIX}aloud:${aloud}:`;

export function callProof(deviceId: string, aloud?: VoiceHeardAloud | undefined): string {
  return `${aloud === undefined ? CALL_PROOF_PREFIX : aloudPrefix(aloud)}${deviceId}`;
}

export function heardAloudOfProof(proof: string | null | undefined): VoiceHeardAloud | undefined {
  return HEARD_ALOUD.find((aloud) => proof?.startsWith(aloudPrefix(aloud)));
}
