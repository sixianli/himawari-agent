import type { ActionKind } from "../ports/authorization.js";
import {
  DEVICE_ABILITY_CHOICES,
  DEVICE_ABILITY_KEY_PREFIX,
  type DeviceAbilityChoice,
  type DeviceAbilityRef,
} from "../ports/device-actions.js";
import { actionGateFacts, decideActionRules } from "../rules/action-rules.js";
import { RuleJudge } from "../rules/rule-judge.js";
import { ACTION_KIND_RISK_BASELINE } from "./action-policy-service.js";
import type { DeviceActionRegistration } from "./device-action-registry.js";

const MAY_ACT_DIRECTLY: ReadonlySet<ActionKind> = new Set(["READ", "CREATE_OR_UPDATE"]);

export function mayActDirectly(actionKind: ActionKind): boolean {
  return MAY_ACT_DIRECTLY.has(actionKind);
}

export function deviceAbilityId({ deviceId, action }: DeviceAbilityRef): string {
  return `${deviceId}:${action}`;
}

export function deviceAbilityKey(ability: DeviceAbilityRef): string {
  return `${DEVICE_ABILITY_KEY_PREFIX}${deviceAbilityId(ability)}`;
}

export function deviceAbilityOptions(
  registration: Pick<DeviceActionRegistration, "actionKind">,
): readonly DeviceAbilityChoice[] {
  return DEVICE_ABILITY_CHOICES.filter(
    (choice) => choice !== "do" || mayActDirectly(registration.actionKind),
  );
}

export function deviceAbilityDefault(
  registration: Pick<DeviceActionRegistration, "actionKind" | "reversible">,
): Exclude<DeviceAbilityChoice, "never"> {
  const { actionKind, reversible } = registration;
  if (actionKind === "READ") return "do";
  if (!mayActDirectly(actionKind)) return "ask";
  const decision = decideActionRules(
    new RuleJudge(),
    actionGateFacts(
      {
        actionKind,
        finalRisk: ACTION_KIND_RISK_BASELINE[actionKind],
        reversible,
        disclosure: "none",
        recipients: [],
        targets: [],
        deterministicFacts: [],
      },
      "user_message",
    ),
  );
  return decision.outcome === "allow_preauthorized" ? "do" : "ask";
}
