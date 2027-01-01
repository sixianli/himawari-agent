import { createHash } from "node:crypto";
import {
  type DeviceConfiguration,
  PERCEPTION_UTTERANCE_ID_PATTERN,
} from "@himawari-agent/application";
import {
  CHAT_ATTACHMENTS_PER_MESSAGE,
  CHAT_IMAGE_DATA_URL_CHARACTERS,
} from "@himawari-agent/gateway-contracts";
import type { FastifyReply } from "fastify";
import { PLAIN_TEXT_MAXIMUM_CHARACTERS } from "../text-admission.js";
import type { DeviceChatAttachments } from "./ports.js";

export const CHAT_FILE_CHUNK_ENVELOPE_BYTES = 512;

export const BASE64_GROUP_BYTES = 3;

export const BASE64_GROUP_CHARACTERS = 4;

export const SEQUENCE_SEGMENT = "[1-9][0-9]{0,14}";

export const MESSAGE_TEXT_MAXIMUM = PLAIN_TEXT_MAXIMUM_CHARACTERS;

export const ATTACHMENT_ENVELOPE_BYTES = 1024;

export const JPEG_START = Buffer.from([0xff, 0xd8, 0xff]);

export const JPEG_END = Buffer.from([0xff, 0xd9]);

export function chatFileChunkBytes(configuration: DeviceConfiguration): number {
  const room = Math.max(
    0,
    configuration.limits["device.request.body_bytes"] - CHAT_FILE_CHUNK_ENVELOPE_BYTES,
  );
  return Math.floor(room / BASE64_GROUP_CHARACTERS) * BASE64_GROUP_BYTES;
}

export const ISO_MILLISECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

export const DEVICE_UPLOAD_GRANT_HEADER = "himawari-upload-grant" as const;

export const MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/u;

export const UTTERANCE_ID_PATTERN = PERCEPTION_UTTERANCE_ID_PATTERN;

export const ATTACHMENT_REQUEST_ID = /^[A-Za-z0-9_-]{16,96}$/u;

export const DEVICE_PROOF_PREFIX = "device:";

export const DEVICE_BROWSER_VALUE_CHARACTERS = 4096;

export function stableSuffix(deviceId: string, messageId: string): string {
  return createHash("sha256").update(`${deviceId}\n${messageId}`).digest("hex").slice(0, 40);
}

export function isWholeJpeg(bytes: Buffer): boolean {
  return bytes.subarray(0, 3).equals(JPEG_START) && bytes.subarray(-2).equals(JPEG_END);
}

export function presentDeviceAttachments(
  configuration: DeviceConfiguration,
  chat: DeviceChatAttachments,
  files = false,
) {
  const room = Math.max(
    0,
    configuration.limits["device.request.body_bytes"] - ATTACHMENT_ENVELOPE_BYTES,
  );
  return {
    imageCharacters: chat.images ? Math.min(CHAT_IMAGE_DATA_URL_CHARACTERS, room) : 0,
    perMessage: CHAT_ATTACHMENTS_PER_MESSAGE,
    messageCharacters: MESSAGE_TEXT_MAXIMUM,
    ...(files
      ? {
          fileBytes: configuration.limits["device.upload.file_bytes"],
          chunkBytes: chatFileChunkBytes(configuration),
        }
      : {}),
  };
}

export function whenGone(reply: FastifyReply): AbortSignal {
  const gone = new AbortController();
  reply.raw.once("close", () => gone.abort());
  return gone.signal;
}
