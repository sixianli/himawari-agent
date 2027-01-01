import {
  type OwnSection,
  ownSectionIn,
  splitOwnSections,
} from "@himawari-agent/application/runtime-port";
import { CHAT_LOOK_CHANGED_MARKER, CHAT_SOUL_CHANGED_MARKER } from "@himawari-agent/prompt-catalog";
import { attachedMaterial } from "./turn-material.js";

const MARKERS: Readonly<Record<OwnSection["kind"], string>> = {
  look: CHAT_LOOK_CHANGED_MARKER.text,
  soul: CHAT_SOUL_CHANGED_MARKER.text,
};

export function ownSectionsToAttach(input: {
  readonly current: string;
  readonly frozen: string;
  readonly messages: readonly unknown[];
}): readonly string[] {
  const attached = attachedMaterial(input.messages);
  return splitOwnSections(input.current).own.flatMap(({ kind, text }) => {
    const marker = MARKERS[kind];
    const block = `${marker}\n${text}`;
    const last = attached.get(marker);
    const known = last === undefined ? ownSectionIn(input.frozen, kind) === text : last === block;
    return known ? [] : [block];
  });
}
