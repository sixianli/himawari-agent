import { randomBytes } from "node:crypto";
import type { OwnerTimeZoneReader } from "@himawari-agent/application";
import {
  DEVICE_ACTION_REGISTRY,
  type DecisionLedgerPort,
  type DeviceAbilityStandingPort,
  type DeviceActionAccessPort,
  type DeviceActionAuthorizationPort,
  type DeviceActionContentPort,
  type DeviceActionDeliveryPort,
  type DeviceActionLateReadPort,
  type DeviceActionOpenRequestPort,
  type DeviceActionReadFailure,
  type DeviceActionRegistry,
  type DeviceActionRunPort,
  DeviceActionService,
  type DeviceActionStorePort,
  type PairedDevice,
  type PairedDeviceScope,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type PerceptionConfiguration,
  type PerceptionStorePort,
  ReadOnlyDeviceActionAuthorization,
} from "@himawari-agent/application";
import { TOOL_RESULT_DEVICE_ACTION_INVALID } from "@himawari-agent/prompt-catalog";
import type { ProductionDeviceActionFiles } from "./production-device-action-files.js";
import {
  type DeviceActionOutcome,
  type DeviceActionRequest,
  PerceptionToolError,
  type ProductionPerceptionToolsOptions,
} from "./production-perception-tools.js";

export interface ProductionDeviceActionsOptions {
  readonly scope: PairedDeviceScope;
  readonly store: DeviceActionStorePort;
  readonly perception: Pick<PerceptionStorePort, "listMirror">;
  readonly devices: (scope: PairedDeviceScope) => Promise<readonly PairedDevice[]>;
  readonly ledger: Pick<DecisionLedgerPort, "append">;
  readonly payloads: PayloadStorePort;
  readonly protector: Pick<PayloadProtectorPort, "protect" | "unprotect">;
  readonly delivery: DeviceActionDeliveryPort;
  readonly configuration: () => PerceptionConfiguration;
  readonly timeZone: OwnerTimeZoneReader;
  readonly now: () => string;
  readonly registry?: DeviceActionRegistry;
  readonly authorization?: DeviceActionAuthorizationPort;
  readonly standing?: DeviceAbilityStandingPort;
  readonly openRequests?: DeviceActionOpenRequestPort;
  readonly lateReads?: DeviceActionLateReadPort;
  readonly access?: DeviceActionAccessPort;
  readonly run?: DeviceActionRunPort;
  readonly onReadFailed?: (failure: DeviceActionReadFailure) => void;
  readonly files?: Pick<ProductionDeviceActionFiles, "take" | "handOver">;
}

export function deviceActionContent(
  options: Pick<ProductionDeviceActionsOptions, "scope" | "payloads" | "protector" | "now">,
): DeviceActionContentPort {
  return {
    save: async ({ ref, value, dataClassification }) => {
      await options.payloads.put(
        await options.protector.protect({
          ...options.scope,
          ref,
          contentType: "application/json",
          dataClassification,
          plaintext: new TextEncoder().encode(JSON.stringify(value)),
          createdAt: options.now(),
        }),
      );
    },
    read: async (ref) => {
      const payload = await options.payloads.get(ref);
      if (!payload || payload.contentType !== "application/json") return undefined;
      const parsed: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await options.protector.unprotect({ ...options.scope, payload }),
        ),
      );
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : undefined;
    },
    discard: async (ref) => {
      await options.payloads.delete(ref);
    },
  };
}

export function createProductionDeviceActions(options: ProductionDeviceActionsOptions): {
  readonly service: DeviceActionService;
  readonly tools: Required<
    Pick<ProductionPerceptionToolsOptions, "actions" | "offered" | "turnedOff" | "perform">
  > &
    Pick<ProductionPerceptionToolsOptions, "handOver">;
} {
  const registry = options.registry ?? DEVICE_ACTION_REGISTRY;
  const service = new DeviceActionService({
    scope: options.scope,
    registry,
    store: options.store,
    devices: options.devices,
    mirror: (input) => options.perception.listMirror(input),
    authorization: options.authorization ?? new ReadOnlyDeviceActionAuthorization(),
    delivery: options.delivery,
    ...(options.standing ? { standing: options.standing } : {}),
    ...(options.openRequests ? { openRequests: options.openRequests } : {}),
    ...(options.lateReads ? { lateReads: options.lateReads } : {}),
    ...(options.access ? { access: options.access } : {}),
    ...(options.run ? { run: options.run } : {}),
    ledger: options.ledger,
    content: deviceActionContent(options),
    settings: () => {
      const configuration = options.configuration();
      return {
        expirySeconds: configuration.actionExpirySeconds,
        presenceExpirySeconds: configuration.actionPresenceExpirySeconds,
        waitMilliseconds: configuration.actionWaitSeconds * 1000,
        reconnectMilliseconds: configuration.actionReconnectSeconds * 1000,
        recentMilliseconds: configuration.actionRecentSeconds * 1000,
        claimBatch: configuration.actionClaimBatch,
      };
    },
    timeZone: options.timeZone,
    now: options.now,
    newId: () => `dact_${randomBytes(16).toString("hex")}`,
    ...(options.onReadFailed ? { onReadFailed: options.onReadFailed } : {}),
  });
  const { files } = options;
  return {
    service,
    tools: {
      actions: () => service.descriptions(),
      offered: (device) => service.offered(device),
      turnedOff: (device) => service.turnedOff(device),
      ...(files ? { handOver: (bytes: Uint8Array) => files.handOver(bytes) } : {}),
      perform: async (request: DeviceActionRequest): Promise<DeviceActionOutcome> => {
        const outcome = await service.request({
          runId: request.invocation.runId,
          toolCallId: request.invocation.toolCallId,
          dataClassification: request.invocation.dataClassification,
          device: request.device,
          action: request.action.name,
          arguments: request.arguments,
          ...(request.signal ? { signal: request.signal } : {}),
        });
        if (outcome.kind === "invalid")
          throw new PerceptionToolError(
            "DEVICE_ACTION_INPUT_INVALID",
            outcome.note ?? TOOL_RESULT_DEVICE_ACTION_INVALID.text,
          );
        const brought =
          request.action.bringsFiles && outcome.state === "succeeded"
            ? await options.files?.take({
                ownerId: options.scope.ownerId,
                deviceId: request.device.id,
                actionId: outcome.actionId,
              })
            : undefined;
        return {
          state: outcome.state === "delivered" ? "queued" : outcome.state,
          awaitingDevice: outcome.state === "delivered",
          ...(outcome.state === "waiting_owner" && outcome.access
            ? { waitingAccess: outcome.access.name["zh-CN"] ?? outcome.access.id }
            : {}),
          ...(outcome.state === "waiting_owner" && outcome.approvalId !== null
            ? { card: outcome.approvalId }
            : {}),
          ...(outcome.reason === null ? {} : { reason: outcome.reason }),
          ...(outcome.evidence === null
            ? {}
            : {
                evidence:
                  registry.get(request.action.name)?.tells?.(outcome.evidence) ?? outcome.evidence,
              }),
          ...(brought ? { brought } : {}),
        };
      },
    },
  };
}
