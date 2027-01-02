import {
  APPROVAL_ACCESS_TARGET,
  type ApprovalDisplayInput,
  approvalBodyPreview,
  type DeviceAccessState,
} from "@himawari-agent/application";
import {
  APPROVAL_DISPLAY_BODY_MAX_CHARACTERS,
  APPROVAL_DISPLAY_TITLE_MAX_CHARACTERS,
} from "@himawari-agent/gateway-contracts";
import {
  renderPrompt,
  TOOL_RESULT_CONNECT_DECLINED,
  TOOL_RESULT_CONNECT_OLD_APP,
  TOOL_RESULT_CONNECT_STILL_MISSING,
  TOOL_RESULT_CONNECT_UNASKED,
} from "@himawari-agent/prompt-catalog";
import type { OwnerScopeIntentExtras } from "./owner-scope-authorization.js";
import type { DeviceActionApprovalLocale } from "./production-device-action-authorization.js";

const APP_ACCESS_PREFIX = "app:";
const SIGN_IN_PAGE_OF_GMAIL = "Google";
const GMAIL_ACCESS = "mail:gmail";
const GMAIL_SEND_ACCESS = "mail:gmail.send";

export type ConnectStance = "may_ask" | "own_idea" | "old_app";
export type ConnectAnswer = "agreed" | "declined" | "own_idea" | "old_app";
export type AskToConnectMail = (
  status: "not_connected" | "needs_permission",
  use: ThingToConnect["use"],
) => Promise<string>;
export type AskToConnect = (thing: ThingToConnect) => Promise<ConnectAnswer>;

const ANSWER_NOTES = Object.freeze({
  agreed: TOOL_RESULT_CONNECT_STILL_MISSING,
  declined: TOOL_RESULT_CONNECT_DECLINED,
  own_idea: TOOL_RESULT_CONNECT_UNASKED,
  old_app: TOOL_RESULT_CONNECT_OLD_APP,
});

export function connectNote(answer: ConnectAnswer, title: string): string {
  return renderPrompt(ANSWER_NOTES[answer], { name: title });
}

export interface ThingToConnect {
  readonly access: string;
  readonly title: string;
  readonly signInPage: string;
  readonly missing: "never" | "expired" | "sending";
  readonly use: { readonly kind: "carry_on" | "read_mail" } | SendingUse;
}

interface SendingUse {
  readonly kind: "send_mail";
  readonly to: string;
  readonly subject: string;
}

export function appToConnect(
  app: { readonly name: string; readonly title: string },
  missing: "never" | "expired",
): ThingToConnect {
  return {
    access: `${APP_ACCESS_PREFIX}${app.name}`,
    title: app.title,
    signInPage: app.title,
    missing,
    use: { kind: "carry_on" },
  };
}

function gmailToConnect(
  missing: ThingToConnect["missing"],
  use: ThingToConnect["use"],
): ThingToConnect {
  return {
    access: missing === "sending" ? GMAIL_SEND_ACCESS : GMAIL_ACCESS,
    title: "Gmail",
    signInPage: SIGN_IN_PAGE_OF_GMAIL,
    missing,
    use,
  };
}

interface Wording {
  readonly titles: Readonly<Record<ThingToConnect["missing"], (title: string) => string>>;
  readonly carryOn: string;
  readonly readMail: string;
  readonly sendMail: (use: SendingUse) => string;
  readonly signIn: (page: string) => string;
  readonly confirm: (title: string) => string;
  readonly decline: string;
}

