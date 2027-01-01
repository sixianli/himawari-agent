import type {
  GatewayAuthenticationContext,
  PairedDevice,
  ThreadGatewayRequestMessage,
} from "@himawari-agent/application";
import {
  type ThreadExecutionEventsSubscription,
  threadGatewayMessageSchema,
} from "@himawari-agent/gateway-contracts";
import type { FastifyRequest } from "fastify";
import { Readable } from "stream";
import { readProgramVersion } from "../device-program.js";
import { PAIRED_DEVICE_ERROR_CODES } from "../paired-device-service.js";
import type { DeviceRoutes } from "./context.js";
import { boundedStream, type HoldStream } from "./held-streams.js";
import { DEVICE_API_PREFIX, MACHINE_STRING, rawQuery, requestPath } from "./ports.js";
import { SEQUENCE_SEGMENT, stableSuffix, whenGone } from "./support.js";

export interface ThreadReadsNeeds {
  readonly threadIdOf: (request: FastifyRequest) => string;
  readonly envelope: (
    authenticated: {
      readonly authentication: GatewayAuthenticationContext;
      readonly device: PairedDevice;
    },
    kind: "query" | "command" | "subscription",
    type: string,
    messageId: string,
  ) => {
    schemaVersion: "gateway.thread.v3";
    kind: "query" | "command" | "subscription";
    type: string;
    messageId: string;
    correlationId: string;
    causationId: null;
    scope: { ownerId: string; agentId: string };
    authority: { deploymentId: string; authorityEpoch: number; fencingToken: number };
    actor: { actorType: string; actorId: string };
  };
  readonly holdStream: HoldStream;
}

export function registerThreadReads(
  api: DeviceRoutes,
  { threadIdOf, envelope, holdStream }: ThreadReadsNeeds,
) {
  const { device, authenticate, options, now } = api;
  device.get("/threads/*", async (request, reply) => {
    const authenticated = await authenticate(request);
    const { authentication } = authenticated;
    const threadId = threadIdOf(request);
    const segments = requestPath(request)
      .slice(DEVICE_API_PREFIX.length + "/threads/".length)
      .split("/");
    if (segments.length === 3 && segments[1] === "browser" && segments[2] === "live")
      return options.sendJson(reply.header("upgrade", "websocket"), 426, {
        error: "DEVICE_BROWSER_LIVE_NEEDS_WEBSOCKET",
      });
    if (segments.length === 2 && segments[1] === "voice")
      return options.sendJson(reply.header("upgrade", "websocket"), 426, {
        error: "DEVICE_VOICE_CALL_NEEDS_WEBSOCKET",
      });
    if (segments.length === 3 && segments[1] === "program")
      return options.sendJson(reply.header("upgrade", "websocket"), 426, {
        error: "DEVICE_PROGRAM_NEEDS_WEBSOCKET",
      });
    if (segments.length === 2 && segments[1] === "program") {
      const { program } = options;
      if (!program) return options.rejectNotAllowed();
      const version = readProgramVersion(rawQuery(request));
      if (version === undefined) return options.rejectBody(400);
      const view = await program.look({ authentication, threadId, version });
      return options.sendJson(reply, 200, view);
    }
    if (segments.length === 2 && segments[1] === "execution-stream") {
      if (!options.streamExecution) return options.rejectNotAllowed();
      const configuration = options.configuration();
      const subscription = threadGatewayMessageSchema.parse({
        ...envelope(
          authenticated,
          "subscription",
          "thread.execution_events",
          `device-execution:${stableSuffix(authenticated.device.id, `${threadId}\n${now().toISOString()}`)}`,
        ),
        payload: { threadId },
      }) as ThreadExecutionEventsSubscription;
      const stream = Readable.from(
        boundedStream(
          options.streamExecution({
            authentication,
            subscription,
            heartbeatMilliseconds: configuration.heartbeatSeconds * 1000,
            gone: whenGone(reply),
            revalidate: async () => {
              if (!(await options.devices.stillActive(authenticated.device.id)))
                throw new Error(PAIRED_DEVICE_ERROR_CODES.DEVICE_REVOKED);
            },
          }),
          configuration.connectionMaxSeconds * 1000,
          options.handover,
        ),
      );
      holdStream(
        request,
        authenticated.device.id,
        stream,
        configuration.streamConnections,
        reply.raw,
      );
      try {
        options.setStreamHeaders(reply);
        return reply.send(stream);
      } catch (error) {
        stream.destroy();
        throw error;
      }
    }
    if (segments.length === 6 && segments[3] === "execution" && segments[4] === "images") {
      const readExecutionImage = options.readExecutionImage ?? options.rejectNotAllowed();
      const runId = segments[2] ?? "";
      const sequence = segments[5] ?? "";
      if (
        rawQuery(request) !== "" ||
        !MACHINE_STRING.test(runId) ||
        !new RegExp(`^${SEQUENCE_SEGMENT}$`, "u").test(sequence)
      )
        return options.rejectBody(400);
      const image = await readExecutionImage({
        authentication,
        threadId,
        runId,
        sequence: Number(sequence),
      });
      return reply
        .code(200)
        .header("cache-control", "private, max-age=86400, immutable")
        .header("referrer-policy", "no-referrer")
        .header("x-content-type-options", "nosniff")
        .type(image.mediaType)
        .send(Buffer.from(image.bytes));
    }
    const asked = new URLSearchParams(rawQuery(request));
    const after = asked.get("after") ?? "0";
    if (!/^(0|[1-9][0-9]{0,15})$/u.test(after)) options.rejectBody(400);
    const runs = asked.get("runs");
    if (runs !== null && runs !== "page") options.rejectBody(400);
    const runId = segments.length === 4 ? segments[2] : undefined;
    if (runId !== undefined && !MACHINE_STRING.test(runId)) options.rejectBody(400);
    const query = threadGatewayMessageSchema.parse({
      ...envelope(
        authenticated,
        "query",
        runId === undefined ? "thread.detail" : "thread.execution",
        `device-query:${stableSuffix(authenticated.device.id, `${threadId}\n${runId ?? ""}\n${now().toISOString()}`)}`,
      ),
      payload: {
        threadId,
        ...(runId === undefined ? {} : { runId }),
        afterSequence: Number(after),
        limit: 200,
        ...(runs === null || runId !== undefined ? {} : { runs }),
      },
    }) as ThreadGatewayRequestMessage;
    return options.sendJson(reply, 200, await options.threadGateway.request(authentication, query));
  });
}
