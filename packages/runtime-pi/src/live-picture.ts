import type {
  RuntimeProjection,
  RuntimeProjectionImage,
} from "@himawari-agent/application/runtime-port";
import {
  CHAT_LIVE_PICTURE,
  CHAT_PICTURE_WORDS,
  CHAT_SCREEN_PICTURE,
  TOOL_RESULT_VIEW_SHOWN,
} from "@himawari-agent/prompt-catalog";

type Prompt = RuntimeProjection["prompt"];

const SAID_WITH_THE_PICTURE = [CHAT_LIVE_PICTURE.text, TOOL_RESULT_VIEW_SHOWN.text];

export function imageBlock({ mimeType, data }: RuntimeProjectionImage) {
  return { type: "image" as const, mimeType, data };
}

const WORDS_START = `\n\n${CHAT_PICTURE_WORDS.text}\n`;
const WORDS_END = "</picture-words>";
const SCREEN_NOTE = `\n\n${CHAT_SCREEN_PICTURE.text}`;

export function withPictureNotes(
  text: string,
  pictures: readonly (RuntimeProjectionImage | undefined)[],
): string {
  const words = pictures.flatMap((picture) => picture?.words ?? []);
  const noted = pictures.some((picture) => picture?.ofPhoneScreen) ? `${text}${SCREEN_NOTE}` : text;
  return words.length === 0
    ? noted
    : `${noted}${WORDS_START}${words.join("\n").replaceAll(WORDS_END, "‹/picture-words›")}\n${WORDS_END}`;
}

function withoutPictureNotes(text: string): string {
  const said = SAID_WITH_THE_PICTURE.map((line) => text.indexOf(line)).filter((at) => at >= 0);
  if (said.length === 0) return text;
  const notes = [SCREEN_NOTE, WORDS_START]
    .map((start) => text.indexOf(start, Math.min(...said)))
    .filter((at) => at >= 0);
  return notes.length === 0 ? text : text.slice(0, Math.min(...notes));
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
  if (!passing) return message;
  return {
    ...message,
    content: content
      .toSpliced(last, 1)
      .map((block) =>
        isBlock(block) && typeof block.text === "string"
          ? { ...block, text: withoutPictureNotes(block.text) }
          : block,
      ),
  };
}

export function withoutPassingPictures<M extends object>(messages: readonly M[]): M[] {
  return messages.map(withoutPassingPicture);
}
