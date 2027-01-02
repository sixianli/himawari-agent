import type {
  ProactiveMailOutgoing,
  ProactiveMailOutgoingFile,
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
} from "@himawari-agent/application";
import { TOOL_MAIL_SEND } from "@himawari-agent/prompt-catalog";
import type { AskToConnectMail } from "./production-connect-asks.js";
import { OWN_MAILBOX_ACCOUNT } from "./production-own-mailbox.js";

export const MAIL_SEND_CAPABILITY_REF = "owner.mail.send";
const RECIPIENT_LIMIT = 10;
const ADDRESS_LIMIT = 320;
const SUBJECT_LIMIT = 300;
const BODY_LIMIT = 16_000;
const PREVIEW_LIMIT = 20_000;
export const MAIL_ATTACHMENT_LIMIT = 5;
export const MAIL_ATTACHMENT_TOTAL_BYTES = 3 * 1024 * 1024;
const ATTACHMENT_PATH_LIMIT = 512;
const THREAD_ID_LIMIT = 256;
const SEND_TIMEOUT_MS = 30_000;
const ADDRESS = /^[^\s<>"',;()\\@]+@[^\s<>"',;()\\@]+$/u;
const ARGUMENT_NAMES = [
  "to",
  "cc",
  "subject",
  "body",
  "threadId",
  "account",
  "attachments",
] as const;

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
      readonly undeliverable?: readonly string[];
    }
  | {
      readonly kind: "not_connected" | "unsupported" | "needs_permission" | "failed";
    }
  | { readonly kind: "unknown_account"; readonly available: readonly string[] }
  | MailNotSendable;

export type MailNotSendable =
  | {
      readonly kind:
        | "sending_off"
        | "mailbox_off"
        | "not_sent"
        | "allowance_unknown"
        | "maybe_sent";
    }
  | { readonly kind: "allowance_used"; readonly free: number; readonly again: string }
  | { readonly kind: "mail_too_large"; readonly maximumBytes: number };

export type MailSenderAccount =
  | { readonly kind: "account"; readonly email: string; readonly isDefault: boolean }
  | { readonly kind: "not_connected" }
  | { readonly kind: "unknown_account"; readonly available: readonly string[] };

export type MailAttachmentResolution =
  | { readonly kind: "files"; readonly files: readonly ProactiveMailOutgoingFile[] }
  | { readonly kind: "not_found"; readonly paths: readonly string[] }
  | { readonly kind: "too_large"; readonly maximumBytes: number };

export interface MailAttachmentFiles {
  resolve(input: {
    readonly runId: string;
    readonly threadId: string | null;
    readonly paths: readonly string[];
  }): Promise<MailAttachmentResolution>;
}

export interface MailSender {
  senderAccount(account?: string, threadId?: string | null): Promise<MailSenderAccount>;
  prepareMail?(
    mail: ProactiveMailOutgoing,
    signal: AbortSignal,
    account: string,
  ): Promise<{ readonly kind: "ready"; readonly mail: ProactiveMailOutgoing } | MailNotSendable>;
  sendMail(
    mail: ProactiveMailOutgoing,
    signal: AbortSignal,
    account?: string,
  ): Promise<MailSendOutcome>;
}

export interface MailSendAccess {
  readonly mail: ProactiveMailOutgoing;
  readonly account: string;
  readonly onlyToOwner: boolean;
}

export interface MailSendHooks {
  readonly connect?: AskToConnectMail;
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
        attachments: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: ATTACHMENT_PATH_LIMIT },
          maxItems: MAIL_ATTACHMENT_LIMIT,
        },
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

function fileSize(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function mailPreviewText(
  mail: Pick<ProactiveMailOutgoing, "to" | "cc" | "subject" | "body" | "attachments">,
  from?: string,
): string {
  const files = mail.attachments ?? [];
  return [
    ...(from === undefined ? [] : [`发件账号：${from}`]),
    `收件人：${mail.to.join("、")}`,
    ...(mail.cc.length > 0 ? [`抄送：${mail.cc.join("、")}`] : []),
    `主题：${mail.subject}`,
    ...(files.length > 0
      ? [
          `附件：${files.map((file) => `${file.name}（${fileSize(file.bytes.byteLength)}）`).join("、")}`,
        ]
      : []),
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
  if (address === OWN_MAILBOX_ACCOUNT) return address;
  if (address.length > ADDRESS_LIMIT || !ADDRESS.test(address)) throw new MailSendInputError();
  return address;
}

export function parseMailSendAttachments(
  args: Readonly<Record<string, unknown>>,
): readonly string[] {
  const value = args["attachments"];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAIL_ATTACHMENT_LIMIT) throw new MailSendInputError();
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") throw new MailSendInputError();
    const path = entry.trim();
    if (path.length === 0 || path.length > ATTACHMENT_PATH_LIMIT || /[\r\n]/u.test(path))
      throw new MailSendInputError();
    seen.add(path);
  }
  return [...seen];
}

