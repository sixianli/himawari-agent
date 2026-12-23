import { type Api, getSupportedThinkingLevels, type Model } from "@earendil-works/pi-ai";
import type { PiModelBinding } from "./pi-runtime-adapter.js";

export function leastThinkingLevel(model: Model<Api>) {
  return getSupportedThinkingLevels(model)[0] ?? "off";
}

export const LEVEL_SENT_WITH_EACH_MESSAGE = "each-message";

export function levelHeldByRequestHead(model: Model<Api>, level: string): string {
  const compat = (model.compat ?? {}) as { readonly supportsMidConvoEffort?: boolean };
  return level !== "off" && compat.supportsMidConvoEffort === true
    ? LEVEL_SENT_WITH_EACH_MESSAGE
    : level;
}

export function getPiModelPresentation(binding: PiModelBinding) {
  if (!binding.descriptor) throw new Error("MODEL_DESCRIPTOR_REQUIRED");
  return {
    ref: binding.descriptor.ref,
    model: binding.model.id,
    name: binding.model.name,
    provider: binding.model.provider,
    thinkingLevels: getSupportedThinkingLevels(binding.model),
    images: binding.model.input.includes("image"),
  };
}
