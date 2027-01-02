import type { OwnerTimeZoneReader } from "@himawari-agent/application";
import {
  type OwnMailSender,
  ownerLocalInstant,
  ownerLocalTimestamp,
  type ProactiveMail,
  plainModelText,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  windowMailBody,
} from "@himawari-agent/application";
import { ownerTimeZoneForModel, TOOL_MAIL_READ } from "@himawari-agent/prompt-catalog";
import type { AskToConnectMail } from "./production-connect-asks.js";

export const MAIL_READ_CAPABILITY_REF = "owner.mail.read";
export const OWNERS_GMAIL_ACCOUNT = "gmail";
const THREAD_ID_LIMIT = 256;
const QUERY_LIMIT = 500;
const LOCAL_TIME_LIMIT = 16;
const PAGE_TOKEN_LIMIT = 512;
const SEARCH_ARGUMENTS = ["query", "after", "before", "pageToken"];
const ACCOUNT_LIMIT = 320;
const SEARCH_RESULTS = 20;
const BODY_LIMIT = 6000;
export const MAIL_LIMIT = 30;
const READ_TIMEOUT_MS = 30_000;

export class MailReadInputError extends Error {
  readonly code = "MAIL_READ_INPUT_INVALID";

  constructor() {
    super("MAIL_READ_INPUT_INVALID");
    this.name = "MailReadInputError";
  }
}

export type MailRecord = Pick<
  ProactiveMail,
  | "messageId"
  | "threadId"
  | "from"
  | "subject"
  | "snippet"
  | "receivedAt"
  | "sentByOwner"
  | "body"
  | "bodyTruncated"
  | "bodyUnavailable"
  | "attachments"
> & { readonly sender?: OwnMailSender; readonly files?: readonly string[] };

export type MailThreadRead =
  | {
      readonly kind: "thread";
      readonly mails: readonly MailRecord[];
      readonly account: string;
    }
  | { readonly kind: "not_connected" | "not_found" | "unsupported" | "failed" }
  | { readonly kind: "unknown_account"; readonly available: readonly string[] };

export type MailSearch =
  | {
      readonly kind: "found";
      readonly mails: readonly MailRecord[];
      readonly mailAccounts: readonly string[];
      readonly searchedAccounts: readonly string[];
      readonly unavailableAccounts: readonly string[];
      readonly more: readonly { readonly account: string; readonly pageToken: string }[];
      readonly ownerMailbox?: "not_connected" | "unsupported" | "failed";
    }
  | { readonly kind: "not_connected" | "unsupported" | "failed" }
  | { readonly kind: "unknown_account"; readonly available: readonly string[] };

export interface MailThreadReader {
  readMailThread(threadId: string, signal: AbortSignal, account?: string): Promise<MailThreadRead>;
  searchMail(
    query: string,
    limit: number,
    signal: AbortSignal,
    account?: string,
    pageToken?: string,
  ): Promise<MailSearch>;
}

export type MailOpened = (runId: string, mailIds: readonly string[]) => Promise<void>;

export function mailReadDescriptor(): RuntimeToolDescriptor {
  return {
    name: "mail_read",
    capabilityRef: MAIL_READ_CAPABILITY_REF,
    description: TOOL_MAIL_READ.text,
    parameters: {
      type: "object",
      properties: {
        threadId: { type: "string", minLength: 1, maxLength: THREAD_ID_LIMIT },
        query: { type: "string", minLength: 1, maxLength: QUERY_LIMIT },
        after: { type: "string", minLength: 10, maxLength: LOCAL_TIME_LIMIT },
        before: { type: "string", minLength: 10, maxLength: LOCAL_TIME_LIMIT },
        pageToken: { type: "string", minLength: 1, maxLength: PAGE_TOKEN_LIMIT },
        account: { type: "string", minLength: 3, maxLength: ACCOUNT_LIMIT },
      },
      additionalProperties: false,
    },
  };
}

export function mailReadGaveOut(value: Readonly<Record<string, unknown>>): boolean {
  const unavailable = value["unavailableAccounts"];
  return (
    value["status"] === "failed" ||
    value["userMailbox"] === "failed" ||
    (Array.isArray(unavailable) && unavailable.length > 0)
  );
}

export class ProductionMailRead {
  readonly #reader: () => MailThreadReader | undefined;
  readonly #timeZone: OwnerTimeZoneReader;
  readonly #opened: MailOpened;

  constructor(
    reader: () => MailThreadReader | undefined,
    timeZone: OwnerTimeZoneReader,
    opened: MailOpened,
  ) {
    this.#reader = reader;
    this.#timeZone = timeZone;
    this.#opened = opened;
  }

  async run(
    invocation: RuntimeToolInvocation,
    connect?: AskToConnectMail,
  ): Promise<Record<string, unknown>> {
    const result = await this.#run(invocation);
    return connect && result["status"] === "not_connected"
      ? { ...result, note: await connect("not_connected", { kind: "read_mail" }) }
      : result;
  }

