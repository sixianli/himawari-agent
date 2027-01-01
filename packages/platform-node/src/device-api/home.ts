import { HOME_LOCALES } from "@himawari-agent/gateway-contracts";
import {
  classifyDeviceGatewayRequest,
  DEVICE_GATEWAY_ERROR_CODES,
  DeviceGatewayError,
  dispatchDeviceGatewayRequest,
} from "../device-gateway.js";
import type { DeviceRoutes } from "./context.js";
import { MACHINE_STRING, rawQuery } from "./ports.js";
import { MESSAGE_TEXT_MAXIMUM, stableSuffix, UTTERANCE_ID_PATTERN } from "./support.js";

const HOME_ACT_REPLAY_WINDOW_MS = 10 * 60 * 1000;

const HOME_ACT_REPLAY_LIMIT = 256;

export function registerHomeRoutes(api: DeviceRoutes) {
  const homeActReplays = new Map<string, { readonly response: unknown; readonly at: number }>();
  const { device, authenticate, json, options, now } = api;
  device.post("/gateway", async (request, reply) => {
    const authenticated = await authenticate(request);
    const classified = classifyDeviceGatewayRequest(json(request));
    options.nameOperation?.(request, classified.entry.type);
    return options.sendJson(
      reply,
      200,
      await dispatchDeviceGatewayRequest({
        request: classified,
        confirmed: authenticated.confirmed,
        pairedDeviceId: authenticated.device.id,
        authentication: authenticated.authentication,
        authority: options.authority,
        gateways: options.gateways,
        audit: options.audit,
        ...(options.onAuditFailed ? { onAuditFailed: options.onAuditFailed } : {}),
        now,
      }),
    );
  });

  device.get("/home", async (request, reply) => {
    const authenticated = await authenticate(request);
    const query = new URLSearchParams(rawQuery(request));
    const locale = query.get("locale");
    if (
      [...query.keys()].some((name) => name !== "locale") ||
      query.getAll("locale").length !== 1 ||
      !(HOME_LOCALES as readonly string[]).includes(locale ?? "")
    )
      return options.rejectBody(400);
    const result = (await dispatchDeviceGatewayRequest({
      request: classifyDeviceGatewayRequest({
        gateway: "v2",
        type: "home.read",
        messageId: `home-${stableSuffix(authenticated.device.id, now().toISOString())}`,
        dataClassification: "private",
        risk: "low",
        payload: { locale },
      }),
      confirmed: authenticated.confirmed,
      pairedDeviceId: authenticated.device.id,
      authentication: authenticated.authentication,
      authority: options.authority,
      gateways: options.gateways,
      audit: options.audit,
      now,
    })) as { readonly payload: unknown };
    return options.sendJson(reply, 200, result.payload);
  });

  device.post("/home/act", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    const { key, action, binding, requestId } = body;
    if (
      Object.keys(body).some((name) => !["key", "action", "binding", "requestId"].includes(name)) ||
      typeof key !== "string" ||
      typeof action !== "string" ||
      typeof requestId !== "string" ||
      !MACHINE_STRING.test(requestId) ||
      !options.home
    )
      return options.rejectBody(400);
    if (typeof binding !== "string")
      throw new DeviceGatewayError(DEVICE_GATEWAY_ERROR_CODES.HOME_ACTION_INVALID, 400);
    const replayKey = `${authenticated.device.id}\n${requestId}`;
    const replay = homeActReplays.get(replayKey);
    if (replay && now().getTime() - replay.at < HOME_ACT_REPLAY_WINDOW_MS)
      return options.sendJson(reply, 200, replay.response);
    const resolved = await options.home.resolveAction({ key, action, binding });
    if (!resolved.ok)
      throw new DeviceGatewayError(
        resolved.reason === "binding_invalid" || resolved.reason === "action_not_offered"
          ? DEVICE_GATEWAY_ERROR_CODES.HOME_ACTION_INVALID
          : DEVICE_GATEWAY_ERROR_CODES.HOME_ACTION_STALE,
        resolved.reason === "binding_invalid" || resolved.reason === "action_not_offered"
          ? 400
          : 409,
      );
    const suffix = stableSuffix(authenticated.device.id, `home-act:${requestId}`);
    const rememberHomeAct = (target: typeof reply, status: number, response: unknown) => {
      homeActReplays.set(replayKey, { response, at: now().getTime() });
      if (homeActReplays.size > HOME_ACT_REPLAY_LIMIT)
        homeActReplays.delete(homeActReplays.keys().next().value as string);
      return options.sendJson(target, status, response);
    };
    const classified = classifyDeviceGatewayRequest({
      gateway: "v2",
      type: resolved.type,
      messageId: `home-act-${suffix}`,
      idempotencyKey: `home-act-${suffix}`,
      dataClassification: resolved.dataClassification,
      risk: "low",
      payload: resolved.payload,
    });
    return rememberHomeAct(
      reply,
      200,
      await dispatchDeviceGatewayRequest({
        request: { ...classified, tier: resolved.ownerPresence ? "change" : "tighten" },
        confirmed: authenticated.confirmed,
        pairedDeviceId: authenticated.device.id,
        authentication: authenticated.authentication,
        authority: options.authority,
        gateways: options.gateways,
        audit: options.audit,
        auditAction: "device.home.act",
        ...(options.onAuditFailed ? { onAuditFailed: options.onAuditFailed } : {}),
        now,
      }),
    );
  });

  device.post("/utterances/partial", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    if (
      Object.keys(body).some((key) => !["utteranceId", "text"].includes(key)) ||
      typeof body["utteranceId"] !== "string" ||
      !UTTERANCE_ID_PATTERN.test(body["utteranceId"]) ||
      typeof body["text"] !== "string" ||
      body["text"].trim().length === 0 ||
      body["text"].length > MESSAGE_TEXT_MAXIMUM
    )
      options.rejectBody(400);
    if (!options.prefetch)
      return options.sendJson(reply, 200, { prepared: false, reason: "unavailable" });
    return options.sendJson(
      reply,
      200,
      await options.prefetch.prepare({
        authentication: authenticated.authentication,
        deviceId: authenticated.device.id,
        utteranceId: body["utteranceId"] as string,
        text: body["text"] as string,
      }),
    );
  });
}
