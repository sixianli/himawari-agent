import {
  type Api,
  getSupportedThinkingLevels,
  type Model,
  type ModelThinkingLevel,
} from "@earendil-works/pi-ai";
import type { PiModelBinding } from "./pi-runtime-adapter.js";

export function leastThinkingLevel(model: Model<Api>) {
  return getSupportedThinkingLevels(model)[0] ?? "off";
}

export const LEVEL_SENT_WITH_EACH_MESSAGE = "each-message";

function levelMayChangeBetweenMessages(model: Model<Api>, level: string): boolean {
  const compat = (model.compat ?? {}) as { readonly supportsMidConvoEffort?: boolean };
  return level !== "off" && compat.supportsMidConvoEffort === true;
}

export function levelHeldByRequestHead(model: Model<Api>, level: string): string {
  return levelMayChangeBetweenMessages(model, level) ? LEVEL_SENT_WITH_EACH_MESSAGE : level;
}

export function oneLevelMoreThought(model: Model<Api>, level: ModelThinkingLevel) {
  if (!levelMayChangeBetweenMessages(model, level)) return level;
  const levels = getSupportedThinkingLevels(model);
  return levels[levels.indexOf(level) + 1] ?? level;
}

export function getPiModelPresentation(binding: PiModelBinding) {
  if (!binding.descriptor) throw new Error("MODEL_DESCRIPTOR_REQUIRED");
  const thinkingLevels = getSupportedThinkingLevels(binding.model);
  return {
    ref: binding.descriptor.ref,
    model: binding.model.id,
    name: binding.model.name,
    provider: binding.model.provider,
    thinkingLevels,
    raisableThinkingLevels: thinkingLevels.filter(
      (level) => oneLevelMoreThought(binding.model, level) !== level,
    ),
    images: binding.model.input.includes("image"),
  };
}
