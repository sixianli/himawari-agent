import {
  DEVICE_ACTION_ID_PATTERN,
  DEVICE_ACTION_OPEN_STATES,
  DEVICE_ACTION_RECORD_STATES,
  type DeviceActionService,
  type OwnerScreen,
  supportedScreen,
  supportedTimeZone,
} from "@himawari-agent/application";
import type { AuthenticatedDeviceRequest } from "../paired-device-service.js";
import type { DeviceRoutes } from "./context.js";
import { rawQuery } from "./ports.js";
import { ISO_MILLISECONDS } from "./support.js";

const NOTIFICATION_ID = /^[A-Za-z0-9_-]{1,64}$/u;

const SETTLED_MAXIMUM_IDS = 200;

const DEVICE_ACTION_VIEW_LIMIT = 100;

const DEVICE_ACTION_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

export function registerPhoneActionsRoutes(api: DeviceRoutes) {
  const { options, scope, device, authenticate, json, now, only } = api;
  const actions = (authenticated: AuthenticatedDeviceRequest): DeviceActionService =>
    options.actions?.service(scope(authenticated.authentication)) ?? options.rejectNotAllowed();

  device.get("/actions", async (request, reply) => {
    const authenticated = await authenticate(request);
    const query = new URLSearchParams(rawQuery(request));
    const finishedSince = query.get("finishedSince");
    if (
      [...query.keys()].some((key) => key !== "finishedSince") ||
      (finishedSince !== null &&
        (!DEVICE_ACTION_TIMESTAMP.test(finishedSince) || Number.isNaN(Date.parse(finishedSince))))
    )
      options.rejectBody(400);
    return options.sendJson(reply, 200, {
      actions: await actions(authenticated).views({
        deviceId: authenticated.device.id,
        limit: DEVICE_ACTION_VIEW_LIMIT,
        ...(finishedSince === null
          ? { states: DEVICE_ACTION_OPEN_STATES }
          : { states: DEVICE_ACTION_RECORD_STATES, finishedSince }),
      }),
    });
  });

  device.post("/actions/claim", async (request, reply) => {
    const authenticated = await authenticate(request);
    only(json(request), []);
    return options.sendJson(reply, 200, {
      actions: await actions(authenticated).claim(authenticated.device.id),
    });
  });

  device.post("/presence", async (request, reply) => {
    const authenticated = await authenticate(request);
    if (authenticated.device.kind !== "mac") options.rejectNotAllowed();
    const notifications = options.notifications;
    if (!notifications) return options.sendJson(reply, 200, { ok: false, reason: "unavailable" });
    const body = json(request);
    const lastInputAt = body["lastInputAt"];
    if (
      Object.keys(body).some((key) => key !== "lastInputAt") ||
      typeof lastInputAt !== "string" ||
      !ISO_MILLISECONDS.test(lastInputAt)
    )
      options.rejectBody(400);
    const reported = Date.parse(lastInputAt as string);
    if (!Number.isFinite(reported)) options.rejectBody(400);
    const serverTime = now();
    notifications.presence.record(
      authenticated.device.id,
      Math.min(reported, serverTime.getTime()),
    );
    return options.sendJson(reply, 200, { ok: true, serverTime: serverTime.toISOString() });
  });

  device.post("/time-zone", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    const timeZone = body["timeZone"];
    const usedAt = body["usedAt"];
    const screen = body["screen"];
    if (
      Object.keys(body).some((key) => !["screen", "timeZone", "usedAt"].includes(key)) ||
      !supportedTimeZone(timeZone) ||
      (screen !== undefined && !supportedScreen(screen)) ||
      typeof usedAt !== "string" ||
      !ISO_MILLISECONDS.test(usedAt) ||
      !Number.isFinite(Date.parse(usedAt))
    )
      options.rejectBody(400);
    if (screen !== undefined)
      options.screens?.report({ screen: screen as OwnerScreen, usedAt: usedAt as string });
    await options.timeZones.report({
      deviceId: authenticated.device.id,
      timeZone: timeZone as string,
      usedAt: usedAt as string,
      reportedAt: now().toISOString(),
    });
    return options.sendJson(reply, 200, { timeZone: options.timeZones.current() });
  });

  device.post("/notifications/settled", async (request, reply) => {
    const authenticated = await authenticate(request);
    const notifications = options.notifications;
    if (!notifications) return options.sendJson(reply, 200, { settledIds: [] });
    const body = json(request);
    const ids = body["ids"];
    if (
      Object.keys(body).some((key) => key !== "ids") ||
      !Array.isArray(ids) ||
      ids.length > SETTLED_MAXIMUM_IDS ||
      ids.some((id) => typeof id !== "string" || !NOTIFICATION_ID.test(id))
    )
      options.rejectBody(400);
    return options.sendJson(reply, 200, {
      settledIds: await notifications.settled({
        scope: scope(authenticated.authentication),
        ids: ids as string[],
      }),
    });
  });

  device.post("/actions/open", async (request, reply) => {
    const authenticated = await authenticate(request);
    only(json(request), []);
    return options.sendJson(reply, 200, {
      actions: await actions(authenticated).reopen(authenticated.device.id),
    });
  });

  device.post("/actions/result", async (request, reply) => {
    const authenticated = await authenticate(request);
    const result = await actions(authenticated).report(authenticated.device.id, json(request));
    if ("state" in result)
      return options.sendJson(reply, 200, {
        state: result.state,
        replayed: result.kind === "replayed",
      });
    if (result.kind === "invalid") return options.rejectBody(400);
    return options.sendJson(reply, result.kind === "not_found" ? 404 : 409, {
      code: `DEVICE_ACTION_${result.kind.toUpperCase()}`,
    });
  });

  device.post("/actions/undo", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["id"]);
    if (typeof body["id"] !== "string" || !DEVICE_ACTION_ID_PATTERN.test(body["id"]))
      return options.rejectBody(400);
    const outcome = await actions(authenticated).undo({
      device: authenticated.device,
      actionId: body["id"],
      ownerPresent: authenticated.confirmed,
    });
    if (outcome.kind === "not_found" || outcome.kind === "not_undoable")
      return options.sendJson(reply, outcome.kind === "not_found" ? 404 : 409, {
        code: `DEVICE_ACTION_${outcome.kind.toUpperCase()}`,
      });
    if (outcome.kind !== "recorded")
      return options.sendJson(reply, 409, { code: "DEVICE_ACTION_NOT_UNDOABLE" });
    return options.sendJson(reply, 200, { id: outcome.actionId, state: outcome.state });
  });

  device.post("/actions/supported", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    if (Object.keys(body).some((key) => !["actions", "access"].includes(key)))
      options.rejectBody(400);
    const kept = await actions(authenticated).reportSupported(
      authenticated.device,
      body["actions"],
      body["access"],
    );
    if (!kept) options.rejectBody(400);
    return options.sendJson(reply, 200, { actions: kept });
  });
}