const WORDING: Readonly<Record<DeviceActionApprovalLocale, Wording>> = Object.freeze({
  "zh-CN": {
    titles: {
      never: (title: string) => `要先连接 ${title}`,
      expired: (title: string) => `要重新登录 ${title}`,
      sending: (title: string) => `要你允许用 ${title} 发信`,
    },
    carryOn: "连好以后接着做刚才那件事。",
    readMail: "用来：看你的邮件。",
    sendMail: ({ to, subject }: SendingUse) => `用来发：给 ${to} 的信“${subject}”。`,
    signIn: (page: string) => `登录在 ${page} 自己的页面上做。`,
    confirm: (title: string) => `连接 ${title}`,
    decline: "先不给",
  },
  en: {
    titles: {
      never: (title: string) => `${title} needs to be connected first`,
      expired: (title: string) => `${title} needs you to sign in again`,
      sending: (title: string) => `Sending from ${title} needs your permission`,
    },
    carryOn: "Once it is connected, this carries on by itself. ",
    readMail: "Used to: look at your mail. ",
    sendMail: ({ to, subject }: SendingUse) => `Used to send: “${subject}” to ${to}. `,
    signIn: (page: string) => `You sign in on ${page}’s own page.`,
    confirm: (title: string) => `Connect ${title}`,
    decline: "Not now",
  },
  ja: {
    titles: {
      never: (title: string) => `先に ${title} をつなぐ必要があります`,
      expired: (title: string) => `${title} にもう一度ログインが必要です`,
      sending: (title: string) => `${title} からの送信に許可が必要です`,
    },
    carryOn: "つながったら、さっきの続きをします。",
    readMail: "使いみち：メールを見る。",
    sendMail: ({ to, subject }: SendingUse) => `送るもの：${to} への「${subject}」。`,
    signIn: (page: string) => `ログインは ${page} のページで行います。`,
    confirm: (title: string) => `${title} をつなぐ`,
    decline: "今はしない",
  },
});

function purpose(wording: Wording, thing: ThingToConnect): string {
  if (thing.use.kind === "send_mail") return wording.sendMail(thing.use);
  return thing.use.kind === "read_mail" ? wording.readMail : wording.carryOn;
}

export function connectDisplay(
  locale: DeviceActionApprovalLocale,
  thing: ThingToConnect,
): ApprovalDisplayInput {
  const wording = WORDING[locale];
  return {
    displayTitle:
      approvalBodyPreview(
        wording.titles[thing.missing](thing.title),
        APPROVAL_DISPLAY_TITLE_MAX_CHARACTERS - 1,
      ) ?? null,
    bodyPreview: approvalBodyPreview(
      `${purpose(wording, thing)}${wording.signIn(thing.signInPage)}`,
      APPROVAL_DISPLAY_BODY_MAX_CHARACTERS - 1,
    ),
    origin: null,
    accessAsk: { access: thing.access, deviceId: null, deviceName: "" },
    card: {
      rows: [],
      warnings: [],
      fields: [],
      confirm: wording.confirm(thing.title),
      decline: wording.decline,
    },
  };
}

export interface ProductionConnectAsksOptions {
  readonly wanted: (runId: string) => Promise<boolean>;
  readonly devices: () => Promise<
    readonly { readonly access?: readonly DeviceAccessState[] | null }[]
  >;
  readonly locale: () => Promise<DeviceActionApprovalLocale>;
  readonly gmailStatus: () => Promise<"connected" | "disconnected" | "needs_reconnect" | undefined>;
}

export class ProductionConnectAsks {
  readonly #options: ProductionConnectAsksOptions;

  constructor(options: ProductionConnectAsksOptions) {
    this.#options = options;
  }

  async stance(runId: string): Promise<ConnectStance> {
    if (!(await this.#options.wanted(runId))) return "own_idea";
    const devices = await this.#options.devices();
    return devices.some(({ access }) => Array.isArray(access)) ? "may_ask" : "old_app";
  }

  async gmail(
    status: Parameters<AskToConnectMail>[0],
    use: ThingToConnect["use"],
  ): Promise<ThingToConnect> {
    if (status === "needs_permission") return gmailToConnect("sending", use);
    const expired = (await this.#options.gmailStatus()) === "needs_reconnect";
    return gmailToConnect(expired ? "expired" : "never", use);
  }

  card(thing: ThingToConnect): OwnerScopeIntentExtras {
    return {
      step: `connect:${thing.access}`,
      alwaysAsk: true,
      targets: [{ type: APPROVAL_ACCESS_TARGET, ref: thing.access }],
      display: async () => connectDisplay(await this.#options.locale(), thing),
    };
  }
}
