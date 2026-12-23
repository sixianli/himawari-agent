import type {
  ClockPort,
  MailAllowance,
  OwnerPreferenceLocale,
  ProactiveMailOutgoing,
} from "@himawari-agent/application";
import {
  buildMailMime,
  type OracleMail,
  type OracleMailOutcome,
} from "@himawari-agent/platform-node";
import type { MailNotSendable, MailSender, MailSendOutcome } from "./production-mail-send.js";
import {
  isOwnMailId,
  OWN_MAIL_ID_PREFIX,
  type OwnMailToAnswer,
  type ProductionOwnMailbox,
} from "./production-own-mailbox.js";

export const OWN_MAIL_NAME = "Himawari";
const UNDELIVERED_WINDOW_MS = 3 * 24 * 60 * 60_000;
const UNDELIVERED_CHECK_MS = 15 * 60_000;

type Scope = Pick<Parameters<MailAllowance["reserve"]>[0], "ownerId" | "agentId">;

export interface ProductionOwnMailSendingOptions {
  readonly scope: Scope;
  readonly name: string;
  readonly mailbox: ProductionOwnMailbox;
  readonly allowance: Pick<MailAllowance, "refusal" | "reserve" | "release">;
  readonly service: (() => Promise<OracleMail>) | undefined;
  readonly ownerName: () => Promise<string | null>;
  readonly clock: ClockPort;
  readonly newId: () => string;
  readonly onFailure?: (step: "send" | "keep_sent" | "undelivered", error: unknown) => void;
}

export interface OwnMailSignature {
  readonly onBehalfOf: string | null;
  readonly line: string;
}

export class OwnMailRefused extends Error {
  readonly code: string;

  constructor(outcome: Extract<OracleMailOutcome, { readonly kind: "refused" }>) {
    super(`OWN_MAIL_REFUSED ${outcome.status} ${outcome.code}`);
    this.name = "OwnMailRefused";
    this.code = `OWN_MAIL_REFUSED_${outcome.status}`;
  }
}

function writtenIn(body: string): OwnerPreferenceLocale {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(body)) return "ja";
  return /\p{Script=Han}/u.test(body) ? "zh-CN" : "en";
}

function lastLine(language: OwnerPreferenceLocale, onBehalfOf: string | null): string {
  switch (language) {
    case "ja":
      return onBehalfOf === null
        ? "このメールは AI が利用者に代わって送っています。"
        : `私は AI です。${onBehalfOf} の代わりにご連絡しています。`;
    case "zh-CN":
      return onBehalfOf === null ? "我是 AI，替我的用户办事。" : `我是 AI，替${onBehalfOf}办事。`;
    case "en":
      return onBehalfOf === null
        ? "I am an AI writing on behalf of my user."
        : `I am an AI writing on behalf of ${onBehalfOf}.`;
  }
}