  async #run(invocation: RuntimeToolInvocation): Promise<Record<string, unknown>> {
    const args = invocation.arguments;
    const names = Object.keys(args).filter((name) => name !== "account");
    const searching = names.length > 0 && names.every((name) => SEARCH_ARGUMENTS.includes(name));
    const reading = names.length === 1 && names[0] === "threadId";
    if (!searching && !reading) throw new MailReadInputError();
    const requested = args["account"];
    if (
      requested !== undefined &&
      (typeof requested !== "string" ||
        requested.trim().length < 3 ||
        requested.length > ACCOUNT_LIMIT)
    )
      throw new MailReadInputError();
    const account = typeof requested === "string" ? requested.trim() : undefined;
    if (searching) return this.#search(args, account);
    const threadId = args["threadId"];
    if (
      typeof threadId !== "string" ||
      threadId.trim().length === 0 ||
      threadId.length > THREAD_ID_LIMIT
    )
      throw new MailReadInputError();
    const reader = this.#reader();
    if (!reader) return { status: "unsupported" };
    const read = await reader.readMailThread(
      threadId.trim(),
      AbortSignal.timeout(READ_TIMEOUT_MS),
      account,
    );
    if (read.kind === "unknown_account")
      return { status: "unknown_account", accounts: read.available };
    if (read.kind !== "thread") return { status: read.kind };
    const sorted = [...read.mails].sort((left, right) =>
      left.receivedAt.localeCompare(right.receivedAt),
    );
    const kept = sorted.slice(-MAIL_LIMIT);
    await this.#opened(
      invocation.runId,
      kept.map(({ messageId }) => messageId),
    );
    return {
      status: "thread",
      account: read.account,
      threadId: threadId.trim(),
      timeZone: ownerTimeZoneForModel(this.#timeZone),
      total: sorted.length,
      ...(kept.length < sorted.length ? { omittedEarlier: sorted.length - kept.length } : {}),
      mails: kept.map((mail) => mailView(mail, this.#timeZone.current())),
    };
  }

  async #search(
    args: Readonly<Record<string, unknown>>,
    account: string | undefined,
  ): Promise<Record<string, unknown>> {
    const query = optionalText(args["query"], QUERY_LIMIT);
    const after = this.#localTime(args["after"]);
    const before = this.#localTime(args["before"]);
    const pageToken = optionalText(args["pageToken"], PAGE_TOKEN_LIMIT);
    if (query === null || after === null || before === null || pageToken === null)
      throw new MailReadInputError();
    if (query === undefined && after === undefined && before === undefined)
      throw new MailReadInputError();
    if (after !== undefined && before !== undefined && before.at <= after.at)
      throw new MailReadInputError();
    if (pageToken !== undefined && account === undefined) throw new MailReadInputError();
    const gmailQuery = [
      query,
      after ? `after:${Math.floor(after.at / 1_000)}` : undefined,
      before ? `before:${Math.floor(before.at / 1_000)}` : undefined,
    ]
      .filter((part) => part !== undefined)
      .join(" ");
    const reader = this.#reader();
    if (!reader) return { status: "unsupported" };
    const found = await reader.searchMail(
      gmailQuery,
      SEARCH_RESULTS,
      AbortSignal.timeout(READ_TIMEOUT_MS),
      account,
      pageToken,
    );
    if (found.kind === "unknown_account")
      return { status: "unknown_account", accounts: found.available };
    if (found.kind !== "found") return { status: found.kind };
    return {
      status: "found",
      ...(query !== undefined ? { query } : {}),
      ...(after ? { after: after.text } : {}),
      ...(before ? { before: before.text } : {}),
      timeZone: ownerTimeZoneForModel(this.#timeZone),
      searchedAccounts: found.searchedAccounts,
      ...(found.ownerMailbox ? { userMailbox: found.ownerMailbox } : {}),
      ...(found.unavailableAccounts.length > 0
        ? { unavailableAccounts: found.unavailableAccounts }
        : {}),
      ...(found.more.length > 0 ? { more: found.more } : {}),
      mails: found.mails
        .map((mail, index) => ({ mail, owner: found.mailAccounts[index] as string }))
        .sort((left, right) => right.mail.receivedAt.localeCompare(left.mail.receivedAt))
        .map(({ mail, owner }) => ({
          account: owner,
          id: mail.messageId,
          threadId: mail.threadId,
          from: mail.from,
          receivedAt: ownerLocalTimestamp(mail.receivedAt, this.#timeZone.current()),
          subject: mail.subject,
          sentByOwner: mail.sentByOwner,
          ...(mail.sender ? { sender: mail.sender } : {}),
          snippet: plainModelText(mail.snippet, 600),
        })),
    };
  }

  #localTime(value: unknown): { readonly text: string; readonly at: number } | undefined | null {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || value.length > LOCAL_TIME_LIMIT) return null;
    const at = ownerLocalInstant(value, this.#timeZone.current());
    return at === null ? null : { text: value.trim(), at };
  }
}

function optionalText(value: unknown, limit: number): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim().length === 0 || value.length > limit) return null;
  return value.trim();
}

function mailView(mail: MailRecord, timeZone: string) {
  const body = mail.body === null ? null : windowMailBody(mail.body, BODY_LIMIT);
  return {
    id: mail.messageId,
    from: mail.from,
    receivedAt: ownerLocalTimestamp(mail.receivedAt, timeZone),
    subject: mail.subject,
    sentByOwner: mail.sentByOwner,
    ...(mail.sender ? { sender: mail.sender } : {}),
    attachments: mail.attachments.map(({ filename }) => filename),
    ...(mail.files ? { files: mail.files } : {}),
    text: plainModelText(body?.text ?? mail.snippet, BODY_LIMIT + 100),
    complete: body !== null && !body.truncated && !mail.bodyTruncated && !mail.bodyUnavailable,
  };
}
