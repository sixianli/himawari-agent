import {
  APPROVAL_BODY_PREVIEW_DEFAULT_CHARACTERS,
  type ApprovalDisplayInput,
  approvalBodyPreview,
  type DeviceActionAuthorization,
  type DeviceActionAuthorizationPort,
  type DeviceActionFirstUseAsk,
  type DeviceActionIntent,
  type DeviceActionResolution,
  type JsonObject,
  mayActDirectly,
  type PermissionDecision,
  ReadOnlyDeviceActionAuthorization,
  type ToolActionRegistry,
} from "@himawari-agent/application";
import type { OwnerScopeAuthorization } from "./owner-scope-authorization.js";
import { DEVICE_ACTION_CAPABILITY_REF } from "./production-perception-tools.js";

export type DeviceActionApprovalLocale = "zh-CN" | "en" | "ja";

export interface ProductionDeviceActionAuthorizationOptions {
  readonly ownerScope: Pick<OwnerScopeAuthorization, "authorize" | "approvalOutcome">;
  readonly registry: ToolActionRegistry;
  readonly locale?: DeviceActionApprovalLocale;
}

type RunId = Parameters<OwnerScopeAuthorization["authorize"]>[0]["runId"];

const identity = async (_key: string, value: unknown) => value;

function approvalDisplay(
  intent: DeviceActionIntent,
  locale: DeviceActionApprovalLocale,
): () => Promise<ApprovalDisplayInput> {
  return async () => ({
    displayTitle: (intent.card?.title ?? intent.title)[locale] ?? null,
    bodyPreview: approvalBodyPreview(
      (intent.card?.body ?? intent.detail)[locale] ?? "",
      APPROVAL_BODY_PREVIEW_DEFAULT_CHARACTERS,
    ),
    bodyQuotes: true,
    origin: null,
    ...(intent.card ? { macApp: { deviceId: intent.deviceId, ...intent.card.macApp } } : {}),
  });
}

interface FirstUseWording {
  readonly lead: (minutes: number | null) => string;
  readonly goal: string;
  readonly uses: string;
  readonly usesWhat: string;
  readonly once: string;
  readonly always: string;
  readonly no: string;
}

const FIRST_USE: Readonly<Record<DeviceActionApprovalLocale, FirstUseWording>> = Object.freeze({
  "zh-CN": {
    lead: (minutes) =>
      `这个只能在你手机的 App 里看。我来点${minutes === null ? "" : `，约 ${minutes} 分钟`}，这期间手机先别用。`,
    goal: "要查",
    uses: "会看到",
    usesWhat: "整个屏幕，看完就丢，不存画面",
    once: "只这一次",
    always: "以后都行",
    no: "不用",
  },
  en: {
    lead: (minutes) =>
      `This is only in an app on your phone. I’ll do the tapping${minutes === null ? "" : `, about ${minutes} min`}. Please leave the phone alone until I’m done.`,
    goal: "To find",
    uses: "Sees",
    usesWhat: "Your whole screen, never kept",
    once: "Just This Once",
    always: "Always Allow",
    no: "Not Now",
  },
  ja: {
    lead: (minutes) =>
      `これは iPhone のアプリでしか見られません。代わりに操作します${minutes === null ? "" : `（約${minutes}分）`}。その間は iPhone を触らないでください。`,
    goal: "調べること",
    uses: "見えるもの",
    usesWhat: "画面全体。見たらすぐ捨て、保存しません",
    once: "今回だけ",
    always: "今後も許可",
    no: "使わない",
  },
});

function firstUseDisplay(
  intent: DeviceActionIntent,
  firstUse: DeviceActionFirstUseAsk,
  locale: DeviceActionApprovalLocale,
): () => Promise<ApprovalDisplayInput> {
  const { lead, goal, uses, usesWhat, once, always, no } = FIRST_USE[locale];
  const wanted = intent.arguments["goal"];
  return async () => ({
    displayTitle: firstUse.permission[locale] ?? firstUse.name,
    bodyPreview: lead(firstUse.minutes),
    origin: null,
    card: {
      rows: [
        ...(typeof wanted === "string" ? [{ label: goal, value: wanted }] : []),
        { label: uses, value: usesWhat },
      ],
      warnings: [],
      fields: [],
      confirm: once,
      always,
      decline: no,
    },
  });
}

function verdict(permission: PermissionDecision): DeviceActionAuthorization {
  if (permission.decision === "ALLOW") return { decision: "allow", ownerPresent: false };
  if (permission.decision === "ASK")
    return { decision: "approval", approvalId: permission.approvalRequest.id };
  return { decision: "deny", reasonCode: "authorization_denied" };
}

export function productionDeviceActionAuthorization(
  options: ProductionDeviceActionAuthorizationOptions,
): DeviceActionAuthorizationPort {
  const direct = new ReadOnlyDeviceActionAuthorization();
  const locale = options.locale ?? "zh-CN";
  return {
    authorize: async (intent) => {
      const read = await direct.authorize(intent);
      if (read.decision === "allow") return read;
      const row = options.registry.forCapability(DEVICE_ACTION_CAPABILITY_REF);
      if (!row) return { decision: "deny", reasonCode: "authorization_denied" };
      const reads = intent.actionKind === "READ";
      const permission = await options.ownerScope.authorize(
        {
          runId: intent.runId as RunId,
          toolCallId: intent.toolCallId,
          capabilityRef: DEVICE_ACTION_CAPABILITY_REF,
          arguments: {
            action: intent.action,
            device: intent.deviceId,
            arguments: intent.arguments as JsonObject,
          },
          dataClassification: intent.dataClassification,
          executionDeadlineAt: intent.expiresAt,
        },
        {
          ...row,
          actionKind: intent.actionKind,
          disclosure: intent.disclosure,
          reversible: intent.reversible,
          sideEffect: reads ? "none" : intent.reversible ? "reversible" : "irreversible",
          undo: reads
            ? "not_listed"
            : !intent.reversible
              ? "none"
              : intent.undoable
                ? "program"
                : "assisted",
          ownerPresenceRequired: intent.ownerPresence,
        },
        identity,
        undefined,
        {
          targets: [
            { type: "device", ref: intent.deviceId },
            { type: "device-action", ref: intent.action },
            ...(intent.target ? [intent.target] : []),
            ...(intent.firstUse ? [{ type: intent.firstUse.type, ref: intent.firstUse.ref }] : []),
          ],
          display: intent.firstUse
            ? firstUseDisplay(intent, intent.firstUse, locale)
            : approvalDisplay(intent, locale),
          onceOnly: !mayActDirectly(intent.actionKind),
          ...(intent.alwaysAsk ? { alwaysAsk: true as const } : {}),
          ...(intent.ownerChoice
            ? {
                ownerChoice: {
                  ...intent.ownerChoice,
                  title: intent.title[locale] ?? intent.action,
                },
              }
            : {}),
        },
      );
      return verdict(permission);
    },
    resolve: async (approvalId): Promise<DeviceActionResolution> => {
      const outcome = await options.ownerScope.approvalOutcome(approvalId);
      switch (outcome.kind) {
        case "pending":
        case "expired":
          return { decision: "pending" };
        case "unknown":
        case "refused":
          return { decision: "deny", reasonCode: "authorization_denied" };
        case "denied":
          return { decision: "deny", reasonCode: "owner_denied" };
        case "allowed":
          return { decision: "allow", ownerPresent: outcome.recentlyAuthenticated };
      }
    },
  };
}
