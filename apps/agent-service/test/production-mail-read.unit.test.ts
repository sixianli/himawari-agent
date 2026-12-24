import type {
  OwnerTimeZoneReader,
  ProactiveMail,
  RuntimeToolInvocation,
} from "@himawari-agent/application";
import { fixedTimeZone, OwnerTimeZoneBook } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import {
  MailReadInputError,
  type MailSearch,
  type MailThreadRead,
  mailReadDescriptor,
  ProductionMailRead,
} from "../src/production-mail-read.js";
import { productionToolActionRegistry } from "../src/production-tool-actions.js";

const mail = (
  id: string,
  receivedAt: string,
  extra: Partial<ProactiveMail> = {},
): ProactiveMail => ({
  source: "gmail",
  messageId: id,
  threadId: "thread-1",
  from: "田中",
  fromAddress: "tanaka@example.com",
  subject: "見積もりの件",
  snippet: `開頭 ${id}`,
  link: `https://mail.example.com/${id}`,
  receivedAt,
  categories: [],
  sentByOwner: false,
  body: `本文 ${id}`,
  bodyTruncated: false,
  bodyUnavailable: false,
  attachments: [],
  ...extra,
});

const call = (args: Record<string, unknown>) =>
  ({
    runId: "run-1",
    toolCallId: "call-1",
    capabilityRef: "owner.mail.read",
    capabilityHandleRef: null,
    arguments: args,
    dataClassification: "private",
  }) as unknown as RuntimeToolInvocation;

const found = (
  mails: readonly ProactiveMail[],
  extra: Partial<Extract<MailSearch, { kind: "found" }>> = {},
): MailSearch => ({
  kind: "found",
  mails,
  mailAccounts: mails.map(() => "andy@gmail.com"),
  searchedAccounts: ["andy@gmail.com"],
  unavailableAccounts: [],
  more: [],
  ...extra,
});

const reading = (
  result: MailThreadRead,
  searchResult: MailSearch = found([]),
  timeZone: OwnerTimeZoneReader | string = "UTC",
) => {
  const asked: string[] = [];
  const searched: {
    query: string;
    limit: number;
    account?: string | undefined;
    pageToken?: string | undefined;
  }[] = [];
  const opened: string[] = [];
  const tool = new ProductionMailRead(
    () => ({
      async readMailThread(threadId) {
        asked.push(threadId);
        return result;
      },
      async searchMail(query, limit, _signal, account, pageToken) {
        searched.push({
          query,
          limit,
          ...(account ? { account } : {}),
          ...(pageToken ? { pageToken } : {}),
        });
        return searchResult;
      },
    }),
    typeof timeZone === "string" ? fixedTimeZone(timeZone) : timeZone,
    async (_runId, mailIds) => {
      opened.push(...mailIds);
    },
  );
  return { tool, asked, opened, searched };
};

const NO_THREAD: MailThreadRead = { kind: "thread", mails: [], account: "andy@gmail.com" };

