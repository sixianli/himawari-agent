import { createHash } from "node:crypto";
import {
  type ClockPort,
  type OwnerTimeZoneReader,
  type OwnMail,
  type OwnMailAddress,
  type OwnMailboxStorePort,
  type OwnMailRead,
  type OwnMailSender,
  ownerLocalTimestamp,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ProactiveMailOutgoing,
  windowMailBody,
} from "@himawari-agent/application";
import { hideMailLinks, parseRawMail, type RawMail } from "@himawari-agent/platform-node";
import { OWN_MAIL_FROM_STRANGER_NOTE } from "@himawari-agent/prompt-catalog";
import { hideMailCodes } from "@himawari-agent/sensitive-capture";
import type { OwnMailAttachment, OwnMailFilePlacer } from "./own-mail-files.js";
import { matchesMailQuery } from "./own-mail-query.js";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";
import {
  MAIL_LIMIT,
  type MailRecord,
  type MailSearch,
  type MailThreadRead,
  type MailThreadReader,
} from "./production-mail-read.js";

export const OWN_MAILBOX_ACCOUNT = "himawari";
export const OWN_MAIL_ID_PREFIX = "own-mail:";
export const OWN_MAIL_EVENT_KIND = "own_mail";
export const OWN_MAIL_OWNER_EVENT_KIND = "own_mail_owner";
const OWNER_MAIL_OPENED_VERSION = "opened";
const CONTENT_TYPE = "application/vnd.himawari.own-mail+json";
const FILE_CONTENT_TYPE = "application/octet-stream";
const SNIPPET_LIMIT = 200;
const STORED_TEXT_LIMIT = 200_000;
const CONVERSATION_LIMIT = 200;
const SEARCH_BATCH = 100;
const UNTOLD_BATCH = 100;
const REGISTRATION_OPEN_MS = 24 * 60 * 60 * 1000;
const ADDRESS_ATTEMPTS = 5;
const SENT_LIMIT = 1000;
const UNDELIVERED_FROM = "发信服务";

type Scope = Parameters<OwnMailboxStorePort["listAddresses"]>[0];

export interface StoredFile {
  readonly filename: string;
  readonly mimeType: string;
  readonly size: number;
}

export interface StoredMail {
  readonly from: string;
  readonly fromAddress: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly subject: string;
  readonly text: string | null;
  readonly truncated: boolean;
  readonly messageId: string | null;
  readonly files: readonly StoredFile[];
}

export interface OwnMailFileContent {
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface OwnMailSent {
  readonly sentAt: string;
  readonly messageId: string | null;
  readonly subject: string;
  readonly recipients: readonly string[];
}

export type OwnMailSiteSecret =
  | { readonly kind: "found"; readonly value: string }
  | {
      readonly kind:
        | "not_there"
        | "another_site"
        | "not_registering"
        | "before_registration"
        | "address_closed";
    };

export type OwnMailRegistrationAddress =
  | { readonly kind: "ready"; readonly address: string }
  | { readonly kind: "address_closed" | "mailbox_off" };

export interface OwnMailToAnswer {
  readonly conversation: string;
  readonly address: string;
  readonly messageId: string | null;
  readonly earlier: readonly string[];
}

export interface OwnMailShown {
  readonly id: string;
  readonly sender: OwnMailSender;
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly receivedAt: string;
  readonly text: string | null;
  readonly complete: boolean;
  readonly files: readonly { readonly filename: string; readonly size: number }[];
}

export type OwnMailAcceptance =
  | "stored"
  | "duplicate"
  | "unknown_address"
  | "closed"
  | "paused"
  | "unreadable";

export interface ProductionOwnMailboxOptions {
  readonly scope: Scope;
  readonly address: { readonly name: string; readonly domain: string };
  readonly store: OwnMailboxStorePort;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly newId: () => string;
  readonly randomName: () => string;
  readonly timeZone: OwnerTimeZoneReader;
  readonly ownerAddresses: () => Promise<readonly string[]>;
  readonly retired?: (address: string) => boolean;
  readonly placeFiles?: OwnMailFilePlacer;
  readonly onFailure?: (step: "tell_inbox" | "parse" | "accept", error: unknown) => void;
}

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function shownSender(from: RawMail["from"]): string {
  if (!from) return "";
  return from.name.length > 0 ? `${from.name} <${from.address}>` : from.address;
}

function undeliveredText(input: { readonly address: string; readonly reason: string }): string {
  const why =
    input.reason === "HARDBOUNCE"
      ? "对方的邮件服务器说这个地址收不了信"
      : input.reason === "COMPLAINT"
        ? "收件人把信标成了垃圾邮件"
        : `发信服务没能送到（${input.reason}）`;
  return `写给 ${input.address} 的信没送到：${why}。以后写给这个地址的信，发信服务也不会再送。`;
}

function hidden(mail: OwnMail, content: StoredMail | undefined) {
  const which = mail.site === null ? "secrets" : "all";
  const from = hideMailLinks(content?.from ?? "", which).text;
  const subject = hideMailLinks(content?.subject ?? "", which).text;
  const { text, links } = hideMailLinks(content?.text ?? "", which);
  const { parts, codes } =
    mail.site === null ? { parts: [subject, text], codes: [] } : hideMailCodes([subject, text]);
  return {
    from,
    subject: parts[0] ?? "",
    text: content?.text ? (parts[1] ?? null) : null,
    links,
    codes,
  };
}

export function isOwnMailId(id: string): boolean {
  return id.startsWith(OWN_MAIL_ID_PREFIX);
}

export class ProductionOwnMailbox implements MailThreadReader {
  readonly #options: ProductionOwnMailboxOptions;
  readonly #siteAddresses = new Map<string, Promise<string>>();
  #inbox: Pick<ProductionInbox, "submit"> | undefined;

