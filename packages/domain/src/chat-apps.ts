export const CHAT_APP_PROOF_PREFIX = "chat-app:";
export const CHAT_APP_NAME = /^[a-z][a-z0-9_]{0,31}$/u;

export function chatAppProof(app: string, reference: string): string {
  if (!CHAT_APP_NAME.test(app)) throw new RangeError("CHAT_APP_NAME_INVALID");
  return `${CHAT_APP_PROOF_PREFIX}${app}:${reference}`;
}

export function chatAppOfProof(proof: string | null | undefined): string | undefined {
  if (!proof?.startsWith(CHAT_APP_PROOF_PREFIX)) return undefined;
  const app = proof.slice(CHAT_APP_PROOF_PREFIX.length).split(":", 1)[0];
  return app !== undefined && CHAT_APP_NAME.test(app) ? app : undefined;
}
