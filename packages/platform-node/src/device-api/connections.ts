import type { AuthenticatedDeviceRequest } from "../paired-device-service.js";
import type { DeviceRoutes } from "./context.js";
import {
  type DeviceApiRouteOptions,
  type DeviceConnectionsPort,
  deviceCallbackSchemeOf,
  isDeviceCallbackScheme,
} from "./ports.js";

const DEVICE_CALLBACK_STATE_PATTERN = /^[A-Za-z0-9_-]{16,128}\.[A-Za-z0-9_-]{1,172}$/u;

export const CONNECTION_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/u;

const ADDED_APP_ADDRESS_MAXIMUM = 2048;

const ADDED_APP_TITLE_MAXIMUM = 80;

const ADDED_APP_CLIENT_MAXIMUM = 512;

function isDeviceCallbackState(value: unknown): value is string {
  return (
    typeof value === "string" &&
    DEVICE_CALLBACK_STATE_PATTERN.test(value) &&
    deviceCallbackSchemeOf(value) !== undefined
  );
}

export function registerConnectionsRoutes(api: DeviceRoutes) {
  const { scope, device, authenticate, json, only } = api;
  const options: DeviceApiRouteOptions = api.options;
  const connections = (authenticated: AuthenticatedDeviceRequest): DeviceConnectionsPort =>
    options.connections?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();

  device.post("/connections/list", async (request, reply) => {
    const authenticated = await authenticate(request);
    only(json(request), []);
    return options.sendJson(reply, 200, {
      connections: await connections(authenticated).list(),
    });
  });

  device.post("/connections/authorization", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["connection", "callbackScheme"]);
    const connection = body["connection"];
    const callbackScheme = body["callbackScheme"];
    if (typeof connection !== "string" || !CONNECTION_NAME_PATTERN.test(connection))
      options.rejectBody(400);
    if (!isDeviceCallbackScheme(callbackScheme)) options.rejectBody(400);
    const started = await connections(authenticated).begin({
      deviceId: authenticated.device.id,
      connection,
      callbackScheme,
    });
    if (!started) return options.rejectNotAllowed();
    return options.sendJson(reply, 200, started);
  });

  device.post("/connections/authorization/complete", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["state"]);
    const state = body["state"];
    if (!isDeviceCallbackState(state)) options.rejectBody(400);
    const outcome = await connections(authenticated).complete({
      deviceId: authenticated.device.id,
      state,
    });
    return options.sendJson(reply, 200, { outcome });
  });

  device.post("/connections/disconnect", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["connection"]);
    const connection = body["connection"];
    if (typeof connection !== "string" || !CONNECTION_NAME_PATTERN.test(connection))
      options.rejectBody(400);
    const outcome = await connections(authenticated).disconnect({ connection });
    if (outcome === undefined) return options.rejectNotAllowed();
    return options.sendJson(reply, 200, { disconnected: outcome });
  });

  const optionalText = (value: unknown, maximum: number): string | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || value.length > maximum) options.rejectBody(400);
    const trimmed = (value as string).trim();
    return trimmed.length === 0 ? undefined : trimmed;
  };

  device.post("/connections/add", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["serverUrl", "title", "clientId", "clientSecret"]);
    const serverUrl = optionalText(body["serverUrl"], ADDED_APP_ADDRESS_MAXIMUM);
    const title = optionalText(body["title"], ADDED_APP_TITLE_MAXIMUM);
    const clientId = optionalText(body["clientId"], ADDED_APP_CLIENT_MAXIMUM);
    const secret = optionalText(body["clientSecret"], ADDED_APP_CLIENT_MAXIMUM);
    if (serverUrl === undefined || (secret !== undefined && clientId === undefined))
      options.rejectBody(400);
    if (!authenticated.confirmed)
      return options.sendJson(reply, 403, { code: "DEVICE_OWNER_PRESENCE_REQUIRED" });
    const outcome = await connections(authenticated).add({
      serverUrl: serverUrl as string,
      ...(title === undefined ? {} : { title }),
      ...(clientId === undefined ? {} : { clientId }),
      ...(secret === undefined ? {} : { clientSecret: secret }),
    });
    if (outcome === undefined) return options.rejectNotAllowed();
    return options.sendJson(reply, 200, outcome);
  });

  device.post("/connections/remove", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["connection"]);
    const connection = body["connection"];
    if (typeof connection !== "string" || !CONNECTION_NAME_PATTERN.test(connection))
      options.rejectBody(400);
    const outcome = await connections(authenticated).remove({ connection });
    if (outcome === undefined) return options.rejectNotAllowed();
    return options.sendJson(reply, 200, { removed: outcome });
  });
}
