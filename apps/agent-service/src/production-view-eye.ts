import type { PictureGlancePort, VoiceCallViewConfiguration } from "@himawari-agent/application";
import { PICTURE_DESCRIBE } from "@himawari-agent/prompt-catalog";
import {
  boundPictureModel,
  type ModelResponse,
  type PiModelBindingPort,
  PiPictureGlance,
  type PiPictureGlanceOptions,
} from "@himawari-agent/runtime-pi";

export interface ViewEyeOptions
  extends Pick<PiPictureGlanceOptions, "egress" | "egressContext" | "fetch" | "onUsage"> {
  readonly onResponse?: (response: ModelResponse) => void;
  readonly models: PiModelBindingPort;
  readonly view: VoiceCallViewConfiguration;
}

export function viewEye({
  models,
  view,
  onResponse,
  ...reported
}: ViewEyeOptions): PictureGlancePort {
  const { eyeModelRef: modelRef, maxOutputTokens, timeoutMs } = view;
  return {
    look: async (request, signal) => {
      const binding = await models.resolve(modelRef);
      if (!binding.model.input.includes("image")) throw new Error("VIEW_EYE_CANNOT_SEE");
      return new PiPictureGlance({
        ...reported,
        ...(onResponse ? { onResponse: (response) => onResponse({ ...response, modelRef }) } : {}),
        model: boundPictureModel(binding),
        prompt: PICTURE_DESCRIBE.text,
        maxOutputTokens,
        timeoutMs,
      }).look(request, signal);
    },
  };
}
