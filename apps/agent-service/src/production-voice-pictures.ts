import type { PictureGlancePort, VoiceCallViewConfiguration } from "@himawari-agent/application";
import { PICTURE_DESCRIBE, PICTURE_EYE } from "@himawari-agent/prompt-catalog";
import {
  boundPictureModel,
  type ModelResponse,
  type PiModelBindingPort,
  PiPictureGlance,
  type PiPictureGlanceOptions,
} from "@himawari-agent/runtime-pi";

export interface VoicePictureModels {
  readonly eye: PictureGlancePort;
  readonly describer: PictureGlancePort;
}

export interface VoicePictureModelsOptions
  extends Pick<PiPictureGlanceOptions, "egress" | "egressContext" | "fetch" | "onUsage"> {
  readonly onResponse?: (response: ModelResponse) => void;
  readonly models: PiModelBindingPort;
  readonly view: VoiceCallViewConfiguration;
}

export function voicePictureModels({
  models,
  view,
  onResponse,
  ...reported
}: VoicePictureModelsOptions): VoicePictureModels {
  const looker = (prompt: string): PictureGlancePort => ({
    look: async (request, signal) => {
      const binding = await models.resolve(view.eyeModelRef);
      if (!binding.model.input.includes("image")) throw new Error("VOICE_EYE_CANNOT_SEE");
      return new PiPictureGlance({
        ...reported,
        ...(onResponse
          ? { onResponse: (response) => onResponse({ ...response, modelRef: view.eyeModelRef }) }
          : {}),
        model: boundPictureModel(binding),
        prompt,
        maxOutputTokens: view.maxOutputTokens,
        timeoutMs: view.timeoutMs,
      }).look(request, signal);
    },
  });
  return { eye: looker(PICTURE_EYE.text), describer: looker(PICTURE_DESCRIBE.text) };
}
