import { createReadStream } from "node:fs";
import { DEVICE_ACTION_ID_PATTERN } from "@himawari-agent/application";
import type { ThreadGatewayRequestResult } from "@himawari-agent/gateway-contracts";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { DeviceSignedRequest } from "../device-request-signature.js";
import {
  type AuthenticatedDeviceRequest,
  PAIRED_DEVICE_ERROR_CODES,
  PairedDeviceError,
} from "../paired-device-service.js";
import type { DeviceRoutes } from "./context.js";
import { registerPhoneErrandRoutes } from "./phone-errands.js";
import {
  DEVICE_ACTION_FILE_PARTS,
  type DeviceActionFilePart,
  type DeviceActionFiles,
  type DeviceChatFiles,
  MACHINE_STRING,
  rawQuery,
} from "./ports.js";
import { registerShareRoute } from "./shares.js";
import {
  ATTACHMENT_REQUEST_ID,
  BASE64_GROUP_BYTES,
  BASE64_GROUP_CHARACTERS,
  chatFileChunkBytes,
  presentDeviceAttachments,
} from "./support.js";

const CHAT_IMAGE_PREFIX_CHARACTERS = "data:image/jpeg;base64,".length;

export const BASE64_BODY = /^[A-Za-z0-9+/]+={0,2}$/u;

export const SHARE_CONFLICT_ATTEMPTS = 5;

const CHAT_FILE_UPLOAD_ID = /^[a-f0-9]{40}$/u;

const CHAT_FILE_SHA256 = /^[a-f0-9]{64}$/u;

const CHAT_FILE_NAME_BYTES = 255;

export function chatImageCharacters(bytes: number): number {
  return (
    CHAT_IMAGE_PREFIX_CHARACTERS + Math.ceil(bytes / BASE64_GROUP_BYTES) * BASE64_GROUP_CHARACTERS
  );
}

export interface SharesAndFilesRoutesNeeds {
  readonly signed: (request: FastifyRequest) => DeviceSignedRequest & { readonly body: Uint8Array };
  readonly submitOwnerMessage: (input: {
    readonly authenticated: AuthenticatedDeviceRequest;
    readonly messageId: string;
    readonly threadId: string;
    readonly expectedRevision: number;
    readonly text: string;
    readonly proofPrefix: string;
  }) => Promise<ThreadGatewayRequestResult>;
}

