import { ApplicationPortError } from "@himawari-agent/application";
import {
  classifyDeviceGatewayRequest,
  DEVICE_GATEWAY_ERROR_CODES,
  DEVICE_REFERENCE_PLACEHOLDER,
  DeviceGatewayError,
  dispatchDeviceGatewayRequest,
} from "../device-gateway.js";
import { DEVICE_PUSH_ERROR_CODES, DevicePushError, type DevicePushPort } from "../device-push.js";
import { PLAIN_TEXT_MAXIMUM_CHARACTERS, parseTextAdmission } from "../text-admission.js";
import type { DeviceRoutes } from "./context.js";
import { MESSAGE_ID_PATTERN, stableSuffix } from "./support.js";

export function registerApprovalsRoutes(api: DeviceRoutes) {
  const { device, authenticate, json, options, scope, now } = api;
  device.post("/payloads/text/new", async (request, reply) => {
    const { device: paired, authentication } = await authenticate(request);
    const { idempotencyKey, ...text } = json(request);
    const admitted = parseTextAdmission(text, PLAIN_TEXT_MAXIMUM_CHARACTERS);
    if (typeof idempotencyKey !== "string" || !MESSAGE_ID_PATTERN.test(idempotencyKey) || !admitted)
      return options.rejectBody(400);
    const payloadRef = await options.protectText({
      authentication,
      idempotencyKey: `device-text:${stableSuffix(paired.id, idempotencyKey)}`,
      ...admitted,
    });
    return options.sendJson(reply, 201, { payloadRef });
  });

  device.post("/approvals/challenge", async (request, reply) => {
    const { device: paired } = await authenticate(request);
    return options.sendJson(reply, 201, options.devices.issueConfirmChallenge(paired.id));
  });

  const pushPort = (): DevicePushPort => {
    if (!options.push) throw new DevicePushError(DEVICE_PUSH_ERROR_CODES.NOT_CONFIGURED, 503);
    return options.push;
  };

  device.post("/push/register", async (request, reply) => {
    const authenticated = await authenticate(request);
    return options.sendJson(
      reply,
      200,
      await pushPort().register({
        scope: scope(authenticated.authentication),
        device: authenticated.device,
        body: json(request),
      }),
    );
  });

  device.post("/companions", async (request, reply) => {
    const authenticated = await authenticate(request);
    return options.sendJson(
      reply,
      200,
      await pushPort().linkCompanion({
        scope: scope(authenticated.authentication),
        device: authenticated.device,
        body: json(request),
      }),
    );
  });

  device.post("/approvals/respond", async (request, reply) => {
    const authenticated = await authenticate(request);
    if (!options.gateways.v2)
      throw new DeviceGatewayError(DEVICE_GATEWAY_ERROR_CODES.GATEWAY_UNAVAILABLE, 503);
    const token = await pushPort().takeAction({
      device: authenticated.device,
      confirmed: authenticated.confirmed,
      body: json(request),
    });
    const approval = token.approval;
    if (approval === null) throw new DevicePushError(DEVICE_PUSH_ERROR_CODES.ACTION_INVALID, 410);
    const decisions = { approve: "approved", deny: "denied" } as const;
    const reference = token.tokenHash.slice(0, 40);
    try {
      return options.sendJson(
        reply,
        200,
        await dispatchDeviceGatewayRequest({
          request: classifyDeviceGatewayRequest({
            gateway: "v2",
            type: "approval.respond",
            messageId: `notification-action:${reference}`,
            idempotencyKey: `notification-action:${reference}`,
            dataClassification: "private",
            risk: "medium",
            payload: {
              approvalRequestId: approval.requestId,
              expectedRevision: approval.revision,
              decision: decisions[token.action],
              semanticSnapshotHash: approval.snapshotHash,
              editedPayloadRef: null,
              recentAuthenticationRef: DEVICE_REFERENCE_PLACEHOLDER,
            },
          }),
          confirmed: authenticated.confirmed,
          notificationAction: true,
          pairedDeviceId: authenticated.device.id,
          authentication: authenticated.authentication,
          authority: options.authority,
          gateways: options.gateways,
          audit: options.audit,
          ...(options.onAuditFailed ? { onAuditFailed: options.onAuditFailed } : {}),
          now,
        }),
      );
    } catch (error) {
      if (error instanceof ApplicationPortError)
        throw new DevicePushError(DEVICE_PUSH_ERROR_CODES.ACTION_INVALID, 410);
      throw error;
    }
  });
}
