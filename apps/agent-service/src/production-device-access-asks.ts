import {
  APPROVAL_ACCESS_TARGET,
  APPROVAL_HAND_OVER_UNTIL,
  type ApprovalDisplayInput,
  type ApprovalRequest,
  approvalBodyPreview,
  type DeviceAccessNeed,
  type DeviceActionAccessPort,
  type GovernedApprovalRequest,
  type ToolActionRegistry,
} from "@himawari-agent/application";
import {
  APPROVAL_DISPLAY_BODY_MAX_CHARACTERS,
  APPROVAL_DISPLAY_TITLE_MAX_CHARACTERS,
} from "@himawari-agent/gateway-contracts";
import type { OwnerScopeAuthorization } from "./owner-scope-authorization.js";
import type { DeviceActionApprovalLocale } from "./production-device-action-authorization.js";
import { DEVICE_ACTION_CAPABILITY_REF } from "./production-perception-tools.js";

const WORDING: Readonly<
  Record<
    DeviceActionApprovalLocale,
    {
      readonly uses: string;
      readonly and: string;
      readonly go: string;
      readonly turnOn: string;
      readonly no: string;
    }
  >
> = Object.freeze({
  "zh-CN": { uses: "用来：", and: "；", go: "继续", turnOn: "打开", no: "先不给" },
  en: { uses: "Used to: ", and: "; ", go: "Continue", turnOn: "Turn on", no: "Not now" },
  ja: { uses: "使いみち：", and: "；", go: "続ける", turnOn: "オンにする", no: "今はしない" },
});

const identity = async (_key: string, value: unknown) => value;

export interface ProductionDeviceAccessAsksOptions {
  readonly ownerScope: Pick<OwnerScopeAuthorization, "authorize" | "amendCard" | "withdrawCard">;
  readonly registry: ToolActionRegistry;
  readonly locale: () => Promise<DeviceActionApprovalLocale>;
  readonly deviceName: (deviceId: string) => Promise<string>;
  readonly wanted: (runId: string) => Promise<boolean>;
}

export function asksForAccess(approval: ApprovalRequest): boolean {
  return (approval as GovernedApprovalRequest).display?.accessAsk !== undefined;
}

export function deviceAccessDisplay(
  locale: DeviceActionApprovalLocale,
  need: DeviceAccessNeed,
  uses: readonly Readonly<Record<string, string>>[],
  device: { readonly id: string | null; readonly name: string },
): ApprovalDisplayInput {
  const wording = WORDING[locale];
  const wanted = uses.flatMap((use) => use[locale]?.trim() || []);
  return {
    displayTitle:
      approvalBodyPreview(need.ask[locale] ?? "", APPROVAL_DISPLAY_TITLE_MAX_CHARACTERS - 1) ??
      null,
    bodyPreview:
      wanted.length === 0
        ? null
        : approvalBodyPreview(
            `${wording.uses}${wanted.join(wording.and)}`,
            APPROVAL_DISPLAY_BODY_MAX_CHARACTERS - 1,
          ),
    origin: null,
    accessAsk: { access: need.id, deviceId: device.id, deviceName: device.name },
    card: {
      rows: [],
      warnings: [],
      fields: [],
      confirm: device.id === null ? wording.turnOn : wording.go,
      decline: wording.no,
    },
  };
}

export function productionDeviceAccessAsks(
  options: ProductionDeviceAccessAsksOptions,
): DeviceActionAccessPort {
  return {
    wanted: options.wanted,
    withdraw: (approvalId) => options.ownerScope.withdrawCard(approvalId),
    ask: async ({ record, need, settledOn, uses, approvalId }) => {
      const display = deviceAccessDisplay(await options.locale(), need, uses, {
        id: settledOn === "device" ? record.deviceId : null,
        name: await options.deviceName(record.deviceId),
      });
      const targets = [
        { type: APPROVAL_ACCESS_TARGET, ref: need.id },
        { type: "device", ref: record.deviceId },
      ];
      if (approvalId !== null) {
        const amended = await options.ownerScope.amendCard(approvalId, {
          targets,
          dataClassification: record.dataClassification,
          display,
        });
        if (amended) return amended.id;
      }
      const row = options.registry.forCapability(DEVICE_ACTION_CAPABILITY_REF);
      if (!row) return null;
      const permission = await options.ownerScope.authorize(
        {
          runId: record.runId as Parameters<OwnerScopeAuthorization["authorize"]>[0]["runId"],
          toolCallId: record.toolCallId,
          capabilityRef: DEVICE_ACTION_CAPABILITY_REF,
          arguments: { action: record.action, device: record.deviceId, access: need.id },
          dataClassification: record.dataClassification,
          executionDeadlineAt: APPROVAL_HAND_OVER_UNTIL,
        },
        { ...row, actionKind: "READ", reversible: true, sideEffect: "none", undo: "not_listed" },
        identity,
        undefined,
        {
          step: `access:${record.revision}`,
          ask: { until: APPROVAL_HAND_OVER_UNTIL, answerGoesTo: "program" },
          targets,
          display: async () => display,
        },
      );
      return permission.decision === "ASK" ? permission.approvalRequest.id : null;
    },
  };
}
