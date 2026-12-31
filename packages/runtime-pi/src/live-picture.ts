import type {
  RuntimeProjection,
  RuntimeProjectionImage,
} from "@himawari-agent/application/runtime-port";
import { CHAT_LIVE_PICTURE, TOOL_RESULT_VIEW_SHOWN } from "@himawari-agent/prompt-catalog";

type Prompt = RuntimeProjection["prompt"];

const SAID_WITH_THE_PICTURE = [CHAT_LIVE_PICTURE.text, TOOL_RESULT_VIEW_SHOWN.text];

export function imageBlock({ mimeType, data }: RuntimeProjectionImage) {
  return { type: "image" as const, mimeType, data };
}

export function withoutLivePicture<P extends { readonly prompt: Prompt }>(projection: P): P {
  const { livePicture: _livePicture, ...prompt } = projection.prompt;
  return { ...projection, prompt };
}

export function picturesSeenBy(
  model: { readonly input: readonly string[] },
  projection: RuntimeProjection,
): RuntimeProjection {
  return projection.prompt.livePicture && !model.input.includes("image")
    ? withoutLivePicture(projection)
    : projection;
}

function isBlock(value: unknown): value is { readonly type?: unknown; readonly text?: unknown } {
  return value !== null && typeof value === "object";
}

export function withoutPassingPicture<M extends object>(message: M): M {
  const content = "content" in message ? message.content : undefined;
  if (!Array.isArray(content)) return message;
  const last = content.findLastIndex((block) => isBlock(block) && block.type === "image");
  if (last < 0) return message;
  const passing = content.some(
    (block) =>
      isBlock(block) &&
      typeof block.text === "string" &&
      SAID_WITH_THE_PICTURE.some((said) => String(block.text).includes(said)),
  );
  return passing ? { ...message, content: content.toSpliced(last, 1) } : message;
}

export function withoutPassingPictures<M extends object>(messages: readonly M[]): M[] {
  return messages.map(withoutPassingPicture);
}