  constructor(options: ProductionOwnMailboxOptions) {
    this.#options = options;
  }

  get address(): string {
    const { name, domain } = this.#options.address;
    return `${name}@${domain}`.toLowerCase();
  }

  get domain(): string {
    return this.#options.address.domain.toLowerCase();
  }

  ownerAddresses(): Promise<readonly string[]> {
    return this.#options.ownerAddresses();
  }

  owns(account: string): boolean {
    const wanted = account.trim().toLowerCase();
    return wanted === OWN_MAILBOX_ACCOUNT || wanted === this.address;
  }

  async prepare(): Promise<void> {
    const { store, scope, clock, retired } = this.#options;
    if (retired?.(this.address)) throw new Error("OWN_MAILBOX_ADDRESS_RETIRED");
    const outcome = await store.addAddress({
      ...scope,
      address: this.address,
      site: null,
      now: clock.now(),
    });
    if (outcome === "taken") throw new Error("OWN_MAILBOX_ADDRESS_TAKEN");
  }

  reportFailure(error: unknown): void {
    this.#options.onFailure?.("accept", error);
  }

  registerSources(sources: InboxSourceRegistry): void {
    sources.register({
      kind: OWN_MAIL_OWNER_EVENT_KIND,
      describe: "用户从自己的邮箱转给 Himawari 的信",
      externalContent: true,
      fromOwner: false,
      priority: 3,
    });
    sources.register({
      kind: OWN_MAIL_EVENT_KIND,
      describe: "寄到 Himawari 自己邮箱的信",
      externalContent: true,
      fromOwner: false,
      priority: 5,
    });
  }

  async attachInbox(inbox: Pick<ProductionInbox, "submit">): Promise<void> {
    this.#inbox = inbox;
    await this.tellInbox();
  }

