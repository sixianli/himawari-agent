import { CHAT_APP_NAME } from "@himawari-agent/domain";
import type { FastifyReply } from "fastify";
import type { AuthenticatedDeviceRequest } from "../paired-device-service.js";
import type { DeviceRoutes } from "./context.js";
import type { DeviceChatAppsPort } from "./ports.js";

const CHAT_APP_FIELD_NAME = /^[A-Za-z][A-Za-z0-9]{0,31}$/u;

const CHAT_APP_FIELD_CHARACTERS = 512;

const CHAT_APP_FIELDS_MAXIMUM = 8;

export function registerChatAppsRoutes(api: DeviceRoutes) {
  const { options, scope, device, authenticate, json, only } = api;
  const chatApps = (authenticated: AuthenticatedDeviceRequest): DeviceChatAppsPort =>
    options.chatApps?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();
  const chatAppName = (value: unknown): string => {
    if (typeof value !== "string" || !CHAT_APP_NAME.test(value)) options.rejectBody(400);
    return value as string;
  };
  const requestSignal = (reply: FastifyReply): AbortSignal => {
    const controller = new AbortController();
    reply.raw.once("close", () => controller.abort());
    return controller.signal;
  };

  device.post("/chat-apps/list", async (request, reply) => {
    const authenticated = await authenticate(request);
    only(json(request), []);
    return options.sendJson(reply, 200, { apps: await chatApps(authenticated).list() });
  });

  device.post("/chat-apps/read", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["app"]);
    const detail = await chatApps(authenticated).detail(
      chatAppName(body["app"]),
      requestSignal(reply),
    );
    if (detail === undefined) return options.rejectNotAllowed();
    return options.sendJson(reply, 200, { app: detail });
  });

  device.post("/chat-apps/connect", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["app", "fields"]);
    const app = chatAppName(body["app"]);
    const given = body["fields"];
    if (given === null || typeof given !== "object" || Array.isArray(given))
      options.rejectBody(400);
    const fields = Object.entries(given as Record<string, unknown>);
    if (
      fields.length > CHAT_APP_FIELDS_MAXIMUM ||
      fields.some(
        ([name, value]) =>
          !CHAT_APP_FIELD_NAME.test(name) ||
          typeof value !== "string" ||
          value.length > CHAT_APP_FIELD_CHARACTERS,
      )
    )
      options.rejectBody(400);
    if (!authenticated.confirmed)
      return options.sendJson(reply, 403, { code: "DEVICE_OWNER_PRESENCE_REQUIRED" });
    const outcome = await chatApps(authenticated).connect(
      app,
      Object.fromEntries(fields) as Record<string, string>,
      requestSignal(reply),
    );
    if (outcome === undefined) return options.rejectNotAllowed();
    return options.sendJson(reply, 200, outcome);
  });

  device.post("/chat-apps/disconnect", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["app"]);
    const disconnected = await chatApps(authenticated).disconnect(
      chatAppName(body["app"]),
      requestSignal(reply),
    );
    if (disconnected === undefined) return options.rejectNotAllowed();
    return options.sendJson(reply, 200, { disconnected });
  });
}
