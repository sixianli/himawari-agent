import { splitSoul } from "@himawari-agent/application/runtime-port";
import { CHAT_SOUL_CHANGED_MARKER } from "@himawari-agent/prompt-catalog";
import { attachedMaterial } from "./turn-material.js";

export function soulToAttach(input: {
  readonly current: string;
  readonly frozen: string;
  readonly messages: readonly unknown[];
}): string | undefined {
  const { soul } = splitSoul(input.current);
  if (soul === undefined) return undefined;
  const marker = CHAT_SOUL_CHANGED_MARKER.text;
  const text = `${marker}\n${soul}`;
  const last = attachedMaterial(input.messages).get(marker);
  if (last === undefined) return splitSoul(input.frozen).soul === soul ? undefined : text;
  return last === text ? undefined : text;
}