  async tellInbox(): Promise<void> {
    const { store, scope } = this.#options;
    if (!this.#inbox) return;
    for (const mail of await store.listUntold({ ...scope, limit: UNTOLD_BATCH }))
      await this.#tell(mail);
  }

  async #tell(mail: OwnMail): Promise<void> {
    const { store, scope, clock, timeZone } = this.#options;
    if (!this.#inbox) return;
    try {
      const shown = await this.#record(mail);
      const submitted = await this.#inbox.submit({
        ...(mail.sender === "owner"
          ? { sourceKind: OWN_MAIL_OWNER_EVENT_KIND, sourceVersion: OWNER_MAIL_OPENED_VERSION }
          : { sourceKind: OWN_MAIL_EVENT_KIND, sourceVersion: mail.id }),
        sourceRef: mail.id,
        externalContent: true,
        summary: [
          ...(mail.sender === "other" ? [OWN_MAIL_FROM_STRANGER_NOTE.text] : []),
          `邮件 ${mail.id}（邮件串 ${mail.conversation}）`,
          `收件邮箱：${mail.address}${mail.site ? `（只给 ${mail.site} 用的地址）` : ""}`,
          `发件人：${shown.from}`,
          `标题：${shown.subject}`,
          `收到：${ownerLocalTimestamp(mail.receivedAt, timeZone.current())}`,
          ...(shown.attachments.length > 0
            ? [`附件：${shown.attachments.map(({ filename }) => filename).join("、")}`]
            : []),
          `开头：${shown.snippet}`,
        ].join("\n"),
      });
      if (!submitted.accepted) throw new Error(submitted.reason);
      await store.markTold({ ...scope, id: mail.id, now: clock.now() });
    } catch (error) {
      this.#options.onFailure?.("tell_inbox", error);
    }
  }

  async opened(runId: string, mailIds: readonly string[]): Promise<void> {
    const ids = mailIds.filter((id) => id.startsWith(OWN_MAIL_ID_PREFIX));
    if (ids.length === 0) return;
    const { store, scope, clock } = this.#options;
    await store.markRead({ ...scope, ids, runId, now: clock.now() });
  }

  async unopened(runId: string, mailIds: readonly string[]): Promise<readonly string[]> {
    const { store, scope } = this.#options;
    const read = new Set(await store.listRead({ ...scope, ids: mailIds, runId }));
    return mailIds.filter((id) => !read.has(id));
  }

  async readInRuns(runIds: readonly string[]): Promise<readonly OwnMailRead[]> {
    const { store, scope } = this.#options;
    return store.listReadInRuns({ ...scope, runIds });
  }

  async subject(mailId: string): Promise<string | undefined> {
    const { store, scope } = this.#options;
    const mail = await store.readMail({ ...scope, id: mailId });
    return mail ? (await this.#record(mail)).subject : undefined;
  }

  async #sender(mail: RawMail, address: OwnMailAddress): Promise<OwnMailSender> {
    const from = mail.from?.address;
    if (from && mail.senderVerified) {
      const owned = await this.#options.ownerAddresses();
      if (owned.some((entry) => entry.toLowerCase() === from)) return "owner";
    }
    return address.site === null ? "other" : "site";
  }

