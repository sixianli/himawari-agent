import { deflateSync } from "node:zlib";
import type { AssistantMessage, AssistantMessageEvent } from "@earendil-works/pi-ai";

export const FIRST_LOOK = 3_600;
export const SECOND_LOOK = 12_000;
const LOOKED_AT_EVERY = 400;
const SHRINKS_BY = 16;

function numbersAlike(text: string): string {
  let fenced = false;
  return text
    .split("\n")
    .map((line) => {
      if (line.trimStart().startsWith("```")) fenced = !fenced;
      return fenced || line.trimStart().startsWith("|") ? line : line.replace(/\d+/gu, "0");
    })
    .join("\n");
}

function shrinksBy(text: string): number {
  const bytes = Buffer.from(text);
  return bytes.length / deflateSync(bytes).length;
}

export function goesRoundInCircles(text: string, watched: number = FIRST_LOOK): boolean {
  return text.length >= watched && shrinksBy(numbersAlike(text.slice(-watched))) >= SHRINKS_BY;
}

function written(message: AssistantMessage, event: AssistantMessageEvent): string | undefined {
  if (event.type !== "text_delta" && event.type !== "thinking_delta") return undefined;
  const part = message.content[event.contentIndex];
  if (part?.type === "text") return part.text;
  return part?.type === "thinking" ? part.thinking : undefined;
}

export class RepeatingOutput {
  #message: unknown;
  #part = -1;
  #lookedAt = 0;

  heard(message: AssistantMessage, event: AssistantMessageEvent, watched: number): boolean {
    const text = written(message, event);
    if (text === undefined || !("contentIndex" in event)) return false;
    if (this.#message !== message.timestamp || this.#part !== event.contentIndex) {
      this.#message = message.timestamp;
      this.#part = event.contentIndex;
      this.#lookedAt = 0;
    }
    if (text.length - this.#lookedAt < LOOKED_AT_EVERY) return false;
    this.#lookedAt = text.length;
    return goesRoundInCircles(text, watched);
  }
}
