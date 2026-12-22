import type { MailSearch, MailThreadRead, MailThreadReader } from "./production-mail-read.js";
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

export function readEveryMailbox(
  owners: MailThreadReader | undefined,
  own: OwnMailReader | undefined,
): MailThreadReader | undefined {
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
        if (!owners) return { kind: "unknown_account", available: [own.address] };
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
