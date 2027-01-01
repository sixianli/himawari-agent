import { Readable } from "node:stream";
import {
  THREAD_GATEWAY_SCHEMA_VERSION,
  type ThreadGatewaySubscription,
  threadGatewayMessageSchema,
} from "@himawari-agent/gateway-contracts";
import { withDeviceActionSignals } from "../device-action-hub.js";
import { withDeviceNotifications } from "../device-notification-hub.js";
import { PAIRED_DEVICE_ERROR_CODES } from "../paired-device-service.js";
import { withThreadSignals } from "../thread-signal-hub.js";
import type { DeviceRoutes } from "./context.js";
import { boundedStream, type HoldStream } from "./held-streams.js";
import { MACHINE_STRING, rawQuery } from "./ports.js";
import { stableSuffix, whenGone } from "./support.js";

const DEVICE_THREAD_EVENT_TYPES: ReadonlySet<string> = new Set([
  "thread.create",
  "thread.rename",
  "thread.restore",
  "thread.trash",
  "thread.delete_permanently",
  "thread.message.submit",
  "thread.message.submit_configured",
  "thread.message.commit_assistant",
  "thread.run.cancel",
  "thread.task.resolve",
]);

export interface StreamRoutesNeeds {
  readonly holdStream: HoldStream;
}

export function registerStreamRoutes(api: DeviceRoutes, { holdStream }: StreamRoutesNeeds) {
  const { device, authenticate, options, now } = api;
  device.get("/stream", async (request, reply) => {
    const authenticated = await authenticate(request);
    const { authentication } = authenticated;
    const after = new URLSearchParams(rawQuery(request)).get("after");
    if (after !== null && !MACHINE_STRING.test(after)) options.rejectBody(400);
    const configuration = options.configuration();
    const subscription = threadGatewayMessageSchema.parse({
      schemaVersion: THREAD_GATEWAY_SCHEMA_VERSION,
      kind: "subscription",
      type: "thread.events",
      messageId: `device-stream:${stableSuffix(authenticated.device.id, now().toISOString())}`,
      correlationId: `device:${authenticated.device.id}`,
      causationId: null,
      scope: { ownerId: authentication.ownerId, agentId: options.authority.agentId },
      authority: {
        deploymentId: options.authority.deploymentId,
        authorityEpoch: options.authority.authorityEpoch,
        fencingToken: options.authority.fencingToken,
      },
      actor: { actorType: "owner", actorId: authentication.ownerId },
      payload: { afterCursor: after },
    }) as ThreadGatewaySubscription;
    const mac = authenticated.device.kind === "mac";
    const signalled = (source: AsyncGenerator<string>) => {
      const withSignals = options.threadSignals
        ? withThreadSignals(source, options.threadSignals)
        : source;
      const withActions = options.actions
        ? withDeviceActionSignals(withSignals, options.actions.hub, authenticated.device.id)
        : withSignals;
      return mac && options.notifications
        ? withDeviceNotifications(withActions, options.notifications.hub, authenticated.device.id)
        : withActions;
    };
    const stream = Readable.from(
      boundedStream(
        signalled(
          options.streamThreadEvents({
            gateway: options.threadGateway,
            authentication,
            subscription,
            heartbeatMilliseconds: configuration.heartbeatSeconds * 1000,
            gone: whenGone(reply),
            include: (event) => DEVICE_THREAD_EVENT_TYPES.has(event.payload.eventType),
            revalidate: async () => {
              if (!(await options.devices.stillActive(authenticated.device.id)))
                throw new Error(PAIRED_DEVICE_ERROR_CODES.DEVICE_REVOKED);
              options.push?.streamAlive(authenticated.device.id);
            },
          }),
        ),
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
    if (!mac) {
      options.push?.streamOpened(authenticated.device.id);
      stream.once("close", () => options.push?.streamClosed(authenticated.device.id));
    }
    try {
      options.setStreamHeaders(reply);
      return reply.send(stream);
    } catch (error) {
      stream.destroy();
      throw error;
    }
  });
}
