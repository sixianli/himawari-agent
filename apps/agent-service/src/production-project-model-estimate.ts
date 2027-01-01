import { createHash } from "node:crypto";
import type { ProjectModelUsage } from "./production-project-model-relay.js";

const SENT_BYTES_PER_TOKEN = 3;
const STREAMED_BYTES_PER_TOKEN = 40;

export interface ProjectModelRequestSize {
  readonly messages: readonly unknown[];
  readonly sentBytes: number;
}

interface LineSoFar {
  readonly messageCount: number;
  readonly messagesDigest: string;
  readonly sentBytes: number;
  readonly promptTokens: number;
  readonly caches: boolean;
  readonly answerBytes: number;
  readonly answerTokens: number;
}

const digest = (messages: readonly unknown[]) =>
  createHash("sha256")
    .update(
      JSON.stringify(messages, (key, value: unknown) =>
        key === "cache_control" ? undefined : value,
      ),
    )
    .digest("hex");

const ratio = (bytes: number, tokens: number, otherwise: number) =>
  bytes > 0 && tokens > 0 ? bytes / tokens : otherwise;

export class ProjectModelEstimates {
  readonly #lines = new Map<string, LineSoFar>();

  learn(
    line: string,
    { messages, sentBytes }: ProjectModelRequestSize,
    usage: ProjectModelUsage,
    answerBytes: number,
  ): void {
    const before = this.#lines.get(line);
    this.#lines.set(line, {
      messageCount: messages.length,
      messagesDigest: digest(messages),
      sentBytes,
      promptTokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
      caches: before?.caches === true || usage.cacheReadTokens > 0 || usage.cacheWriteTokens > 0,
      answerBytes: (before?.answerBytes ?? 0) + answerBytes,
      answerTokens: (before?.answerTokens ?? 0) + usage.outputTokens,
    });
  }

  outputTokens(line: string, answerBytes: number): number {
    const before = this.#lines.get(line);
    return Math.ceil(
      answerBytes /
        ratio(before?.answerBytes ?? 0, before?.answerTokens ?? 0, STREAMED_BYTES_PER_TOKEN),
    );
  }

  usage(
    line: string,
    { messages, sentBytes }: ProjectModelRequestSize,
    answerBytes: number,
  ): ProjectModelUsage {
    const before = this.#lines.get(line);
    const bytesPerToken = ratio(
      before?.sentBytes ?? 0,
      before?.promptTokens ?? 0,
      SENT_BYTES_PER_TOKEN,
    );
    const goesOn =
      before?.caches === true &&
      before.messageCount > 0 &&
      before.sentBytes <= sentBytes &&
      digest(messages.slice(0, before.messageCount)) === before.messagesDigest;
    return {
      inputTokens: Math.ceil((sentBytes - (goesOn ? before.sentBytes : 0)) / bytesPerToken),
      outputTokens: this.outputTokens(line, answerBytes),
      cacheReadTokens: goesOn ? before.promptTokens : 0,
      cacheWriteTokens: 0,
    };
  }
}
