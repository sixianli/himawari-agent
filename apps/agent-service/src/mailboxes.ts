import {
  type MailSearch,
  type MailThreadRead,
  type MailThreadReader,
  OWNERS_GMAIL_ACCOUNT,
} from "./production-mail-read.js";
import type { MailSender } from "./production-mail-send.js";
import type { ProductionOwnMailSending } from "./production-own-mail-sending.js";
import { isOwnMailId, type ProductionOwnMailbox } from "./production-own-mailbox.js";

export type OwnMailReader = Pick<
  ProductionOwnMailbox,
  "address" | "owns" | "readMailThread" | "searchMail"
>;

function alsoOwn<T extends MailSearch | MailThreadRead>(result: T, own: OwnMailReader): T {
  return result.kind === "unknown_account"
    ? { ...result, available: [...result.available, own.address] }
    : result;
}

function readOwners(owners: MailThreadReader): MailThreadReader {
  const named = (account: string | undefined) =>
    account === OWNERS_GMAIL_ACCOUNT ? undefined : account;
  return {
    readMailThread: (threadId, signal, account) =>
      owners.readMailThread(threadId, signal, named(account)),
    searchMail: (query, limit, signal, account, pageToken) =>
      owners.searchMail(query, limit, signal, named(account), pageToken),
  };
}

export function readEveryMailbox(
  gmail: MailThreadReader | undefined,
  own: OwnMailReader | undefined,
): MailThreadReader | undefined {
  const owners = gmail && readOwners(gmail);
  if (!own) return owners;
  return {
    async readMailThread(threadId, signal, account) {
      if (isOwnMailId(threadId) || (account !== undefined && own.owns(account)))
        return own.readMailThread(threadId, signal);
      if (!owners) return { kind: "not_connected" };
      return alsoOwn(await owners.readMailThread(threadId, signal, account), own);
    },
    async searchMail(query, limit, signal, account, pageToken) {
      if (account !== undefined) {
        if (own.owns(account)) return own.searchMail(query, limit, signal, account, pageToken);
        if (!owners)
          return account === OWNERS_GMAIL_ACCOUNT
            ? { kind: "not_connected" }
            : { kind: "unknown_account", available: [own.address] };
        return alsoOwn(await owners.searchMail(query, limit, signal, account, pageToken), own);
      }
      const [theirs, mine] = await Promise.all([
        owners?.searchMail(query, limit, signal) ?? { kind: "not_connected" as const },
        own.searchMail(query, limit, signal),
      ]);
      if (mine.kind !== "found") return theirs;
      if (theirs.kind === "unknown_account") return mine;
      if (theirs.kind !== "found") return { ...mine, ownerMailbox: theirs.kind };
      return {
        kind: "found",
        mails: [...theirs.mails, ...mine.mails],
        mailAccounts: [...theirs.mailAccounts, ...mine.mailAccounts],
        searchedAccounts: [...theirs.searchedAccounts, ...mine.searchedAccounts],
        unavailableAccounts: [...theirs.unavailableAccounts, ...mine.unavailableAccounts],
        more: [...theirs.more, ...mine.more],
      };
    },
  };
}

export type OwnMailSender = Pick<
  ProductionOwnMailSending,
  "address" | "owns" | "prepareMail" | "sendMail" | "senderAccount"
>;

export function sendFromEveryMailbox(
  owners: MailSender | undefined,
  own: OwnMailSender | undefined,
): MailSender | undefined {
  if (!own) return owners;
  return {
    async senderAccount(account, threadId) {
      if (account !== undefined ? own.owns(account) : isOwnMailId(threadId ?? "") || !owners)
        return own.senderAccount();
      if (!owners) return { kind: "unknown_account", available: [own.address] };
      const found = await owners.senderAccount(account, threadId);
      return found.kind === "unknown_account"
        ? { ...found, available: [...found.available, own.address] }
        : found;
    },
    async prepareMail(mail, signal, account) {
      if (own.owns(account)) return own.prepareMail(mail, signal);
      return (await owners?.prepareMail?.(mail, signal, account)) ?? { kind: "ready", mail };
    },
    async sendMail(mail, signal, account) {
      if (account !== undefined && own.owns(account)) return own.sendMail(mail, signal);
      return owners ? owners.sendMail(mail, signal, account) : { kind: "not_connected" };
    },
  };
}