export function registerSharesAndFilesRoutes(
  api: DeviceRoutes,
  { signed, submitOwnerMessage }: SharesAndFilesRoutesNeeds,
) {
  const { options, device, scope, authenticate, json, only } = api;
  const chatFiles = (): DeviceChatFiles => options.chatFiles ?? options.rejectNotAllowed();
  registerShareRoute(api, { chatFiles, signed, submitOwnerMessage });

  const actionFiles = (): DeviceActionFiles => options.actionFiles ?? options.rejectNotAllowed();
  const fileFacts = (input: Readonly<Record<string, unknown>>) => {
    const { name, bytes, sha256 } = input;
    if (
      typeof name !== "string" ||
      name.trim().length === 0 ||
      Buffer.byteLength(name) > CHAT_FILE_NAME_BYTES ||
      !Number.isSafeInteger(bytes) ||
      (bytes as number) < 0 ||
      typeof sha256 !== "string" ||
      !CHAT_FILE_SHA256.test(sha256)
    )
      return undefined;
    return { name, bytes: bytes as number, sha256 };
  };
  const refuseTooLarge = (bytes: number) => {
    const limit = options.configuration().limits["device.upload.file_bytes"];
    if (bytes > limit)
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_TOO_LARGE, 413, {
        limit,
        key: "device.upload.file_bytes",
      });
  };

  device.post("/actions/files/begin", async (request, reply) => {
    const files = actionFiles();
    const { device: paired, authentication } = await authenticate(request);
    const body = json(request);
    only(body, ["actionId", "part", "name", "bytes", "sha256"]);
    const { actionId, part } = body;
    const facts = fileFacts(body);
    if (
      !facts ||
      typeof actionId !== "string" ||
      !DEVICE_ACTION_ID_PATTERN.test(actionId) ||
      !(DEVICE_ACTION_FILE_PARTS as readonly unknown[]).includes(part)
    )
      return options.rejectBody(400);
    refuseTooLarge(facts.bytes);
    const begun = await files.begin({
      scope: scope(authentication),
      deviceId: paired.id,
      actionId,
      part: part as DeviceActionFilePart,
      ...facts,
    });
    return options.sendJson(reply, 201, {
      ...begun,
      chunkBytes: chatFileChunkBytes(options.configuration()),
    });
  });

  device.get("/actions/files/content/:actionId", async (request, reply) => {
    const files = actionFiles();
    const { device: paired } = await authenticate(request);
    if (rawQuery(request) !== "") return options.rejectBody(400);
    const { actionId } = request.params as { readonly actionId: string };
    const file = DEVICE_ACTION_ID_PATTERN.test(actionId)
      ? await files.handedOver({ deviceId: paired.id, actionId })
      : undefined;
    if (!file) throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.FILE_UPLOAD_UNKNOWN, 404);
    return reply
      .code(200)
      .header("cache-control", "no-store")
      .header("x-content-type-options", "nosniff")
      .header("content-length", String(file.bytes))
      .type("application/octet-stream")
      .send(createReadStream(file.filePath));
  });

  device.post("/files/begin", async (request, reply) => {
    const files = chatFiles();
    const { device: paired, authentication } = await authenticate(request);
    const body = json(request);
    only(body, ["requestId", "threadId", "name", "bytes", "sha256", "as"]);
    const { requestId, threadId } = body;
    const facts = fileFacts(body);
    const image = body["as"] === "image";
    if (
      !facts ||
      typeof requestId !== "string" ||
      !ATTACHMENT_REQUEST_ID.test(requestId) ||
      typeof threadId !== "string" ||
      !MACHINE_STRING.test(threadId) ||
      (body["as"] !== undefined && !image)
    )
      return options.rejectBody(400);
    const chat = options.chatAttachments?.();
    if (image && !chat?.images) return options.rejectBody(415);
    if (image && chat) {
      const { imageCharacters } = presentDeviceAttachments(options.configuration(), chat);
      if (chatImageCharacters(facts.bytes) > imageCharacters) return options.rejectBody(413);
    }
    refuseTooLarge(facts.bytes);
    const begun = await files.begin({
      scope: scope(authentication),
      deviceId: paired.id,
      requestId,
      threadId,
      ...facts,
      image,
    });
    return options.sendJson(reply, 201, {
      ...begun,
      chunkBytes: chatFileChunkBytes(options.configuration()),
    });
  });

  const chunkFile =
    (shelf: () => Pick<DeviceChatFiles, "chunk" | "complete">) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      const files = shelf();
      const { device: paired, authentication } = await authenticate(request);
      const body = json(request);
      only(body, ["uploadId", "offset", "data"]);
      const { uploadId, offset, data } = body;
      if (
        typeof uploadId !== "string" ||
        !CHAT_FILE_UPLOAD_ID.test(uploadId) ||
        !Number.isSafeInteger(offset) ||
        (offset as number) < 0 ||
        typeof data !== "string" ||
        data.length === 0 ||
        !BASE64_BODY.test(data)
      )
        return options.rejectBody(400);
      const chunk = Buffer.from(data, "base64");
      if (chunk.length > chatFileChunkBytes(options.configuration()))
        return options.rejectBody(413);
      return options.sendJson(
        reply,
        200,
        await files.chunk({
          scope: scope(authentication),
          deviceId: paired.id,
          uploadId,
          offset: offset as number,
          data: chunk,
        }),
      );
    };
  device.post("/files/chunk", chunkFile(chatFiles));
  device.post("/actions/files/chunk", chunkFile(actionFiles));

  registerPhoneErrandRoutes(api);

  const completeFile =
    (shelf: () => Pick<DeviceChatFiles, "chunk" | "complete">) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      const files = shelf();
      const { device: paired, authentication } = await authenticate(request);
      const body = json(request);
      only(body, ["uploadId"]);
      const { uploadId } = body;
      if (typeof uploadId !== "string" || !CHAT_FILE_UPLOAD_ID.test(uploadId))
        return options.rejectBody(400);
      return options.sendJson(
        reply,
        201,
        await files.complete({
          scope: scope(authentication),
          deviceId: paired.id,
          authentication,
          uploadId,
        }),
      );
    };
  device.post("/files/complete", completeFile(chatFiles));
  device.post("/actions/files/complete", completeFile(actionFiles));
}
