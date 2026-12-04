import type {
  ProactiveMailOutgoing,
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
} from "@himawari-agent/application";
import { TOOL_MAIL_SEND } from "@himawari-agent/prompt-catalog";

export const MAIL_SEND_CAPABILITY_REF = "owner.mail.send";
const RECIPIENT_LIMIT = 10;
const ADDRESS_LIMIT = 320;
const SUBJECT_LIMIT = 300;
const BODY_LIMIT = 1_800;
const PREVIEW_LIMIT = 2_000;
const THREAD_ID_LIMIT = 256;
const SEND_TIMEOUT_MS = 30_000;
const ADDRESS = /^[^\s<>"',;()\\@]+@[^\s<>"',;()\\@]+$/u;
const ARGUMENT_NAMES = ["to", "cc", "subject", "body", "threadId", "account"] as const;

export class MailSendInputError extends Error {
  readonly code = "MAIL_SEND_INPUT_INVALID";

  constructor() {
    super("MAIL_SEND_INPUT_INVALID");
    this.name = "MailSendInputError";
  }
}

export type MailSendOutcome =
  | {
      readonly kind: "sent";
      readonly messageId: string;
      readonly threadId: string;
      readonly account: string;
    }
  | {
      readonly kind: "not_connected" | "unsupported" | "needs_permission" | "failed";
    }
  | { readonly kind: "unknown_account"; readonly available: readonly string[] };

export type MailSenderAccount =
  | { readonly kind: "account"; readonly email: string; readonly isDefault: boolean }
  | { readonly kind: "not_connected" }
  | { readonly kind: "unknown_account"; readonly available: readonly string[] };

export interface MailSender {
  senderAccount(account?: string): Promise<MailSenderAccount>;
  sendMail(
    mail: ProactiveMailOutgoing,
    signal: AbortSignal,
    account?: string,
  ): Promise<MailSendOutcome>;
}

export interface MailSendAccess {
  readonly mail: ProactiveMailOutgoing;
  readonly account: string;
}

export interface MailSendHooks {
  readonly authorize: (access: MailSendAccess) => Promise<void>;
}

export function mailSendDescriptor(): RuntimeToolDescriptor {
  const addresses = {
    type: "array",
    items: { type: "string", minLength: 3, maxLength: ADDRESS_LIMIT },
    maxItems: RECIPIENT_LIMIT,
  } as const;
  return {
    name: "mail_send",
    capabilityRef: MAIL_SEND_CAPABILITY_REF,
    capabilityHandleRef: null,
    description: TOOL_MAIL_SEND.text,
    parameters: {
      type: "object",
      properties: {
        to: { ...addresses, minItems: 1 },
        cc: addresses,
        subject: { type: "string", minLength: 1, maxLength: SUBJECT_LIMIT },
        body: { type: "string", minLength: 1, maxLength: BODY_LIMIT },
        threadId: { type: "string", minLength: 1, maxLength: THREAD_ID_LIMIT },
        account: { type: "string", minLength: 3, maxLength: ADDRESS_LIMIT },
      },
      required: ["to", "subject", "body"],
      additionalProperties: false,
    },
  };
}

function addressList(value: unknown, required: boolean): readonly string[] {
  if (value === undefined && !required) return [];
  if (!Array.isArray(value) || value.length > RECIPIENT_LIMIT || (required && value.length === 0))
    throw new MailSendInputError();
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") throw new MailSendInputError();
    const address = entry.trim();
    if (address.length > ADDRESS_LIMIT || !ADDRESS.test(address)) throw new MailSendInputError();
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(address);
  }
  return kept;
}

export function mailPreviewText(
  mail: Pick<ProactiveMailOutgoing, "to" | "cc" | "subject" | "body">,
  from?: string,
): string {
  return [
    ...(from === undefined ? [] : [`发件账号：${from}`]),
    `收件人：${mail.to.join("、")}`,
    ...(mail.cc.length > 0 ? [`抄送：${mail.cc.join("、")}`] : []),
    `主题：${mail.subject}`,
    "",
    mail.body,
  ].join("\n");
}

export function parseMailSend(args: Readonly<Record<string, unknown>>): ProactiveMailOutgoing {
  for (const name of Object.keys(args))
    if (!(ARGUMENT_NAMES as readonly string[]).includes(name)) throw new MailSendInputError();
  const to = addressList(args["to"], true);
  const toKeys = new Set(to.map((address) => address.toLowerCase()));
  const cc = addressList(args["cc"], false).filter((address) => !toKeys.has(address.toLowerCase()));
  const subject = args["subject"];
  const body = args["body"];
  const threadId = args["threadId"];
  if (
    typeof subject !== "string" ||
    subject.trim().length === 0 ||
    subject.length > SUBJECT_LIMIT ||
    /[\r\n]/u.test(subject)
  )
    throw new MailSendInputError();
  if (typeof body !== "string" || body.trim().length === 0 || body.length > BODY_LIMIT)
    throw new MailSendInputError();
  if (
    threadId !== undefined &&
    (typeof threadId !== "string" ||
      threadId.trim().length === 0 ||
      threadId.length > THREAD_ID_LIMIT)
  )
    throw new MailSendInputError();
  const mail = {
    to,
    cc,
    subject: subject.trim(),
    body,
    threadId: typeof threadId === "string" ? threadId.trim() : null,
  };
  if ([...mailPreviewText(mail, "x".repeat(ADDRESS_LIMIT))].length > PREVIEW_LIMIT)
    throw new MailSendInputError();
  return mail;
}

export function parseMailSendAccount(args: Readonly<Record<string, unknown>>): string | undefined {
  const account = args["account"];
  if (account === undefined) return undefined;
  if (typeof account !== "string") throw new MailSendInputError();
  const address = account.trim();
  if (address.length > ADDRESS_LIMIT || !ADDRESS.test(address)) throw new MailSendInputError();
  return address;
}

export class ProductionMailSend {
  readonly #sender: () => MailSender | undefined;

  constructor(sender: () => MailSender | undefined) {
    this.#sender = sender;
  }

  async run(
    invocation: RuntimeToolInvocation,
    hooks: MailSendHooks,
  ): Promise<Record<string, unknown>> {
    const mail = parseMailSend(invocation.arguments);
    const requested = parseMailSendAccount(invocation.arguments);
    const sender = this.#sender();
    if (!sender) return { status: "unsupported" };
    const from = await sender.senderAccount(requested);
    if (from.kind === "unknown_account")
      return { status: "unknown_account", accounts: from.available };
    if (from.kind !== "account") return { status: from.kind };
    await hooks.authorize({ mail, account: from.email });
    const sent = await sender.sendMail(mail, AbortSignal.timeout(SEND_TIMEOUT_MS), from.email);
    if (sent.kind === "unknown_account")
      return { status: "unknown_account", accounts: sent.available };
    if (sent.kind !== "sent") return { status: sent.kind };
    return {
      status: "sent",
      messageId: sent.messageId,
      threadId: sent.threadId,
      from: sent.account,
      to: mail.to,
      subject: mail.subject,
    };
  }
}
