import { randomUUID } from "node:crypto";
import type {
  ChatAppStorePort,
  PayloadProtectorPort,
  PayloadRecord,
  PayloadStorePort,
} from "@himawari-agent/application";
import { storedClassification } from "@himawari-agent/application/runtime-port";
import { CHAT_ATTACHMENTS_PER_MESSAGE } from "@himawari-agent/gateway-contracts";
import {
  CHAT_APP_MESSAGE_PREFIX,
  chatAppFileKey,
  chatAppFileSource,
} from "./production-chat-app-messages.js";
import type { ProductionChatFiles } from "./production-chat-files.js";
import { uploadedFiles } from "./production-uploaded-files.js";

export const WITHDRAWN_TEXT = "[这条消息已经撤回]";

export type ChatAppWithdraw = (input: {
  readonly app: string;
  readonly messageId: string;
}) => Promise<void>;

type Scope = Pick<Parameters<PayloadProtectorPort["protect"]>[0], "ownerId" | "agentId">;

export interface ChatAppWithdrawalOptions extends Scope {
  readonly store: Pick<ChatAppStorePort, "copiesOfMessage" | "replaceCopies">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly files: Pick<ProductionChatFiles, "discard">;
  readonly changed: () => void;
  readonly now: () => string;
}

const IMAGE_NUMBER = /<image name="[^"<>\n]*" index="(\d+)"\/>/gu;

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function messageBlock(messageId: string): RegExp {
  return new RegExp(
    `(<owner-message id="${escaped(messageId)}"[^>\\n]*>\\n)([\\s\\S]*?)(\\n</owner-message>)`,
    "gu",
  );
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function withoutWithdrawnText(text: string, messageId: string): string {
  return text.replace(messageBlock(messageId), `$1${WITHDRAWN_TEXT}$3`);
}

export function withoutWithdrawnMessage(message: unknown, messageId: string): unknown {
  if (!record(message) || message["role"] !== "user") return message;
  const content = message["content"];
  if (typeof content === "string") {
    const kept = withoutWithdrawnText(content, messageId);
    return kept === content ? message : { ...message, content: kept };
  }
  if (!Array.isArray(content)) return message;
  const images = new Set<number>();
  let changed = false;
  const texts = content.map((part: unknown) => {
    if (!record(part) || typeof part["text"] !== "string") return part;
    for (const block of part["text"].matchAll(messageBlock(messageId)))
      for (const image of (block[2] ?? "").matchAll(IMAGE_NUMBER)) images.add(Number(image[1]));
    const kept = withoutWithdrawnText(part["text"], messageId);
    if (kept === part["text"]) return part;
    changed = true;
    return { ...part, text: kept };
  });
  if (!changed) return message;
  let index = 0;
  return {
    ...message,
    content: texts.map((part) => {
      if (!record(part) || part["type"] !== "image") return part;
      index += 1;
      return images.has(index) ? { type: "text", text: WITHDRAWN_TEXT } : part;
    }),
  };
}

export function chatAppWithdraw(options: ChatAppWithdrawalOptions): ChatAppWithdraw {
  const { ownerId, agentId, store, payloads, protector } = options;
  const scope = { ownerId, agentId };
  const read = async (payload: PayloadRecord) =>
    new TextDecoder("utf-8", { fatal: true }).decode(
      await protector.unprotect({ ...scope, payload }),
    );
  const write = async (ref: string, like: PayloadRecord, text: string) => {
    const payload = await protector.protect({
      ...scope,
      ref,
      dataClassification: storedClassification(like.dataClassification),
      contentType: like.contentType,
      plaintext: new TextEncoder().encode(text),
      createdAt: options.now(),
    });
    await payloads.put(payload);
    return payload;
  };
  return async ({ app, messageId }) => {
    const copies = await store.copiesOfMessage({ ...scope, messageId });
    if (!copies) return;
    const replacements: { from: string; to: string; contentDigest: string }[] = [];
    const replace = async (from: string, like: PayloadRecord, text: string) => {
      const payload = await write(`payload:withdrawn:${randomUUID()}`, like, text);
      replacements.push({ from, to: payload.ref, contentDigest: payload.contentDigest });
    };
    const original = await payloads.get(copies.contentRef);
    const said = original ? await read(original) : WITHDRAWN_TEXT;
    if (original && said !== WITHDRAWN_TEXT)
      await replace(copies.contentRef, original, WITHDRAWN_TEXT);
    for (const ref of copies.historyRefs) {
      const payload = await payloads.get(ref);
      if (!payload) continue;
      const text = await read(payload);
      if (!text.includes(messageId)) continue;
      const kept = JSON.stringify(withoutWithdrawnMessage(JSON.parse(text), messageId));
      if (kept !== text) await replace(ref, payload, kept);
    }
    const attached = uploadedFiles(said);
    await store.replaceCopies({
      ...scope,
      messageId,
      replacements,
      uploadRefs: attached.map(({ ref }) => ref),
    });
    for (const ref of copies.promptRefs) {
      const payload = await payloads.get(ref);
      if (!payload) continue;
      const text = await read(payload);
      const kept = withoutWithdrawnText(text, messageId);
      if (kept === text) continue;
      await payloads.delete(ref);
      await write(ref, payload, kept);
    }
    const unused = new Set([
      ...replacements.map(({ from }) => from),
      ...attached.flatMap(({ ref, original: source }) => (source ? [ref, source] : [ref])),
    ]);
    if (attached.length > 0 && messageId.startsWith(CHAT_APP_MESSAGE_PREFIX)) {
      const key = messageId.slice(CHAT_APP_MESSAGE_PREFIX.length);
      for (let position = 1; position <= CHAT_ATTACHMENTS_PER_MESSAGE; position += 1)
        for (const ref of await options.files.discard({
          ownerId,
          source: chatAppFileSource(app),
          key: chatAppFileKey(key, position),
        }))
          unused.add(ref);
    }
    for (const ref of unused) await payloads.delete(ref);
    if (replacements.length > 0) options.changed();
  };
}