export class ProductionOwnMailSending implements MailSender {
  readonly #options: ProductionOwnMailSendingOptions;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: ProductionOwnMailSendingOptions) {
    this.#options = options;
  }

  get address(): string {
    return this.#options.mailbox.address;
  }

  owns(account: string): boolean {
    return this.#options.mailbox.owns(account);
  }

  async senderAccount() {
    return { kind: "account" as const, email: this.address, isDefault: false };
  }

  async #onBehalfOf(): Promise<string | null> {
    const { mailbox, ownerName } = this.#options;
    return (await mailbox.onBehalfOf()) ?? (await ownerName());
  }

  async signature(language: OwnerPreferenceLocale): Promise<OwnMailSignature | null> {
    if (!this.#options.service) return null;
    const onBehalfOf = await this.#onBehalfOf();
    return { onBehalfOf, line: lastLine(language, onBehalfOf) };
  }

  async #onlyToOwner(mail: ProactiveMailOutgoing): Promise<boolean> {
    const owned = new Set(
      (await this.#options.mailbox.ownerAddresses()).map((address) => address.toLowerCase()),
    );
    return [...mail.to, ...mail.cc].every((address) => owned.has(address.toLowerCase()));
  }

  async #refusal(
    mail: ProactiveMailOutgoing,
    bytes: number,
    service: OracleMail,
    signal: AbortSignal,
  ): Promise<MailNotSendable | undefined> {
    const maximumBytes = await service.maximumBytes(signal);
    if (bytes > maximumBytes) return { kind: "mail_too_large", maximumBytes };
    return this.#allowanceRefusal(
      await this.#options.allowance.refusal({
        recipients: mail.to.length + mail.cc.length,
        bytes,
        signal,
      }),
    );
  }

  #allowanceRefusal(
    refusal: Awaited<ReturnType<MailAllowance["refusal"]>>,
  ): MailNotSendable | undefined {
    if (!refusal) return undefined;
    return refusal.kind === "price_unknown"
      ? { kind: "allowance_unknown" }
      : { kind: "allowance_used", free: refusal.free, again: refusal.again };
  }

  #compose(mail: ProactiveMailOutgoing, answered: OwnMailToAnswer | undefined) {
    const { name, mailbox, clock, newId } = this.#options;
    const messageId = `<${newId()}@${mailbox.domain}>`;
    const references = answered
      ? [...answered.earlier, ...(answered.messageId ? [answered.messageId] : [])]
      : [];
    const mime = buildMailMime(
      mail,
      answered?.messageId
        ? { inReplyTo: answered.messageId, references: references.join("\r\n ") }
        : null,
      {
        name,
        address: this.address,
        replyTo: answered && answered.address !== this.address ? answered.address : null,
        date: clock.now(),
        messageId,
      },
    );
    return { mime, messageId, references, bytes: Buffer.byteLength(mime) };
  }

  async checkUndelivered(signal: AbortSignal): Promise<void> {
    const { mailbox, clock, service, onFailure } = this.#options;
    if (!service) return;
    try {
      const since = new Date(Date.parse(clock.now()) - UNDELIVERED_WINDOW_MS).toISOString();
      const sent = await mailbox.sentSince(since);
      if (sent.length === 0) return;
      const returned = await (await service()).undeliverableSince(since, signal);
      for (const { address, reason, at } of returned) {
        const mail = sent.find(
          ({ sentAt, recipients }) =>
            recipients.includes(address) && Date.parse(sentAt) <= Date.parse(at),
        );
        if (mail) await mailbox.keepUndelivered({ sent: mail, address, reason, at });
      }
    } catch (error) {
      onFailure?.("undelivered", error);
    }
  }

  start(): void {
    if (this.#timer || !this.#options.service) return;
    this.#timer = setInterval(
      () => void this.checkUndelivered(AbortSignal.timeout(UNDELIVERED_CHECK_MS)),
      UNDELIVERED_CHECK_MS,
    );
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  async #answered(mail: ProactiveMailOutgoing): Promise<OwnMailToAnswer | undefined> {
    return mail.threadId !== null && isOwnMailId(mail.threadId)
      ? this.#options.mailbox.toAnswer(mail.threadId)
      : undefined;
  }

  async prepareMail(mail: ProactiveMailOutgoing, signal: AbortSignal) {
    try {
      return await this.#prepare(mail, signal);
    } catch (error) {
      this.#options.onFailure?.("send", error);
      return { kind: "not_sent" as const };
    }
  }

  async #prepare(mail: ProactiveMailOutgoing, signal: AbortSignal) {
    const { mailbox, service } = this.#options;
    if (!service) return { kind: "sending_off" as const };
    if (await mailbox.paused()) return { kind: "mailbox_off" as const };
    const ready = (await this.#onlyToOwner(mail))
      ? mail
      : {
          ...mail,
          body: `${mail.body.trimEnd()}\n\n${lastLine(writtenIn(mail.body), await this.#onBehalfOf())}`,
        };
    const { bytes } = this.#compose(ready, await this.#answered(mail));
    return (
      (await this.#refusal(ready, bytes, await service(), signal)) ?? {
        kind: "ready" as const,
        mail: ready,
      }
    );
  }

  async sendMail(mail: ProactiveMailOutgoing, signal: AbortSignal): Promise<MailSendOutcome> {
    const { scope, mailbox, allowance, newId, onFailure } = this.#options;
    if (!this.#options.service) return { kind: "sending_off" };
    if (await mailbox.paused()) return { kind: "mailbox_off" };
    const service = await this.#options.service();
    const { mime, messageId, references, bytes } = this.#compose(mail, await this.#answered(mail));
    const refused = await this.#refusal(mail, bytes, service, signal);
    if (refused) return refused;
    const id = `${OWN_MAIL_ID_PREFIX}${newId()}`;
    const recipients = [...mail.to, ...mail.cc];
    const reserved = await allowance.reserve({
      ...scope,
      id,
      recipients: recipients.length,
      bytes,
      signal,
    });
    if (reserved.kind !== "reserved")
      return this.#allowanceRefusal(reserved) ?? { kind: "allowance_unknown" };
    const outcome = await service.submit({ sender: this.address, recipients, mime, signal });
    if (outcome.kind === "refused") {
      await allowance.release(id);
      onFailure?.("send", new OwnMailRefused(outcome));
      return { kind: "not_sent" };
    }
    if (outcome.kind === "unknown") return { kind: "maybe_sent" };
    let conversation = id;
    try {
      conversation = (
        await mailbox.keepSent({
          id,
          mail,
          messageId:
            outcome.messageId === null
              ? messageId
              : `<${outcome.messageId.replace(/[<>\s]/gu, "")}>`,
          answers: references,
          bytes,
        })
      ).conversation;
    } catch (error) {
      onFailure?.("keep_sent", error);
    }
    return {
      kind: "sent",
      messageId: id,
      threadId: conversation,
      account: this.address,
      undeliverable: outcome.undeliverable,
    };
  }
}