export function goesOnlyTo(
  owned: readonly string[],
  mail: Pick<ProactiveMailOutgoing, "to" | "cc">,
): boolean {
  const mine = new Set(owned.map((address) => address.toLowerCase()));
  return [...mail.to, ...mail.cc].every((address) => mine.has(address.toLowerCase()));
}

function notSent(
  outcome: Exclude<MailSendOutcome, { readonly kind: "sent" | "unknown_account" }>,
): Record<string, unknown> {
  const { kind, ...details } = outcome;
  return { status: kind, ...details };
}

export class ProductionMailSend {
  readonly #sender: () => MailSender | undefined;
  readonly #files: MailAttachmentFiles | undefined;
  readonly #ownerAddresses: () => Promise<readonly string[]>;

  constructor(
    sender: () => MailSender | undefined,
    files?: MailAttachmentFiles,
    ownerAddresses: () => Promise<readonly string[]> = async () => [],
  ) {
    this.#sender = sender;
    this.#files = files;
    this.#ownerAddresses = ownerAddresses;
  }

  async run(
    invocation: RuntimeToolInvocation,
    hooks: MailSendHooks,
  ): Promise<Record<string, unknown>> {
    const result = await this.#run(invocation, hooks);
    const { status } = result;
    if (!hooks.connect || (status !== "not_connected" && status !== "needs_permission"))
      return result;
    const { to, subject } = parseMailSend(invocation.arguments);
    return {
      ...result,
      note: await hooks.connect(status, { kind: "send_mail", to: to.join("、"), subject }),
    };
  }

  async #run(
    invocation: RuntimeToolInvocation,
    hooks: MailSendHooks,
  ): Promise<Record<string, unknown>> {
    const parsed = parseMailSend(invocation.arguments);
    const paths = parseMailSendAttachments(invocation.arguments);
    const requested = parseMailSendAccount(invocation.arguments);
    const sender = this.#sender();
    if (!sender) return { status: "unsupported" };
    const from = await sender.senderAccount(requested, parsed.threadId);
    if (from.kind === "unknown_account")
      return { status: "unknown_account", accounts: from.available };
    if (from.kind !== "account") return { status: from.kind };
    let mail = parsed;
    if (paths.length > 0) {
      if (!this.#files) return { status: "attachments_unsupported" };
      const found = await this.#files.resolve({
        runId: invocation.runId,
        threadId: invocation.context?.threadId ?? null,
        paths,
      });
      if (found.kind === "not_found") return { status: "attachment_not_found", paths: found.paths };
      if (found.kind === "too_large")
        return { status: "attachment_too_large", maximumBytes: found.maximumBytes };
      mail = { ...parsed, attachments: found.files };
      if ([...mailPreviewText(mail, "x".repeat(ADDRESS_LIMIT))].length > PREVIEW_LIMIT)
        throw new MailSendInputError();
    }
    const ready = await sender.prepareMail?.(
      mail,
      AbortSignal.timeout(SEND_TIMEOUT_MS),
      from.email,
    );
    if (ready && ready.kind !== "ready") return notSent(ready);
    if (ready) mail = ready.mail;
    await hooks.authorize({
      mail,
      account: from.email,
      onlyToOwner: goesOnlyTo(await this.#ownerAddresses(), mail),
    });
    const sent = await sender.sendMail(mail, AbortSignal.timeout(SEND_TIMEOUT_MS), from.email);
    if (sent.kind === "unknown_account")
      return { status: "unknown_account", accounts: sent.available };
    if (sent.kind !== "sent") return notSent(sent);
    return {
      status: "sent",
      messageId: sent.messageId,
      threadId: sent.threadId,
      from: sent.account,
      to: mail.to,
      subject: mail.subject,
      ...(sent.undeliverable && sent.undeliverable.length > 0
        ? { undeliverable: sent.undeliverable }
        : {}),
      ...(paths.length > 0 ? { attachments: mail.attachments?.map((file) => file.name) } : {}),
    };
  }
}
