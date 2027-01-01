import type { DeterministicPolicyFact } from "../ports/authorization.js";
import { ApplicationPortError, PORT_ERROR_CODES } from "../ports/common.js";

export interface PolicyFactDefinition {
  readonly code: string;
  readonly label: { readonly zh: string; readonly en: string; readonly ja: string };
}

export const POLICY_FACT_CODES = Object.freeze({
  externalModelDisclosure: "external_model_disclosure",
  externalProviderDisclosure: "external_provider_disclosure",
  privateWorkspaceRead: "private_workspace_read",
  runSourceUserMessage: "run_source_user_message",
  runSourceSchedule: "run_source_schedule",
  runSourceExternalEvent: "run_source_external_event",
  contextExternalContent: "context_external_content",
  ownerPresenceRequired: "owner_presence_required",
  standingRuleChange: "standing_rule_change",
  ownerIntentConfirmed: "owner_intent_confirmed",
  himawariSideOnly: "himawari_side_only",
  outsideEffectUnknown: "outside_effect_unknown",
  outsideEffectNone: "outside_effect_none",
  signedInSite: "signed_in_site",
  ownAppThings: "own_app_things",
} as const);

export type PolicyFactCode = (typeof POLICY_FACT_CODES)[keyof typeof POLICY_FACT_CODES];

export const POLICY_FACT_REGISTRY: readonly PolicyFactDefinition[] = Object.freeze(
  [
    {
      code: POLICY_FACT_CODES.externalModelDisclosure,
      label: {
        zh: "内容会发给外部模型",
        en: "Content goes to an external model",
        ja: "内容が外部のモデルに送られます",
      },
    },
    {
      code: POLICY_FACT_CODES.externalProviderDisclosure,
      label: {
        zh: "内容会发给外部服务方",
        en: "Content goes to an external provider",
        ja: "内容が外部のサービスに送られます",
      },
    },
    {
      code: POLICY_FACT_CODES.privateWorkspaceRead,
      label: {
        zh: "读取私人工作目录",
        en: "Reads a private workspace",
        ja: "個人の作業フォルダを読み取ります",
      },
    },
    {
      code: POLICY_FACT_CODES.runSourceUserMessage,
      label: {
        zh: "这一轮由你的消息发起",
        en: "This run was started by your message",
        ja: "この実行はあなたのメッセージで始まりました",
      },
    },
    {
      code: POLICY_FACT_CODES.runSourceSchedule,
      label: {
        zh: "这一轮由定时任务发起",
        en: "This run was started by a schedule",
        ja: "この実行はスケジュールで始まりました",
      },
    },
    {
      code: POLICY_FACT_CODES.runSourceExternalEvent,
      label: {
        zh: "这一轮由外部事件发起",
        en: "This run was started by an external event",
        ja: "この実行は外部のイベントで始まりました",
      },
    },
    {
      code: POLICY_FACT_CODES.contextExternalContent,
      label: {
        zh: "她看得到的内容里有外来内容",
        en: "Her context contains outside content",
        ja: "彼女が見ている内容に外部の内容が含まれています",
      },
    },
    {
      code: POLICY_FACT_CODES.ownerPresenceRequired,
      label: {
        zh: "要你本人在场",
        en: "Needs you in person",
        ja: "あなた本人の確認が必要です",
      },
    },
    {
      code: POLICY_FACT_CODES.standingRuleChange,
      label: {
        zh: "改的是长期规则",
        en: "Changes a standing rule",
        ja: "長期のルールを変更します",
      },
    },
    {
      code: POLICY_FACT_CODES.ownerIntentConfirmed,
      label: {
        zh: "你自己明说过要做这件事",
        en: "You said you wanted this done",
        ja: "あなた自身がこの操作を明確に求めました",
      },
    },
    {
      code: POLICY_FACT_CODES.himawariSideOnly,
      label: {
        zh: "只改 Himawari 自己这边的记录，能撤回",
        en: "Only changes Himawari's own records and can be undone",
        ja: "Himawari 自身の記録だけを変更し、取り消せます",
      },
    },
    {
      code: POLICY_FACT_CODES.outsideEffectUnknown,
      label: {
        zh: "可能会花钱、发给别人或改到外面的东西",
        en: "May spend money, send something to others or change something outside",
        ja: "お金を使う、他の人に送る、外部のものを変えるおそれがあります",
      },
    },
    {
      code: POLICY_FACT_CODES.outsideEffectNone,
      label: {
        zh: "不花钱、不发给别人，也不在外面留下东西",
        en: "Spends nothing, sends nothing to others and leaves nothing behind outside",
        ja: "お金を使わず、誰にも送らず、外部に何も残しません",
      },
    },
    {
      code: POLICY_FACT_CODES.signedInSite,
      label: {
        zh: "要用你登录着的网站",
        en: "Uses a site where you are signed in",
        ja: "ログイン中のサイトを使います",
      },
    },
    {
      code: POLICY_FACT_CODES.ownAppThings,
      label: {
        zh: "只改你自己放在应用里的东西，不删、不发给别人",
        en: "Only changes your own things in the app; deletes nothing and sends nothing",
        ja: "アプリにあるあなた自身のものだけを変更し、削除も送信もしません",
      },
    },
  ].map((definition) => Object.freeze({ ...definition, label: Object.freeze(definition.label) })),
);

const KNOWN_CODES: ReadonlySet<string> = new Set(POLICY_FACT_REGISTRY.map(({ code }) => code));

export function isPolicyFactCode(code: string): code is PolicyFactCode {
  return KNOWN_CODES.has(code);
}

export function assertPolicyFactCodes(facts: readonly Pick<DeterministicPolicyFact, "code">[]) {
  const codes = facts.map(({ code }) => code);
  const unknown = codes.find((code) => !KNOWN_CODES.has(code));
  const ordered = codes.every((code, index) => index === 0 || (codes[index - 1] ?? "") < code);
  if (unknown !== undefined || !ordered)
    throw new ApplicationPortError(
      PORT_ERROR_CODES.INVALID_OPERATION,
      "ActionIntent policy facts must be registered, unique and sorted by code",
      { code: unknown ?? "order" },
    );
}

export function runtimePolicyFacts(
  codes: readonly PolicyFactCode[],
): readonly DeterministicPolicyFact[] {
  return Object.freeze(
    [...new Set(codes)]
      .sort()
      .map((code) => Object.freeze({ code, minimumRisk: "LOW", source: "runtime" } as const)),
  );
}

export const RUN_SOURCE_FACT: Readonly<
  Record<"user_message" | "schedule" | "external_event", PolicyFactCode>
> = Object.freeze({
  user_message: POLICY_FACT_CODES.runSourceUserMessage,
  schedule: POLICY_FACT_CODES.runSourceSchedule,
  external_event: POLICY_FACT_CODES.runSourceExternalEvent,
});