  async #put(ref: string, contentType: string, plaintext: Uint8Array, at: string): Promise<void> {
    const { payloads, protector, scope } = this.#options;
    await payloads.put(
      await protector.protect({
        ...scope,
        ref,
        contentType,
        dataClassification: "private",
        plaintext,
        createdAt: at,
      }),
    );
  }

  async #open(ref: string): Promise<Uint8Array | undefined> {
    const { payloads, protector, scope } = this.#options;
    const payload = await payloads.get(ref as never);
    return payload ? protector.unprotect({ ...scope, payload }) : undefined;
  }

  async accept(input: {
    readonly to: string;
    readonly raw: Uint8Array;
  }): Promise<{ readonly kind: OwnMailAcceptance }> {
    const { store, scope, clock } = this.#options;
    const address = await store.readAddress({ ...scope, address: input.to.trim().toLowerCase() });
    if (!address) return { kind: "unknown_address" };
    if (address.closedAt !== null) return { kind: "closed" };
    if ((await store.pausedAt(scope)) !== null) return { kind: "paused" };
    let parsed: RawMail;
    try {
      parsed = await parseRawMail(input.raw);
    } catch (error) {
      this.#options.onFailure?.("parse", error);
      return { kind: "unreadable" };
    }
    const at = clock.now();
    const id = `${OWN_MAIL_ID_PREFIX}${this.#options.newId()}`;
    const body = parsed.text === null ? null : windowMailBody(parsed.text, STORED_TEXT_LIMIT);
    const content: StoredMail = {
      from: shownSender(parsed.from),
      fromAddress: parsed.from?.address ?? "",
      to: parsed.to,
      cc: parsed.cc,
      subject: parsed.subject,
      text: body?.text ?? null,
      truncated: body?.truncated ?? false,
      messageId: parsed.messageId,
      files: parsed.attachments.map(({ filename, mimeType, size }) => ({
        filename,
        mimeType,
        size,
      })),
    };
    const sender = await this.#sender(parsed, address);
    const written: string[] = [];
    const put = async (ref: string, type: string, bytes: Uint8Array) => {
      await this.#put(ref, type, bytes, at);
      written.push(ref);
      return ref;
    };
    try {
      const files: { contentRef: string; bytes: number }[] = [];
      for (const [index, file] of parsed.attachments.entries())
        files.push({
          contentRef: await put(`${id}:file:${index + 1}`, FILE_CONTENT_TYPE, file.bytes),
          bytes: file.size,
        });
      const stored = await store.addMail({
        ...scope,
        id,
        address: address.address,
        sender,
        messageKey: parsed.messageId === null ? null : digest(parsed.messageId),
        answers: parsed.answers.map(digest),
        identity: parsed.identity,
        contentRef: await put(id, CONTENT_TYPE, new TextEncoder().encode(JSON.stringify(content))),
        files,
        bytes: input.raw.byteLength,
        receivedAt: at,
        told: false,
      });
      if (stored.outcome === "duplicate") {
        await this.#discard(written);
        return { kind: "duplicate" };
      }
    } catch (error) {
      if (!(await store.readMail({ ...scope, id }))) await this.#discard(written);
      throw error;
    }
    await this.tellInbox();
    return { kind: "stored" };
  }

  async toAnswer(conversation: string): Promise<OwnMailToAnswer | undefined> {
    const { store, scope } = this.#options;
    const mails = await store.listConversation({
      ...scope,
      conversation,
      limit: CONVERSATION_LIMIT,
    });
    const received = mails.find(({ sender }) => sender !== "himawari") ?? mails[0];
    if (!received) return undefined;
    const ids: string[] = [];
    for (const mail of [...mails].reverse()) {
      const id = (await this.#content(mail))?.messageId;
      if (id && mail.id !== received.id) ids.push(id);
    }
    return {
      conversation,
      address: received.address,
      messageId: (await this.#content(received))?.messageId ?? null,
      earlier: ids,
    };
  }

  async keepSent(input: {
    readonly id: string;
    readonly mail: ProactiveMailOutgoing;
    readonly messageId: string;
    readonly answers: readonly string[];
    readonly bytes: number;
  }): Promise<OwnMail> {
    const { store, scope, clock } = this.#options;
    const at = clock.now();
    const files = input.mail.attachments ?? [];
    const content: StoredMail = {
      from: this.address,
      fromAddress: this.address,
      to: input.mail.to,
      cc: input.mail.cc,
      subject: input.mail.subject,
      text: input.mail.body,
      truncated: false,
      messageId: input.messageId,
      files: files.map(({ name, mediaType, bytes }) => ({
        filename: name,
        mimeType: mediaType,
        size: bytes.byteLength,
      })),
    };
    const written: string[] = [];
    const put = async (ref: string, type: string, bytes: Uint8Array) => {
      await this.#put(ref, type, bytes, at);
      written.push(ref);
      return ref;
    };
    try {
      const kept: { contentRef: string; bytes: number }[] = [];
      for (const [index, file] of files.entries())
        kept.push({
          contentRef: await put(`${input.id}:file:${index + 1}`, FILE_CONTENT_TYPE, file.bytes),
          bytes: file.bytes.byteLength,
        });
      const { mail } = await store.addMail({
        ...scope,
        id: input.id,
        address: this.address,
        sender: "himawari",
        messageKey: digest(input.messageId),
        answers: input.answers.map(digest),
        identity: digest(input.messageId),
        contentRef: await put(
          input.id,
          CONTENT_TYPE,
          new TextEncoder().encode(JSON.stringify(content)),
        ),
        files: kept,
        bytes: input.bytes,
        receivedAt: at,
        told: true,
      });
      return mail;
    } catch (error) {
      if (!(await store.readMail({ ...scope, id: input.id }))) await this.#discard(written);
      throw error;
    }
  }

  async sentSince(since: string): Promise<readonly OwnMailSent[]> {
    const { store, scope } = this.#options;
    const mails = await store.listMails({
      ...scope,
      direction: "sent",
      before: null,
      limit: SENT_LIMIT,
    });
    const sent: OwnMailSent[] = [];
    for (const mail of mails) {
      if (mail.receivedAt < since) break;
      const content = await this.#content(mail);
      if (!content) continue;
      sent.push({
        sentAt: mail.receivedAt,
        messageId: content.messageId,
        subject: content.subject,
        recipients: [...content.to, ...content.cc].map((address) => address.toLowerCase()),
      });
    }
    return sent;
  }

  async keepUndelivered(input: {
    readonly sent: OwnMailSent;
    readonly address: string;
    readonly reason: string;
    readonly at: string;
  }): Promise<void> {
    const { store, scope, clock } = this.#options;
    const id = `${OWN_MAIL_ID_PREFIX}${this.#options.newId()}`;
    const now = clock.now();
    const text = undeliveredText(input);
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        from: UNDELIVERED_FROM,
        fromAddress: "",
        to: [this.address],
        cc: [],
        subject: `没送到：${input.sent.subject}`,
        text,
        truncated: false,
        messageId: null,
        files: [],
      } satisfies StoredMail),
    );
    await this.#put(id, CONTENT_TYPE, bytes, now);
    const { outcome } = await store.addMail({
      ...scope,
      id,
      address: this.address,
      sender: "delivery",
      messageKey: null,
      answers: input.sent.messageId === null ? [] : [digest(input.sent.messageId)],
      identity: digest(JSON.stringify([input.address, input.at, input.sent.messageId])),
      contentRef: id,
      files: [],
      bytes: bytes.byteLength,
      receivedAt: now,
      told: false,
    });
    if (outcome === "duplicate") await this.#discard([id]);
    else await this.tellInbox();
  }

  async #discard(refs: readonly string[]): Promise<void> {
    for (const ref of refs) await this.#options.payloads.delete(ref as never);
  }

  async #content(mail: OwnMail): Promise<StoredMail | undefined> {
    const bytes = await this.#open(mail.contentRef);
    return bytes ? (JSON.parse(new TextDecoder().decode(bytes)) as StoredMail) : undefined;
  }

  async #record(mail: OwnMail): Promise<MailRecord> {
    const content = await this.#content(mail);
    const { from, subject, text } = hidden(mail, content);
    return {
      messageId: mail.id,
      threadId: mail.conversation,
      from,
      subject,
      snippet: [...(text ?? "").replace(/\s+/gu, " ")].slice(0, SNIPPET_LIMIT).join(""),
      receivedAt: mail.receivedAt,
      sentByOwner: false,
      sender: mail.sender,
      body: text,
      bodyTruncated: content?.truncated ?? false,
      bodyUnavailable: content === undefined,
      attachments: content?.files ?? [],
    };
  }

  #refuses(account: string | undefined): readonly string[] | undefined {
    return account === undefined || this.owns(account) ? undefined : [this.address];
  }

  async readMailThread(
    threadId: string,
    signal: AbortSignal,
    account?: string,
  ): Promise<MailThreadRead> {
    const available = this.#refuses(account);
    if (available) return { kind: "unknown_account", available };
    const { store, scope } = this.#options;
    const mails = await store.listConversation({
      ...scope,
      conversation: threadId,
      limit: CONVERSATION_LIMIT,
    });
    if (mails.length === 0) return { kind: "not_found" };
    const records: MailRecord[] = [];
    for (const mail of mails) {
      signal.throwIfAborted();
      records.push(await this.#record(mail));
    }
    return { kind: "thread", mails: await this.#withFiles(records), account: this.address };
  }

  async #withFiles(records: readonly MailRecord[]): Promise<readonly MailRecord[]> {
    const { placeFiles } = this.#options;
    if (!placeFiles) return records;
    const shown = records.slice(-MAIL_LIMIT);
    const wanted: (OwnMailAttachment & { readonly messageId: string })[] = [];
    for (const record of shown)
      for (const index of record.attachments.keys()) {
        const file = await this.readFile(record.messageId, index + 1);
        if (file)
          wanted.push({
            messageId: record.messageId,
            key: `${record.messageId.slice(OWN_MAIL_ID_PREFIX.length)}/${index + 1}`,
            name: file.filename,
            bytes: file.bytes,
          });
      }
    if (wanted.length === 0) return records;
    const cards = await placeFiles(wanted);
    return records.map((record) => {
      const files = cards.filter((_, index) => wanted[index]?.messageId === record.messageId);
      return files.length > 0 ? { ...record, files } : record;
    });
  }

  async searchMail(
    query: string,
    limit: number,
    signal: AbortSignal,
    account?: string,
    pageToken?: string,
  ): Promise<MailSearch> {
    const available = this.#refuses(account);
    if (available) return { kind: "unknown_account", available };
    const { store, scope, clock } = this.#options;
    const now = clock.now();
    const start =
      pageToken === undefined ? undefined : await store.readMail({ ...scope, id: pageToken });
    let before = start ? { receivedAt: start.receivedAt, id: start.id } : null;
    const matched: OwnMail[] = [];
    scan: while (true) {
      signal.throwIfAborted();
      const batch = await store.listMails({
        ...scope,
        direction: "both",
        before,
        limit: SEARCH_BATCH,
      });
      for (const mail of batch) {
        const content = await this.#content(mail);
        if (
          !content ||
          !matchesMailQuery(
            query,
            {
              from: content.from,
              to: [...content.to, ...content.cc, mail.address],
              subject: content.subject,
              text: content.text ?? "",
              files: content.files.map(({ filename }) => filename),
              receivedAt: mail.receivedAt,
              sent: mail.sender === "himawari",
            },
            now,
          )
        )
          continue;
        matched.push(mail);
        if (matched.length > limit) break scan;
      }
      const last = batch.at(-1);
      if (!last || batch.length < SEARCH_BATCH) break;
      before = { receivedAt: last.receivedAt, id: last.id };
    }
    const page = matched.slice(0, limit);
    const mails: MailRecord[] = [];
    for (const mail of page) mails.push(await this.#record(mail));
    const last = page.at(-1);
    return {
      kind: "found",
      mails,
      mailAccounts: mails.map(() => this.address),
      searchedAccounts: [this.address],
      unavailableAccounts: [],
      more: matched.length > limit && last ? [{ account: this.address, pageToken: last.id }] : [],
    };
  }

  async readFile(mailId: string, position: number): Promise<OwnMailFileContent | undefined> {
    const { store, scope } = this.#options;
    const mail = await store.readMail({ ...scope, id: mailId });
    if (!mail) return undefined;
    const file = (await store.listFiles({ ...scope, mailId })).find(
      (entry) => entry.position === position,
    );
    const described = (await this.#content(mail))?.files[position - 1];
    const bytes = file ? await this.#open(file.contentRef) : undefined;
    return described && bytes
      ? { filename: described.filename, mimeType: described.mimeType, bytes }
      : undefined;
  }

  addressForSite(site: string): Promise<string> {
    const key = site.trim().toLowerCase();
    const making = this.#siteAddresses.get(key) ?? this.#makeSiteAddress(key);
    this.#siteAddresses.set(key, making);
    void making
      .catch(() => undefined)
      .then(() => {
        if (this.#siteAddresses.get(key) === making) this.#siteAddresses.delete(key);
      });
    return making;
  }

  async #makeSiteAddress(site: string): Promise<string> {
    const { store, scope, clock, address, randomName, retired } = this.#options;
    const existing = (await store.listAddresses(scope)).find((entry) => entry.site === site);
    if (existing) return existing.address;
    for (let attempt = 0; attempt < ADDRESS_ATTEMPTS; attempt += 1) {
      const made = `${randomName()}@${address.domain}`.toLowerCase();
      if (retired?.(made)) continue;
      if ((await store.addAddress({ ...scope, address: made, site, now: clock.now() })) === "added")
        return made;
    }
    throw new Error("OWN_MAILBOX_ADDRESS_EXHAUSTED");
  }

  async addressToRegister(site: string): Promise<OwnMailRegistrationAddress> {
    if (await this.paused()) return { kind: "mailbox_off" };
    const { store, scope } = this.#options;
    const address = await this.addressForSite(site);
    const kept = await store.readAddress({ ...scope, address });
    return kept?.closedAt === null ? { kind: "ready", address } : { kind: "address_closed" };
  }

  async registeredAddresses(): Promise<
    readonly { readonly site: string; readonly address: string; readonly closed: boolean }[]
  > {
    const { store, scope } = this.#options;
    return (await store.listAddresses(scope)).flatMap(
      ({ site, address, closedAt, registrationStartedAt }) =>
        site === null || registrationStartedAt === null
          ? []
          : [{ site, address, closed: closedAt !== null }],
    );
  }

  async startRegistration(site: string): Promise<void> {
    const { store, scope, clock } = this.#options;
    const overBefore = this.#registrationOverBefore();
    await store.startRegistration({ ...scope, site, now: clock.now(), overBefore });
  }

  #registrationOverBefore(): string {
    return new Date(Date.parse(this.#options.clock.now()) - REGISTRATION_OPEN_MS).toISOString();
  }

  async siteSecret(input: {
    readonly site: string | null;
    readonly mailId: string;
    readonly kind: "code" | "link";
    readonly number: number;
  }): Promise<OwnMailSiteSecret> {
    const { store, scope } = this.#options;
    const mail = await store.readMail({ ...scope, id: input.mailId });
    if (!mail) return { kind: "not_there" };
    if (mail.site === null || mail.site !== (input.site ?? mail.site))
      return { kind: "another_site" };
    const address = await store.readAddress({ ...scope, address: mail.address });
    if (address?.closedAt !== null) return { kind: "address_closed" };
    const started = address.registrationStartedAt;
    if (started === null || started < this.#registrationOverBefore())
      return { kind: "not_registering" };
    if (mail.receivedAt < started) return { kind: "before_registration" };
    const { codes, links } = hidden(mail, await this.#content(mail));
    const value = (input.kind === "code" ? codes : links)[input.number - 1];
    return value === undefined ? { kind: "not_there" } : { kind: "found", value };
  }

  async setAddressClosed(address: string, closed: boolean): Promise<OwnMailAddress | undefined> {
    const { store, scope, clock } = this.#options;
    return store.setAddressClosed({ ...scope, address, closed, now: clock.now() });
  }

  async listed(
    direction: "received" | "sent",
    before: string | null,
    limit: number,
  ): Promise<{ readonly mails: readonly OwnMailShown[]; readonly more: string | null }> {
    const { store, scope } = this.#options;
    const start = before === null ? undefined : await store.readMail({ ...scope, id: before });
    const found = await store.listMails({
      ...scope,
      direction,
      before: start ? { receivedAt: start.receivedAt, id: start.id } : null,
      limit: limit + 1,
    });
    const page = found.slice(0, limit);
    const mails: OwnMailShown[] = [];
    for (const mail of page) mails.push(await this.#shown(mail));
    return { mails, more: found.length > limit ? (page.at(-1)?.id ?? null) : null };
  }

  async mail(id: string): Promise<OwnMailShown | undefined> {
    const { store, scope } = this.#options;
    const mail = await store.readMail({ ...scope, id });
    return mail ? this.#shown(mail) : undefined;
  }

  async #shown(mail: OwnMail): Promise<OwnMailShown> {
    const content = await this.#content(mail);
    return {
      id: mail.id,
      sender: mail.sender,
      from: content?.from ?? "",
      to:
        mail.sender === "himawari" && content
          ? [...content.to, ...content.cc].join(", ")
          : mail.address,
      subject: content?.subject ?? "",
      receivedAt: mail.receivedAt,
      text: content?.text ?? null,
      complete: content !== undefined && !content.truncated,
      files: (content?.files ?? []).map(({ filename, size }) => ({ filename, size })),
    };
  }

  async onBehalfOf(): Promise<string | null> {
    return this.#options.store.onBehalfOf(this.#options.scope);
  }

  async setOnBehalfOf(name: string | null): Promise<void> {
    const { store, scope, clock } = this.#options;
    await store.setOnBehalfOf({ ...scope, name, now: clock.now() });
  }

  async paused(): Promise<boolean> {
    return (await this.#options.store.pausedAt(this.#options.scope)) !== null;
  }

  async setPaused(paused: boolean): Promise<void> {
    const { store, scope, clock } = this.#options;
    await store.setPaused({ ...scope, paused, now: clock.now() });
  }
}
