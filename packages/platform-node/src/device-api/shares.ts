import { randomBytes } from "node:crypto";
import {
  ApplicationPortError,
  PORT_ERROR_CODES,
  type ThreadGatewayRequestMessage,
} from "@himawari-agent/application";
import {
  THREAD_GATEWAY_SCHEMA_VERSION,
  type ThreadGatewayRequestResult,
  threadGatewayMessageSchema,
} from "@himawari-agent/gateway-contracts";
import type { FastifyRequest } from "fastify";
import type { DeviceSignedRequest } from "../device-request-signature.js";
import {
  DEVICE_SHARE_CONTENT_TYPE,
  DEVICE_SHARE_PATH,
  DEVICE_SHARE_SIGNATURE_AGE_SECONDS,
  deviceShareMessageId,
  keepDeviceSharePart,
  parseDeviceSharePart,
} from "../device-shares.js";
import type { AuthenticatedDeviceRequest } from "../paired-device-service.js";
import type { DeviceRoutes } from "./context.js";
import { type DeviceChatFiles, header } from "./ports.js";
import { chatImageCharacters, SHARE_CONFLICT_ATTEMPTS } from "./shares-and-files.js";
import { DEVICE_PROOF_PREFIX, presentDeviceAttachments } from "./support.js";

export interface ShareRouteNeeds {
  readonly chatFiles: () => DeviceChatFiles;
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

export function registerShareRoute(
  api: DeviceRoutes,
  { chatFiles, signed, submitOwnerMessage }: ShareRouteNeeds,
) {
  const { options, device, scope } = api;
  const mainThread = async (authenticated: AuthenticatedDeviceRequest) => {
    const { authentication } = authenticated;
    const suffix = randomBytes(20).toString("hex");
    const snapshot = await options.threadGateway.request(
      authentication,
      threadGatewayMessageSchema.parse({
        schemaVersion: THREAD_GATEWAY_SCHEMA_VERSION,
        kind: "query",
        type: "thread.main",
        messageId: `query:${suffix}`,
        correlationId: `correlation:${suffix}`,
        causationId: null,
        scope: { ownerId: authentication.ownerId, agentId: options.authority.agentId },
        authority: {
          deploymentId: options.authority.deploymentId,
          authorityEpoch: options.authority.authorityEpoch,
          fencingToken: options.authority.fencingToken,
        },
        actor: { actorType: "owner", actorId: authentication.ownerId },
        payload: {},
      }) as ThreadGatewayRequestMessage,
    );
    if (snapshot.type !== "thread.main_snapshot")
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "THREAD_MAIN_UNAVAILABLE");
    return snapshot.payload.thread;
  };

  const shares = new Map<string, Promise<unknown>>();
  const oneAtATime = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const previous = shares.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    shares.set(key, next);
    try {
      return await next;
    } finally {
      if (shares.get(key) === next) shares.delete(key);
    }
  };

  device.post(`/${DEVICE_SHARE_PATH}`, async (request, reply) => {
    const files = chatFiles();
    const authenticated = await options.devices.authenticate({
      request: signed(request),
      expectedAuthority: options.publicOrigin.host,
      repeatable: { maximumAgeSeconds: DEVICE_SHARE_SIGNATURE_AGE_SECONDS },
    });
    const { device: paired, authentication } = authenticated;
    if (header(request, "content-type") !== DEVICE_SHARE_CONTENT_TYPE)
      return options.rejectBody(415);
    const part = parseDeviceSharePart(request.body as Buffer);
    if (!part) return options.rejectBody(400);
    const chat = options.chatAttachments?.();
    if (!chat) return options.rejectNotAllowed();
    const limits = presentDeviceAttachments(options.configuration(), chat, true);
    if (part.count > limits.perMessage || part.text.length > limits.messageCharacters)
      return options.rejectBody(413);
    if (part.item && part.item.file.length > (limits.fileBytes ?? 0))
      return options.rejectBody(413);
    const picture = part.item?.picture;
    if (picture && !chat.images) return options.rejectBody(415);
    if (picture && chatImageCharacters(picture.length) > limits.imageCharacters)
      return options.rejectBody(413);
    return oneAtATime(`${paired.id}\n${part.shareId}`, async () => {
      let { threadId, revision } = await mainThread(authenticated);
      const text = await keepDeviceSharePart(
        files,
        { scope: scope(authentication), deviceId: paired.id, authentication, threadId },
        part,
      );
      if (text === null) return options.sendJson(reply, 202, { state: "waiting" });
      if (text.length > limits.messageCharacters) return options.rejectBody(413);
      for (let attempt = 0; attempt < SHARE_CONFLICT_ATTEMPTS; attempt += 1) {
        const accepted = await submitOwnerMessage({
          authenticated,
          messageId: deviceShareMessageId(part.shareId),
          threadId,
          expectedRevision: revision,
          text,
          proofPrefix: DEVICE_PROOF_PREFIX,
        });
        if (accepted.type !== "thread.conflict")
          return options.sendJson(reply, 200, { state: "sent", threadId });
        ({ threadId, revision } = await mainThread(authenticated));
      }
      throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "SHARE_THREAD_BUSY");
    });
  });
}
