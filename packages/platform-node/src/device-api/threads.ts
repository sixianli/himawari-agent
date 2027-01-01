import {
  ApplicationPortError,
  type GatewayAuthenticationContext,
  type PairedDevice,
  PORT_ERROR_CODES,
  type ThreadGatewayRequestMessage,
} from "@himawari-agent/application";
import {
  THREAD_GATEWAY_SCHEMA_VERSION,
  threadGatewayMessageSchema,
} from "@himawari-agent/gateway-contracts";
import type { FastifyRequest } from "fastify";
import { readProgramVersion } from "../device-program.js";
import type { DeviceRoutes } from "./context.js";
import type { HoldStream } from "./held-streams.js";
import {
  DEVICE_API_PREFIX,
  DEVICE_PAYLOAD_TEXT_RESPONSE_BYTES,
  MACHINE_STRING,
  rawQuery,
  requestPath,
} from "./ports.js";
import { MESSAGE_ID_PATTERN, stableSuffix } from "./support.js";
import { registerThreadReads } from "./thread-reads.js";

const DEVICE_PAYLOAD_TEXT_MAXIMUM_REFS = 100;

function isNotFound(error: unknown): boolean {
  return error instanceof ApplicationPortError && error.code === PORT_ERROR_CODES.NOT_FOUND;
}

export interface ThreadsRoutesNeeds {
  readonly holdStream: HoldStream;
}

export function registerThreadsRoutes(api: DeviceRoutes, { holdStream }: ThreadsRoutesNeeds) {
  const { options, device, authenticate, now, json } = api;
  const envelope = (
    authenticated: {
      readonly authentication: GatewayAuthenticationContext;
      readonly device: PairedDevice;
    },
    kind: "query" | "command" | "subscription",
    type: string,
    messageId: string,
  ) => ({
    schemaVersion: THREAD_GATEWAY_SCHEMA_VERSION,
    kind,
    type,
    messageId,
    correlationId: `device:${authenticated.device.id}`,
    causationId: null,
    scope: {
      ownerId: authenticated.authentication.ownerId,
      agentId: options.authority.agentId,
    },
    authority: {
      deploymentId: options.authority.deploymentId,
      authorityEpoch: options.authority.authorityEpoch,
      fencingToken: options.authority.fencingToken,
    },
    actor: { actorType: "owner", actorId: authenticated.authentication.ownerId },
  });

  device.get("/threads", async (request, reply) => {
    const authenticated = await authenticate(request);
    const query = new URLSearchParams(rawQuery(request));
    const afterCursor = query.get("after");
    if (afterCursor !== null && !MACHINE_STRING.test(afterCursor)) options.rejectBody(400);
    const response = await options.threadGateway.request(
      authenticated.authentication,
      threadGatewayMessageSchema.parse({
        ...envelope(
          authenticated,
          "query",
          "thread.list",
          `device-query:${stableSuffix(authenticated.device.id, now().toISOString())}`,
        ),
        payload: {
          statuses: ["active"],
          pinnedOnly: false,
          afterCursor,
          limit: 100,
        },
      }) as ThreadGatewayRequestMessage,
    );
    return options.sendJson(reply, 200, response);
  });

  const threadIdOf = (request: FastifyRequest) => {
    const threadId = requestPath(request)
      .slice(DEVICE_API_PREFIX.length + "/threads/".length)
      .split("/", 1)[0];
    if (!threadId || !MACHINE_STRING.test(threadId)) options.rejectBody(400);
    return threadId as string;
  };

  device.post("/threads", async (request, reply) => {
    const authenticated = await authenticate(request);
    const { authentication } = authenticated;
    const body = json(request);
    if (
      Object.keys(body).some((key) => !["requestId", "answerLocale"].includes(key)) ||
      typeof body["requestId"] !== "string" ||
      !MESSAGE_ID_PATTERN.test(body["requestId"]) ||
      !["zh-CN", "en", "ja"].includes(String(body["answerLocale"]))
    )
      options.rejectBody(400);
    const suffix = stableSuffix(authenticated.device.id, `thread:${body["requestId"]}`);
    const resultRef = await options.protectText({
      authentication,
      idempotencyKey: `device-thread-result:${suffix}`,
      content: "thread-action:create",
    });
    const command = threadGatewayMessageSchema.parse({
      ...envelope(authenticated, "command", "thread.create", `command:thread:${suffix}`),
      idempotencyKey: `device-thread:${suffix}`,
      payload: {
        threadId: `thread-device-${suffix.slice(0, 32)}`,
        answerLocale: body["answerLocale"],
        resultRef,
      },
    }) as ThreadGatewayRequestMessage;
    return options.sendJson(
      reply,
      200,
      await options.threadGateway.request(authentication, command),
    );
  });

  device.post("/threads/*", async (request, reply) => {
    const { authentication } = await authenticate(request);
    const threadId = threadIdOf(request);
    const { program } = options;
    if (!program) return options.rejectNotAllowed();
    if (Object.keys(json(request)).length > 0) options.rejectBody(400);
    const version = readProgramVersion(rawQuery(request));
    if (version === undefined) return options.rejectBody(400);
    const view = await program.open({ authentication, threadId, version });
    return options.sendJson(reply, 200, view);
  });

  registerThreadReads(api, { threadIdOf, envelope, holdStream });

  device.post("/payloads/text", async (request, reply) => {
    const { authentication } = await authenticate(request);
    if (!options.readPayload) return options.rejectNotAllowed();
    const body = json(request);
    const refs = body["refs"];
    if (
      Object.keys(body).some((key) => key !== "refs") ||
      !Array.isArray(refs) ||
      refs.length === 0 ||
      refs.some((ref) => typeof ref !== "string" || !MACHINE_STRING.test(ref)) ||
      new Set(refs).size !== refs.length
    )
      options.rejectBody(400);
    if ((refs as string[]).length > DEVICE_PAYLOAD_TEXT_MAXIMUM_REFS) options.rejectBody(413);
    const readPayload = options.readPayload;
    const items: Record<string, unknown> = {};
    const deferred: string[] = [];
    let responseBytes = 0;
    for (const payloadRef of refs as string[]) {
      if (deferred.length > 0) {
        deferred.push(payloadRef);
        continue;
      }
      try {
        const payload = await readPayload({ authentication, payloadRef });
        const item = {
          text: payload.content,
          contentType: payload.contentType,
          dataClassification: payload.dataClassification,
        };
        const bytes = Buffer.byteLength(JSON.stringify(item), "utf8");
        if (responseBytes > 0 && responseBytes + bytes > DEVICE_PAYLOAD_TEXT_RESPONSE_BYTES) {
          deferred.push(payloadRef);
          continue;
        }
        responseBytes += bytes;
        items[payloadRef] = item;
      } catch (error) {
        if (!isNotFound(error)) throw error;
        items[payloadRef] = null;
      }
    }
    return options.sendJson(reply, 200, { items, deferred });
  });
}
