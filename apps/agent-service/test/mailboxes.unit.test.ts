import { describe, expect, it } from "vitest";
import { type OwnMailReader, readEveryMailbox } from "../src/mailboxes.ts";
import type {
  MailRecord,
  MailSearch,
  MailThreadRead,
  MailThreadReader,
} from "../src/production-mail-read.ts";

const signal = AbortSignal.timeout(60_000);
const OWN = "himawari@mail.example";
const GMAIL = "andy@gmail.com";

const mail = (id: string): MailRecord => ({
  messageId: id,
  threadId: id,
  from: "shop@salon.example",
  subject: id,
  snippet: id,
  receivedAt: "2026-12-22T00:00:00.000Z",
  sentByOwner: false,
  body: id,
  bodyTruncated: false,
  bodyUnavailable: false,
  attachments: [],
});

const found = (account: string, id: string): MailSearch => ({
  kind: "found",
  mails: [mail(id)],
  mailAccounts: [account],
  searchedAccounts: [account],
  unavailableAccounts: [],
  more: [{ account, pageToken: `${id}-next` }],
});

function mailbox(address: string, id: string, search: MailSearch = found(address, id)) {
  const reader: MailThreadReader = {
    async readMailThread(threadId, _signal, account): Promise<MailThreadRead> {
      if (account && account !== address) return { kind: "unknown_account", available: [address] };
      return threadId === id
        ? { kind: "thread", mails: [mail(id)], account: address }
        : { kind: "not_found" };
    },
    async searchMail(_query, _limit, _signal, account) {
      if (account && account !== address) return { kind: "unknown_account", available: [address] };
      return search;
    },
  };
  return reader;
}

const own: OwnMailReader = {
  ...mailbox(OWN, "own-mail:1"),
  owns: (account) => account === OWN || account === "himawari",
  address: OWN,
  readMailThread: async (threadId) =>
    threadId === "own-mail:1"
      ? { kind: "thread", mails: [mail(threadId)], account: OWN }
      : { kind: "not_found" },
  searchMail: async () => found(OWN, "own-mail:1"),
};

describe("reading the owner's mailboxes together with Himawari's own", () => {
  it("[ADR-0382] a search without an account covers both", async () => {
    const all = readEveryMailbox(mailbox(GMAIL, "g1"), own);
    expect(await all?.searchMail("x", 20, signal)).toEqual({
      kind: "found",
      mails: [mail("g1"), mail("own-mail:1")],
      mailAccounts: [GMAIL, OWN],
      searchedAccounts: [GMAIL, OWN],
      unavailableAccounts: [],
      more: [
        { account: GMAIL, pageToken: "g1-next" },
        { account: OWN, pageToken: "own-mail:1-next" },
      ],
    });
  });

  it("[ADR-0382] says that the owner's own mailbox was not reached instead of hiding it", async () => {
    const all = readEveryMailbox(mailbox(GMAIL, "g1", { kind: "not_connected" }), own);
    expect(await all?.searchMail("x", 20, signal)).toMatchObject({
      kind: "found",
      searchedAccounts: [OWN],
      ownerMailbox: "not_connected",
    });
    expect(await readEveryMailbox(undefined, own)?.searchMail("x", 20, signal)).toMatchObject({
      ownerMailbox: "not_connected",
    });
  });

  it("[ADR-0382] an account picks one mailbox", async () => {
    const all = readEveryMailbox(mailbox(GMAIL, "g1"), own);
    expect(await all?.searchMail("x", 20, signal, "himawari")).toEqual(found(OWN, "own-mail:1"));
    expect(await all?.searchMail("x", 20, signal, GMAIL)).toEqual(found(GMAIL, "g1"));
    expect(await all?.searchMail("x", 20, signal, "who@else.example")).toEqual({
      kind: "unknown_account",
      available: [GMAIL, OWN],
    });
  });

  it("[ADR-0382] a mail thread is read from the mailbox it belongs to", async () => {
    const all = readEveryMailbox(mailbox(GMAIL, "g1"), own);
    expect(await all?.readMailThread("own-mail:1", signal)).toMatchObject({ account: OWN });
    expect(await all?.readMailThread("g1", signal)).toMatchObject({ account: GMAIL });
    expect(await all?.readMailThread("g1", signal, "who@else.example")).toEqual({
      kind: "unknown_account",
      available: [GMAIL, OWN],
    });
  });

  it("[ADR-0382] without Himawari's own mailbox nothing changes", async () => {
    const gmail = mailbox(GMAIL, "g1");
    const alone = readEveryMailbox(gmail, undefined);
    expect(await alone?.searchMail("x", 20, signal)).toEqual(found(GMAIL, "g1"));
    expect(await alone?.searchMail("x", 20, signal, GMAIL)).toEqual(found(GMAIL, "g1"));
    expect(readEveryMailbox(undefined, undefined)).toBeUndefined();
  });

  it("[ADR-0449] gmail as the account means the owner's own mailbox, connected or not", async () => {
    const both = readEveryMailbox(mailbox(GMAIL, "g1"), own);
    expect(await both?.searchMail("x", 20, signal, "gmail")).toEqual(found(GMAIL, "g1"));
    const gone = mailbox(GMAIL, "g1", { kind: "not_connected" });
    for (const reader of [
      readEveryMailbox(gone, own),
      readEveryMailbox(gone, undefined),
      readEveryMailbox(undefined, own),
    ])
      expect(await reader?.searchMail("x", 20, signal, "gmail")).toEqual({
        kind: "not_connected",
      });
  });
});
