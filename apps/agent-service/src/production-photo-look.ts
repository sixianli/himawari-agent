import { PHOTOS_LOOK } from "@himawari-agent/prompt-catalog";
import {
  boundPictureModel,
  type ModelResponse,
  type PiModelBindingPort,
  PiPictureGlance,
  type PiPictureGlanceOptions,
} from "@himawari-agent/runtime-pi";
import type { DeviceActionPicture } from "./production-device-action-files.js";

export const PHOTO_LOOK_OUTPUT_TOKENS = 1_200;
export const PHOTO_LOOK_TIMEOUT_MS = 45_000;

export interface PhotoLookRequest {
  readonly modelRef: string;
  readonly asked: string;
  readonly sheet: DeviceActionPicture;
}

export type PhotoLook = (request: PhotoLookRequest) => Promise<string | null>;

export interface PhotoLookOptions
  extends Pick<PiPictureGlanceOptions, "egress" | "egressContext" | "fetch" | "onUsage"> {
  readonly models: PiModelBindingPort;
  readonly onResponse?: (response: ModelResponse) => void;
}

export function photoLook({ models, onResponse, ...reported }: PhotoLookOptions): PhotoLook {
  return async ({ modelRef, asked, sheet }) => {
    if (sheet.mimeType !== "image/jpeg") return null;
    const binding = await models.resolve(modelRef);
    if (!binding.model.input.includes("image")) return null;
    const { text } = await new PiPictureGlance({
      ...reported,
      ...(onResponse ? { onResponse: (response) => onResponse({ ...response, modelRef }) } : {}),
      model: boundPictureModel(binding),
      prompt: PHOTOS_LOOK.text,
      maxOutputTokens: PHOTO_LOOK_OUTPUT_TOKENS,
      timeoutMs: PHOTO_LOOK_TIMEOUT_MS,
    }).look(
      {
        asked,
        before: [],
        known: [],
        pictures: [{ mimeType: "image/jpeg", bytes: Buffer.from(sheet.data, "base64") }],
      },
      AbortSignal.timeout(PHOTO_LOOK_TIMEOUT_MS),
    );
    return text;
  };
}
