import type { GatewayAuthenticationContext, PairedDeviceScope } from "@himawari-agent/application";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AuthenticatedDeviceRequest } from "../paired-device-service.js";
import type { PerceptionService } from "../perception-service.js";
import type { DeviceApiRouteOptions } from "./ports.js";

export interface DeviceRoutes {
  readonly authenticate: (request: FastifyRequest) => Promise<AuthenticatedDeviceRequest>;
  readonly device: FastifyInstance;
  readonly json: (request: FastifyRequest) => Record<string, unknown>;
  readonly now: () => Date;
  readonly only: (body: Record<string, unknown>, keys: readonly string[]) => void;
  readonly options: DeviceApiRouteOptions;
  readonly perception: () => PerceptionService;
  readonly scope: (authentication: GatewayAuthenticationContext) => PairedDeviceScope;
}

export function onlyFields(
  options: Pick<DeviceApiRouteOptions, "rejectBody">,
): DeviceRoutes["only"] {
  return (body, keys) => {
    if (Object.keys(body).some((key) => !keys.includes(key))) options.rejectBody(400);
  };
}
