import { createHash } from "node:crypto";
import type {
  ChatAppAccount,
  ChatAppAdapter,
  ChatAppAttachment,
  PayloadProtectorPort,
  PayloadStorePort,
} from "@himawari-agent/application";
import { IMAGE_CONTENT_TYPE } from "@himawari-agent/application";
import {
  CHAT_ATTACHMENTS_PER_MESSAGE,
  CHAT_IMAGE_DATA_URL_CHARACTERS,
} from "@himawari-agent/gateway-contracts";
import type { DeviceChatFile } from "@himawari-agent/platform-node";
import { shrinkChatImage } from "@himawari-agent/runtime-pi";
import { putPayloadOnce } from "./payload-once.js";
import type { ProductionChatFiles } from "./production-chat-files.js";

const DATA_URL_PREFIX_ROOM = 64;
const DEFAULT_NAMES: Readonly<Record<ChatAppAttachment["kind"], string>> = {
  image: "照片",
  voice: "语音",
  video: "视频",
  file: "文件",
};
const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "audio/x-m4a": "m4a",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "video/mp4": "mp4",
};
const BANNED_IN_NAME = /["<>\r\n]/gu;

export const CHAT_APP_MESSAGE_PREFIX = "message:chat-app:";

export function chatAppFileSource(app: string): string {
  return `chat-app:${app}`;
}

export function chatAppFileKey(messageKey: string, position: number): string {
  return `${messageKey}:${position}`;
}

export class ChatAppAttachmentNotReadyError extends Error {
  constructor() {
    super("CHAT_APP_ATTACHMENT_NOT_READY");
    this.name = "ChatAppAttachmentNotReadyError";
  }
}

export interface ChatAppMessageContent {
  readonly text: string;
  readonly attachments: readonly ChatAppAttachment[];
  readonly replyHandle: string | null;
}

export interface ProductionChatAppMessagesOptions {
  readonly ownerId: Parameters<PayloadProtectorPort["protect"]>[0]["ownerId"];
  readonly agentId: Parameters<PayloadProtectorPort["protect"]>[0]["agentId"];
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly files: Pick<ProductionChatFiles, "keep">;
  readonly fileBytes: () => number;
  readonly transcribe: (input: {
    readonly bytes: Uint8Array;
    readonly signal: AbortSignal;
  }) => Promise<string | null>;
  readonly transcribeFailed: (error: unknown) => void;
  readonly now: () => string;
}

function attachmentName(
  attachment: ChatAppAttachment,
  mediaType: string,
  position: number,
  total: number,
): string {
  const given = attachment.name?.replace(BANNED_IN_NAME, "").trim();
  if (given) return given;
  const base = `${DEFAULT_NAMES[attachment.kind]}${total > 1 ? ` ${position}` : ""}`;
  const extension = EXTENSIONS[mediaType];
  return extension ? `${base}.${extension}` : base;
}

function fileTag(file: DeviceChatFile): string {
  return `<file name="${file.name.replace(BANNED_IN_NAME, "")}" ref="${file.ref}" bytes="${file.bytes}" kind="${file.kind}" original="${file.original ?? ""}"/>`;
}

function described(attachment: ChatAppAttachment): string {
  const seconds = attachment.seconds === null ? "" : ` ${attachment.seconds} 秒`;
  return `${DEFAULT_NAMES[attachment.kind]}${attachment.name ? ` ${attachment.name}` : ""}${seconds}`;
}

export class ProductionChatAppMessages {
  readonly #options: ProductionChatAppMessagesOptions;

  constructor(options: ProductionChatAppMessagesOptions) {
    this.#options = options;
  }

  async compose(input: {
    readonly adapter: ChatAppAdapter;
    readonly account: ChatAppAccount;
    readonly key: string;
    readonly threadId: string;
    readonly content: ChatAppMessageContent;
    readonly lastTry: boolean;
    readonly signal: AbortSignal;
  }): Promise<string> {
    const { content } = input;
    const parts = content.text.trim().length > 0 ? [content.text.trim()] : [];
    const taken = content.attachments.slice(0, CHAT_ATTACHMENTS_PER_MESSAGE);
    for (const [index, attachment] of taken.entries())
      parts.push(await this.#attachment(input, attachment, index + 1, taken.length));
    if (content.attachments.length > taken.length)
      parts.push(`[还有 ${content.attachments.length - taken.length} 个附件没收下来]`);
    return parts.length > 0 ? parts.join("\n\n") : "[空消息]";
  }

  async #attachment(
    input: Parameters<ProductionChatAppMessages["compose"]>[0],
    attachment: ChatAppAttachment,
    position: number,
    total: number,
  ): Promise<string> {
    const limit = this.#options.fileBytes();
    const file = await input.adapter
      .download({
        account: input.account,
        attachment,
        maximumBytes: limit,
        signal: input.signal,
      })
      .catch((error: unknown) => {
        if (input.lastTry && !input.signal.aborted) return "gone" as const;
        throw error;
      });
    if (file === "not_ready" && !input.lastTry) throw new ChatAppAttachmentNotReadyError();
    if (file === "too_large")
      return `[${described(attachment)}没收下来：超过 ${Math.floor(limit / 1024 / 1024)} MB]`;
    if (typeof file === "string") return `[${described(attachment)}没收下来]`;
    const name = attachmentName(attachment, file.mediaType, position, total);
    const key = chatAppFileKey(input.key, position);
    if (attachment.kind === "voice") {
      const said = await this.#options
        .transcribe({ bytes: file.bytes, signal: input.signal })
        .catch((error: unknown) => {
          this.#options.transcribeFailed(error);
          return null;
        });
      if (said?.trim()) return `[语音] ${said.trim()}`;
    }
    if (attachment.kind === "image") {
      const tag = await this.#image(key, name, file);
      if (tag) return tag;
    }
    const kept = await this.#options.files.keep({
      ownerId: this.#options.ownerId,
      source: chatAppFileSource(input.adapter.name),
      key,
      threadId: input.threadId,
      name,
      bytes: file.bytes,
    });
    return attachment.kind === "voice"
      ? `[${described(attachment)}，没能转成文字]\n${fileTag(kept)}`
      : fileTag(kept);
  }

  async #image(
    key: string,
    name: string,
    file: { readonly bytes: Uint8Array; readonly mediaType: string },
  ): Promise<string | null> {
    const image = await shrinkChatImage(
      file.bytes,
      file.mediaType,
      CHAT_IMAGE_DATA_URL_CHARACTERS - DATA_URL_PREFIX_ROOM,
    );
    if (!image) return null;
    const { ownerId, agentId, payloads, protector, now } = this.#options;
    const ref = `payload:chat-app-image:${createHash("sha256").update(key).digest("hex")}`;
    await putPayloadOnce(payloads, ref, () =>
      protector.protect({
        ownerId,
        agentId,
        ref,
        dataClassification: "private",
        contentType: IMAGE_CONTENT_TYPE,
        plaintext: new TextEncoder().encode(`data:${image.mediaType};base64,${image.base64}`),
        createdAt: now(),
      }),
    );
    const bytes = Buffer.byteLength(image.base64, "base64");
    return `<file name="${name}" ref="${ref}" bytes="${bytes}" kind="image"/>`;
  }
}