describe("mail_read reads one whole mail thread for her", () => {
  it("returns every mail of the thread from earliest to latest, with the owner's own replies and what was not read in full", async () => {
    const { tool, asked } = reading({
      kind: "thread",
      account: "andy@gmail.com",
      mails: [
        mail("m-3", "2026-11-03T00:00:00.000Z", { sentByOwner: true }),
        mail("m-1", "2026-11-01T00:00:00.000Z", {
          attachments: [{ filename: "見積書.pdf" } as ProactiveMail["attachments"][number]],
        }),
        mail("m-2", "2026-11-02T00:00:00.000Z", { body: null, bodyUnavailable: true }),
      ],
    });
    const result = (await tool.run(call({ threadId: " thread-1 " }))) as {
      status: string;
      total: number;
      mails: {
        id: string;
        text: string;
        complete: boolean;
        sentByOwner: boolean;
        attachments: string[];
      }[];
    };
    expect(asked).toEqual(["thread-1"]);
    expect(result.status).toBe("thread");
    expect(result.total).toBe(3);
    expect(result.mails.map(({ id }) => id)).toEqual(["m-1", "m-2", "m-3"]);
    expect(result.mails[0]).toMatchObject({
      text: "本文 m-1",
      complete: true,
      attachments: ["見積書.pdf"],
    });
    expect(result.mails[1]).toMatchObject({ text: "開頭 m-2", complete: false });
    expect(result.mails[2]?.sentByOwner).toBe(true);
  });

  it("keeps only the latest 30 mails of a long thread and says how many earlier ones were left out", async () => {
    const mails = Array.from({ length: 33 }, (_, index) =>
      mail(`m-${index}`, new Date(Date.UTC(2026, 10, 1, index)).toISOString()),
    );
    const { tool, opened } = reading({ kind: "thread", mails, account: "andy@gmail.com" });
    await tool.run(call({ query: "from:tanaka@example.com" }));
    expect(opened).toEqual([]);
    const result = (await tool.run(call({ threadId: "thread-1" }))) as {
      omittedEarlier: number;
      mails: { id: string }[];
    };
    expect(result.omittedEarlier).toBe(3);
    expect(opened).toHaveLength(30);
    expect(opened).not.toContain("m-2");
    expect(result.mails).toHaveLength(30);
    expect(result.mails[0]?.id).toBe("m-3");
  });

  it("[reverse] says the mailbox is not connected or the thread is missing instead of inventing mail", async () => {
    for (const kind of ["not_connected", "not_found", "failed", "unsupported"] as const)
      expect(await reading({ kind }).tool.run(call({ threadId: "thread-1" }))).toEqual({
        status: kind,
      });
    expect(
      await new ProductionMailRead(
        () => undefined,
        fixedTimeZone("UTC"),
        async () => undefined,
      ).run(call({ threadId: "t" })),
    ).toEqual({
      status: "unsupported",
    });
  });

  it("[reverse] rejects a missing, blank or extra argument without reading the mailbox", async () => {
    const { tool, asked } = reading({ kind: "thread", mails: [], account: "andy@gmail.com" });
    for (const args of [
      {},
      { threadId: "  " },
      { threadId: 7 },
      { threadId: "t", limit: 5 },
      { query: "  " },
      { query: "x", threadId: "t" },
      { after: "2026-12-15", threadId: "t" },
      { after: "yesterday" },
      { after: "2026-02-30" },
      { after: "2026-12-15T24:00" },
      { after: "2026-12-15", before: "2026-12-15" },
      { after: "2026-12-16", before: "2026-12-15" },
      { query: "x", pageToken: "page-2" },
      { query: "x", pageToken: "  ", account: "andy@gmail.com" },
    ])
      await expect(tool.run(call(args))).rejects.toBeInstanceOf(MailReadInputError);
    expect(asked).toEqual([]);
  });

  it("searches the mailbox by a Gmail query and lists the newest matches with their thread ids", async () => {
    const { tool, searched } = reading(
      NO_THREAD,
      found([
        mail("m-1", "2026-11-01T00:00:00.000Z"),
        mail("m-2", "2026-11-05T00:00:00.000Z", { threadId: "thread-2" }),
      ]),
    );
    const result = (await tool.run(call({ query: " from:tanaka@example.com " }))) as {
      status: string;
      query: string;
      mails: { id: string; threadId: string; subject: string; snippet: string }[];
    };
    expect(searched).toEqual([{ query: "from:tanaka@example.com", limit: 20 }]);
    expect(result.status).toBe("found");
    expect(result.mails.map(({ id, threadId }) => [id, threadId])).toEqual([
      ["m-2", "thread-2"],
      ["m-1", "thread-1"],
    ]);
    expect(result.mails[0]).toMatchObject({ subject: "見積もりの件", snippet: "開頭 m-2" });
  });

  it("[reverse] a search that matches nothing returns an empty list, and a mailbox that is not connected says so", async () => {
    expect(await reading(NO_THREAD).tool.run(call({ query: "nothing" }))).toEqual({
      status: "found",
      query: "nothing",
      timeZone: "UTC",
      searchedAccounts: ["andy@gmail.com"],
      mails: [],
    });
    for (const kind of ["not_connected", "failed", "unsupported"] as const)
      expect(
        await reading({ kind: "thread", mails: [], account: "andy@gmail.com" }, { kind }).tool.run(
          call({ query: "x" }),
        ),
      ).toEqual({ status: kind });
  });

  it("[I-261215-gshp] gives each mail's time in the owner's time zone, so the three Tokyo-morning mails of 12-15 all read as that morning", async () => {
    const { tool } = reading(
      NO_THREAD,
      found([
        mail("testflight-494", "2026-12-15T00:07:53.000Z"),
        mail("apple-developer", "2026-12-14T19:05:04.000Z"),
        mail("testflight-493", "2026-12-14T16:45:49.000Z"),
        mail("github", "2026-12-14T12:36:59.000Z"),
      ]),
      "Asia/Tokyo",
    );
    const result = (await tool.run(call({ query: "in:inbox" }))) as {
      timeZone: string;
      mails: { id: string; receivedAt: string }[];
    };
    expect(result.timeZone).toBe("Asia/Tokyo");
    expect(result.mails.map(({ id, receivedAt }) => [id, receivedAt])).toEqual([
      ["testflight-494", "2026-12-15T09:07:53+09:00"],
      ["apple-developer", "2026-12-15T04:05:04+09:00"],
      ["testflight-493", "2026-12-15T01:45:49+09:00"],
      ["github", "2026-12-14T21:36:59+09:00"],
    ]);
  });

  it("[ADR-0335] says the owner's time zone is not known yet in both the search and the thread result, instead of naming UTC as theirs", async () => {
    const zone = await OwnerTimeZoneBook.open({
      store: {
        changes: async () => [],
        report: async () => ({ change: null, previous: null }),
      },
      scope: { ownerId: "owner", agentId: "agent" },
    });
    const { tool } = reading(
      {
        kind: "thread",
        account: "andy@gmail.com",
        mails: [mail("m-1", "2026-12-15T00:07:53.000Z")],
      },
      found([mail("m-1", "2026-12-15T00:07:53.000Z")]),
      zone,
    );
    for (const args of [{ query: "in:inbox" }, { threadId: "thread-1" }]) {
      const result = (await tool.run(call(args))) as {
        timeZone: string;
        mails: { receivedAt: string }[];
      };
      expect(result.timeZone).toBe("还不知道，这里的时间都按 UTC 给");
      expect(result.mails[0]?.receivedAt).toBe("2026-12-15T00:07:53+00:00");
    }
  });

  it("[I-261215-gshp] turns a time window in the owner's local time into exact Gmail seconds, never a date Gmail reads as Pacific time", async () => {
    const { tool, searched } = reading(NO_THREAD, found([]), "Asia/Tokyo");
    const result = await tool.run(call({ after: "2026-12-15", before: "2026-12-16" }));
    expect(searched).toEqual([{ query: "after:1797260400 before:1797346800", limit: 20 }]);
    expect(result).toMatchObject({ after: "2026-12-15", before: "2026-12-16" });
    await tool.run(call({ query: "from:apple.com", after: "2026-12-15T09:00" }));
    expect(searched[1]).toEqual({ query: "from:apple.com after:1797292800", limit: 20 });
  });

  it("[I-261215-gshp] says which mailboxes it searched and hands back where to continue when a mailbox has more matches", async () => {
    const { tool, searched } = reading(
      NO_THREAD,
      found([mail("m-1", "2026-12-15T00:00:00.000Z")], {
        searchedAccounts: ["andy@gmail.com", "andy@work.example"],
        more: [{ account: "andy@work.example", pageToken: "page-2" }],
      }),
    );
    expect(await tool.run(call({ query: "newer_than:1d" }))).toMatchObject({
      searchedAccounts: ["andy@gmail.com", "andy@work.example"],
      more: [{ account: "andy@work.example", pageToken: "page-2" }],
    });
    await tool.run(
      call({ query: "newer_than:1d", account: "andy@work.example", pageToken: "page-2" }),
    );
    expect(searched[1]).toEqual({
      query: "newer_than:1d",
      limit: 20,
      account: "andy@work.example",
      pageToken: "page-2",
    });
  });

  it("[I-261215-gshp] the tool description explains every argument it takes and every field a search result carries", async () => {
    const descriptor = mailReadDescriptor() as { description: string; parameters: object };
    const result = await reading(
      NO_THREAD,
      found([mail("m-1", "2026-12-14T19:05:04.000Z")], {
        searchedAccounts: ["andy@gmail.com"],
        unavailableAccounts: ["andy@work.example"],
        more: [{ account: "andy@gmail.com", pageToken: "page-2" }],
      }),
      "Asia/Tokyo",
    ).tool.run(call({ after: "2026-12-15", before: "2026-12-16", query: "in:inbox" }));
    const named = [
      ...Object.keys((descriptor.parameters as { properties: object }).properties),
      ...Object.keys(result),
      ...Object.keys((result as { more: object[] }).more[0] ?? {}),
    ];
    expect(named.filter((name) => !descriptor.description.includes(name))).toEqual([]);
  });

  it("[I-261215-gshp][reverse] a search that got everything has no more field", async () => {
    const result = await reading(
      NO_THREAD,
      found([mail("m-1", "2026-12-15T00:00:00.000Z")]),
    ).tool.run(call({ query: "x" }));
    expect(result).not.toHaveProperty("more");
  });

  it("is a read whose result counts as outside content", () => {
    const row = productionToolActionRegistry().forTool("mail_read");
    expect(row).toMatchObject({
      actionKind: "READ",
      sideEffect: "none",
      resultOrigin: "external",
      authorization: "read",
      executor: "owner_scoped",
    });
  });
});
