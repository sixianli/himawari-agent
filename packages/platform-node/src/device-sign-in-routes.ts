import type { PairedDevice } from "@himawari-agent/application";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DeviceSignInService } from "./device-sign-in.js";

export function presentPairedDevice(device: PairedDevice) {
  return {
    id: device.id,
    revision: device.revision,
    kind: device.kind,
    name: device.name,
    releaseChannel: device.releaseChannel,
    status: device.status,
    pairedAt: device.pairedAt,
    confirmedAt: device.confirmedAt,
    revokedAt: device.revokedAt,
    lastSeenAt: device.lastSeenAt,
  };
}

export interface SignInRouteOptions {
  readonly signIn: () => DeviceSignInService;
  readonly json: (request: FastifyRequest) => Record<string, unknown>;
  readonly sendJson: (reply: FastifyReply, statusCode: number, body: unknown) => FastifyReply;
}

export function registerSignInRoutes(device: FastifyInstance, options: SignInRouteOptions): void {
  const { signIn, json, sendJson } = options;

  device.get("/sign-in", async (_request, reply) =>
    sendJson(reply, 200, await signIn().publicInfo()),
  );

  device.post("/sign-in/setup/options", async (request, reply) =>
    sendJson(reply, 200, await signIn().setupOptions(json(request))),
  );

  device.post("/sign-in/setup/finish", async (request, reply) =>
    sendJson(reply, 201, {
      device: presentPairedDevice(await signIn().setupFinish(json(request))),
    }),
  );

  device.post("/sign-in/options", async (request, reply) =>
    sendJson(reply, 200, await signIn().signInOptions(json(request))),
  );

  device.post("/sign-in/finish", async (request, reply) =>
    sendJson(reply, 200, {
      device: presentPairedDevice(await signIn().signInFinish(json(request))),
    }),
  );
}
