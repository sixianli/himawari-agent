import {
  DEVICE_MIRROR_KINDS,
  type PairedDeviceScope,
  PERCEPTION_RECORD_TYPES,
  PERCEPTION_SENSES,
  PERCEPTION_TEXT_MAXIMUM,
} from "@himawari-agent/application";
import type { PerceptionService } from "../perception-service.js";
import type { DeviceRoutes } from "./context.js";
import { presentDeviceLimits } from "./ports.js";
import { presentDeviceAttachments } from "./support.js";

async function presentDevicePerception(service: PerceptionService, scope: PairedDeviceScope) {
  const settings = await service.settings(scope);
  const status = await service.status(scope, settings);
  const usage = await service.usage(scope, settings);
  return {
    recordTextCharacters: PERCEPTION_TEXT_MAXIMUM,
    recordTypes: Object.fromEntries(
      Object.entries(PERCEPTION_RECORD_TYPES).map(([type, { sense, text, evidence }]) => [
        type,
        { sense, text, evidence },
      ]),
    ),
    mirrorKinds: DEVICE_MIRROR_KINDS,
    state: status.state,
    pausedUntil: status.pausedUntil,
    senses: PERCEPTION_SENSES.map((sense) => ({
      sense,
      enabled: status.senses.includes(sense),
    })),
    retentionDays: service.retentionDays(settings),
    healthFallbackDays: service.healthFallbackDays(),
    deletionRevision: (await service.deletionFeed(scope, Number.MAX_SAFE_INTEGER)).revision,
    usageLimits: usage.limits.map(({ key, unit, limit, onReach, state }) => ({
      key,
      unit,
      limit,
      onReach,
      state,
    })),
  };
}

export function registerSettingsRoutes(api: DeviceRoutes) {
  const { device, authenticate, options, scope, json, only } = api;
  device.get("/config", async (request, reply) => {
    const authenticated = await authenticate(request);
    const configuration = options.configuration();
    return options.sendJson(reply, 200, {
      heartbeatSeconds: configuration.heartbeatSeconds,
      connectionMaxSeconds: configuration.connectionMaxSeconds,
      streamConnections: configuration.streamConnections,
      signatureToleranceSeconds: configuration.signatureToleranceSeconds,
      limits: presentDeviceLimits(configuration),
      ...(options.chatAttachments
        ? {
            attachments: presentDeviceAttachments(
              configuration,
              options.chatAttachments(),
              Boolean(options.chatFiles),
            ),
          }
        : {}),
      ...(options.chatModels ? { chatModels: await options.chatModels.current() } : {}),
      ...(options.voiceCalls ? { voiceCalls: true } : {}),
      ...(options.perception
        ? {
            perception: await presentDevicePerception(
              options.perception,
              scope(authenticated.authentication),
            ),
          }
        : {}),
    });
  });

  device.get("/models", async (request, reply) => {
    await authenticate(request);
    if (!options.chatModels) return options.rejectNotAllowed();
    return options.sendJson(reply, 200, await options.chatModels.refresh());
  });

  device.get("/models/jobs", async (request, reply) => {
    await authenticate(request);
    if (!options.chatModels?.jobs) return options.rejectNotAllowed();
    return options.sendJson(reply, 200, await options.chatModels.jobs());
  });

  device.post("/models/recheck", async (request, reply) => {
    await authenticate(request);
    if (!options.chatModels) return options.rejectNotAllowed();
    const body = json(request);
    only(body, ["modelRef"]);
    if (typeof body["modelRef"] !== "string" || body["modelRef"].length > 200)
      options.rejectBody(400);
    return options.sendJson(
      reply,
      200,
      await options.chatModels.recheck(body["modelRef"] as string),
    );
  });
}
