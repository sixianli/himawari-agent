import { createHash } from "node:crypto";
import type { GatewayAuthenticationContext, PairedDeviceScope } from "@himawari-agent/application";
import type { DeviceChatFile, DeviceChatFiles } from "./device-api-routes.js";

export const DEVICE_SHARE_PATH = "shares";
export const DEVICE_SHARE_CONTENT_TYPE = "application/octet-stream";
export const DEVICE_SHARE_SIGNATURE_AGE_SECONDS = 7 * 24 * 60 * 60;

const HEADER_LENGTH_BYTES = 4;
export const DEVICE_SHARE_HEADER_MAXIMUM_BYTES = 1024 * 1024;
const SHARE_ID = /^[A-Za-z0-9_-]{16,48}$/u;
const NAME_MAXIMUM_BYTES = 255;
const TAG_BANNED = /["<>]/gu;
const HEADER_KEYS = ["shareId", "text", "count", "index", "name", "fileName", "picture"];

export interface DeviceSharedItem {
  readonly index: number;
  readonly name: string;
  readonly fileName: string;
  readonly picture: Buffer | null;
  readonly file: Buffer;
}

export interface DeviceSharePart {
  readonly shareId: string;
  readonly text: string;
  readonly count: number;
  readonly item: DeviceSharedItem | null;
}

function isName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    Buffer.byteLength(value) <= NAME_MAXIMUM_BYTES
  );
}

function wholeNumber(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function parseHeader(bytes: Buffer): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(bytes.toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const header = parsed as Record<string, unknown>;
    return Object.keys(header).every((key) => HEADER_KEYS.includes(key)) ? header : null;
  } catch {
    return null;
  }
}

export function parseDeviceSharePart(body: Buffer): DeviceSharePart | null {
  if (body.length < HEADER_LENGTH_BYTES) return null;
  const length = body.readUInt32BE(0);
  const start = HEADER_LENGTH_BYTES + length;
  if (length > DEVICE_SHARE_HEADER_MAXIMUM_BYTES || start > body.length) return null;
  const header = parseHeader(body.subarray(HEADER_LENGTH_BYTES, start));
  if (!header) return null;
  const { shareId, text, count, index, name, fileName, picture } = header;
  if (typeof shareId !== "string" || !SHARE_ID.test(shareId)) return null;
  if (typeof text !== "string" || !wholeNumber(count)) return null;
  const bytes = body.subarray(start);
  if (count === 0) {
    const empty = bytes.length === 0 && text.trim().length > 0;
    const bare = [index, name, fileName, picture].every((value) => value === undefined);
    return empty && bare ? { shareId, text, count, item: null } : null;
  }
  if (!wholeNumber(index) || index >= count || !isName(name) || !isName(fileName)) return null;
  const seen = picture === undefined ? null : picture === "file" ? bytes : leading(bytes, picture);
  if (seen === undefined) return null;
  const file = seen === null || picture === "file" ? bytes : bytes.subarray(seen.length);
  if (file.length === 0) return null;
  return { shareId, text, count, item: { index, name, fileName, picture: seen, file } };
}

function leading(bytes: Buffer, length: unknown): Buffer | undefined {
  return wholeNumber(length) && length > 0 && length < bytes.length
    ? bytes.subarray(0, length)
    : undefined;
}

export function deviceShareMessageId(shareId: string): string {
  return `${shareId}-message`;
}

function fileRequestId(shareId: string, index: number): string {
  return `${shareId}-attachment-${index}`;
}

function pictureRequestId(shareId: string, index: number): string {
  return `${shareId}-picture-${index}`;
}

function tagName(name: string): string {
  return name.replace(TAG_BANNED, "").replace(/\s+/gu, " ").trim() || "file";
}

function fileTag(file: DeviceChatFile, picture: DeviceChatFile | null): string {
  const shown = picture ?? file;
  return `<file name="${tagName(shown.name)}" ref="${shown.ref}" bytes="${file.bytes}" kind="${shown.kind}" original="${file.original ?? ""}"/>`;
}

export interface DeviceShareSender {
  readonly scope: PairedDeviceScope;
  readonly deviceId: string;
  readonly authentication: GatewayAuthenticationContext;
  readonly threadId: string;
}

async function keepWhole(
  files: DeviceChatFiles,
  sender: DeviceShareSender,
  input: {
    readonly requestId: string;
    readonly name: string;
    readonly bytes: Buffer;
    readonly image: boolean;
  },
): Promise<void> {
  const { scope, deviceId, authentication, threadId } = sender;
  const { uploadId, received } = await files.begin({
    scope,
    deviceId,
    threadId,
    requestId: input.requestId,
    name: input.name,
    bytes: input.bytes.length,
    sha256: createHash("sha256").update(input.bytes).digest("hex"),
    image: input.image,
  });
  if (received < input.bytes.length)
    await files.chunk({
      scope,
      deviceId,
      uploadId,
      offset: received,
      data: input.bytes.subarray(received),
    });
  await files.complete({ scope, deviceId, authentication, uploadId });
}

export async function keepDeviceSharePart(
  files: DeviceChatFiles,
  sender: DeviceShareSender,
  part: DeviceSharePart,
): Promise<string | null> {
  const { shareId, item } = part;
  if (item) {
    if (item.picture)
      await keepWhole(files, sender, {
        requestId: pictureRequestId(shareId, item.index),
        name: item.name,
        bytes: item.picture,
        image: true,
      });
    await keepWhole(files, sender, {
      requestId: fileRequestId(shareId, item.index),
      name: item.fileName,
      bytes: item.file,
      image: false,
    });
  }
  const tags: string[] = [];
  for (let index = 0; index < part.count; index += 1) {
    const kept = (requestId: string) =>
      files.kept({ scope: sender.scope, deviceId: sender.deviceId, requestId });
    const file = await kept(fileRequestId(shareId, index));
    if (!file) return null;
    tags.push(fileTag(file, await kept(pictureRequestId(shareId, index))));
  }
  return [...(part.text.length > 0 ? [part.text] : []), ...tags].join("\n\n");
}
