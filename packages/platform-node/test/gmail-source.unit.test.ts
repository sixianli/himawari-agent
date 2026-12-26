import {
  flatMailReader,
  ProactiveMailPermissionError,
  ProactiveSourceUnauthorizedError,
} from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import {
  buildMailMime,
  createGmailReader,
  createGmailSender,
  createGoogleOAuth,
  GMAIL_COMPOSE_SCOPE,
  GMAIL_READONLY_SCOPE,
  GMAIL_SCOPES,
  gmailItem,
  readGmailAccount,
  senderAddress,
} from "../src/gmail-source.ts";

interface Call {
  readonly url: string;
  readonly method: string;
  readonly body: string;
  readonly authorization: string | null;
}

function fakeGoogle(routes: (url: URL, call: Call) => Response | undefined) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const call = {
      url,
      method: init.method ?? "GET",
      body: typeof init.body === "string" ? init.body : "",
      authorization: new Headers(init.headers).get("authorization"),
    };
    calls.push(call);
    return routes(new URL(url), call) ?? new Response("{}", { status: 500 });
  };
  return { calls, fetch };
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

const message = (id: string, labels: string[], from = "Bank <info@smbc.co.jp>") => ({
  id,
  threadId: `t-${id}`,
  labelIds: labels,
  snippet: `snippet ${id}`,
  internalDate: String(Date.parse("2026-11-04T00:00:00.000Z") + Number(id.replace(/\D/gu, ""))),
  payload: {
    mimeType: "text/plain",
    headers: [
      { name: "From", value: from },
      { name: "Subject", value: `subject ${id}` },
    ],
    body: { size: 10, data: Buffer.from(`body ${id}`).toString("base64url") },
  },
});

function google(options: { history?: number; grant?: "ok" | "invalid" } = {}) {
  return fakeGoogle((url, call) => {
    if (url.href === "https://oauth2.googleapis.com/token") {
      if (options.grant === "invalid") return json({ error: "invalid_grant" }, 400);
      expect(call.body).toContain("grant_type=refresh_token");
      return json({ access_token: "access-1", expires_in: 3600 });
    }
    if (call.authorization !== "Bearer access-1") return json({}, 401);
    if (url.pathname.endsWith("/history")) {
      if (options.history === 404) return json({ error: { code: 404 } }, 404);
      return json({
        history: [
          { messagesAdded: [{ message: { id: "m1" } }, { message: { id: "m2" } }] },
          { messagesAdded: [{ message: { id: "m1" } }] },
        ],
        historyId: "900",
      });
    }
    if (url.pathname.endsWith("/profile")) return json({ historyId: "777" });
    if (url.pathname.endsWith("/messages") && !url.pathname.includes("/messages/"))
      return json({ messages: [{ id: "m1" }, { id: "m3" }] });
    const id = url.pathname.split("/").at(-1) ?? "";
    if (id === "m1") return json(message("m1", ["INBOX", "CATEGORY_UPDATES"]));
    if (id === "m2") return json(message("m2", ["SENT"], "Andy <andy@example.com>"));
    if (id === "m3") return json(message("m3", ["INBOX", "CATEGORY_PROMOTIONS"]));
    return undefined;
  });
}

const oauth = (fetch: (url: string, init: RequestInit) => Promise<Response>) =>
  createGoogleOAuth({
    clientId: "client-1",
    clientSecret: "secret-1",
    redirectUri: "https://himawari.example/api/proactive/v1/google/callback",
    fetch,
  });

const input = (cursor: string | null, unseen = async (ids: readonly string[]) => ids) => ({
  token: "refresh-1",
  cursor,
  since: "2026-11-01T01:00:00.000Z",
  signal: new AbortController().signal,
  unseen,
});

describe("[PG-11] Gmail read-only source", () => {
  it("[PG-11] reads only new messages from history, skips already judged ids and moves the cursor", async () => {
    const fake = google();
    const reader = flatMailReader(
      createGmailReader({ oauth: oauth(fake.fetch), fetch: fake.fetch }),
    );
    const result = await reader.fetch(input("500", async (ids) => ids.filter((id) => id !== "m9")));
    expect(result).toMatchObject({ kind: "items", cursor: "900" });
    if (result.kind !== "items") throw new Error("expected items");
    expect(result.items.map(({ messageId, sentByOwner }) => ({ messageId, sentByOwner }))).toEqual([
      { messageId: "m1", sentByOwner: false },
      { messageId: "m2", sentByOwner: true },
    ]);
    expect(result.items[0]).toMatchObject({
      fromAddress: "info@smbc.co.jp",
      categories: ["updates"],
      link: "https://mail.google.com/mail/u/0/#all/t-m1",
    });
    const reads = fake.calls.filter(({ url }) => url.includes("/messages/"));
    expect(reads).toHaveLength(2);
    expect(reads.every(({ url }) => url.includes("format=full"))).toBe(true);
    expect(result.items.map(({ body, bodyUnavailable }) => ({ body, bodyUnavailable }))).toEqual([
      { body: "body m1", bodyUnavailable: false },
      { body: "body m2", bodyUnavailable: false },
    ]);
  });

  it("[PG-11] falls back to the last three days when the history id is too old", async () => {
    const fake = google({ history: 404 });
    const reader = flatMailReader(
      createGmailReader({ oauth: oauth(fake.fetch), fetch: fake.fetch }),
    );
    const result = await reader.fetch(input("1"));
    expect(result).toMatchObject({ kind: "items", cursor: "777" });
    const list = fake.calls.find(({ url }) => /\/messages\?/u.test(url));
    expect(new URL(list?.url ?? "https://x").searchParams.get("q")).toBe(
      `after:${Date.parse("2026-11-01T01:00:00.000Z") / 1000}`,
    );
    if (result.kind !== "items") throw new Error("expected items");
    expect(result.items.map(({ messageId, categories }) => [messageId, categories])).toEqual([
      ["m1", ["updates"]],
      ["m3", ["promotions"]],
    ]);
  });

  it("[PG-11] reports a revoked refresh token as unauthorized", async () => {
    const fake = google({ grant: "invalid" });
    const reader = flatMailReader(
      createGmailReader({ oauth: oauth(fake.fetch), fetch: fake.fetch }),
    );
    expect(await reader.fetch(input("500"))).toEqual({ kind: "unauthorized" });
  });

  it("[PG-11] asks for offline read and compose access and revokes the token", async () => {
    const fake = fakeGoogle((url) =>
      url.pathname === "/revoke"
        ? json({})
        : json({
            refresh_token: "refresh-new",
            access_token: "access-new",
            scope: GMAIL_SCOPES,
          }),
    );
    const client = oauth(fake.fetch);
    const url = new URL(client.authorizationUrl("state-1"));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "client-1",
      response_type: "code",
      access_type: "offline",
      prompt: "consent select_account",
      state: "state-1",
      scope: `${GMAIL_READONLY_SCOPE} ${GMAIL_COMPOSE_SCOPE}`,
    });
    expect(await client.exchange("code-1")).toMatchObject({
      refreshToken: "refresh-new",
      accessToken: "access-new",
    });
    expect(fake.calls[0]?.body).toContain("grant_type=authorization_code");
    expect(await client.revoke("refresh-new")).toBe(true);
    expect(fake.calls[1]).toMatchObject({ url: "https://oauth2.googleapis.com/revoke" });
  });

  it("tells what the owner granted from Google's own answer, asking Google once after a restart", async () => {
    const fake = fakeGoogle(() =>
      json({ access_token: "access-new", scope: GMAIL_READONLY_SCOPE }),
    );
    const client = oauth(fake.fetch);
    expect(await client.grantedScopes("refresh-kept")).toEqual([GMAIL_READONLY_SCOPE]);
    expect(await client.grantedScopes("refresh-kept")).toEqual([GMAIL_READONLY_SCOPE]);
    expect(fake.calls).toHaveLength(1);
    const silent = oauth(fakeGoogle(() => json({ access_token: "access-new" })).fetch);
    expect(await silent.grantedScopes("refresh-kept")).toEqual([]);
  });

  it("[PG-10] never calls the Calendar API or any Gmail write endpoint", async () => {
    const fake = google();
    const reader = flatMailReader(
      createGmailReader({ oauth: oauth(fake.fetch), fetch: fake.fetch }),
    );
    await reader.fetch(input("500"));
    await reader.fetch(input(null));
    expect(fake.calls.length).toBeGreaterThan(0);
    for (const call of fake.calls) {
      expect(call.url).not.toContain("calendar");
      if (call.url.startsWith("https://gmail.googleapis.com/")) expect(call.method).toBe("GET");
    }
  });

  it("reads a whole thread with one read-only call, including the owner's own reply", async () => {
    const fake = fakeGoogle((url, call) => {
      if (url.href === "https://oauth2.googleapis.com/token")
        return json({ access_token: "access-1", expires_in: 3600 });
      if (call.authorization !== "Bearer access-1") return json({}, 401);
      if (url.pathname.endsWith("/threads/t-1"))
        return json({
          messages: [
            { ...message("m1", ["INBOX"]), threadId: "t-1" },
            { ...message("m2", ["SENT"], "Andy <andy@example.com>"), threadId: "t-1" },
          ],
        });
      if (url.pathname.endsWith("/threads/missing")) return json({ error: { code: 404 } }, 404);
      return undefined;
    });
    const reader = flatMailReader(
      createGmailReader({ oauth: oauth(fake.fetch), fetch: fake.fetch }),
    );
    const signal = new AbortController().signal;
    if (!reader.thread) throw new Error("expected a thread reader");
    const thread = await reader.thread({ token: "refresh-1", threadId: "t-1", signal });
    expect(thread?.map(({ messageId, sentByOwner }) => [messageId, sentByOwner])).toEqual([
      ["m1", false],
      ["m2", true],
    ]);
    expect(thread?.[0]?.body).toBe("body m1");
    expect(
      await reader.thread({ token: "refresh-1", threadId: "missing", signal }),
    ).toBeUndefined();
    const gmailCalls = fake.calls.filter(({ url }) =>
      url.startsWith("https://gmail.googleapis.com/"),
    );
    expect(gmailCalls.map(({ url }) => new URL(url).search)).toEqual([
      "?format=full",
      "?format=full",
    ]);
    for (const call of gmailCalls) expect(call.method).toBe("GET");
  });

  it("reads one message by its number, and says nothing is there when it was deleted or thrown away", async () => {
    const fake = fakeGoogle((url) => {
      if (url.href === "https://oauth2.googleapis.com/token")
        return json({ access_token: "access-1", expires_in: 3600 });
      if (url.pathname.endsWith("/messages/m1")) return json(message("m1", ["INBOX"]));
      if (url.pathname.endsWith("/messages/m2")) return json(message("m2", ["TRASH"]));
      if (url.pathname.endsWith("/messages/m3")) return json({}, 500);
      return json({}, 404);
    });
    const reader = flatMailReader(
      createGmailReader({ oauth: oauth(fake.fetch), fetch: fake.fetch }),
    );
    const read = (messageId: string) =>
      reader.message?.({
        token: "refresh-1",
        messageId,
        signal: new AbortController().signal,
      });
    expect(await read("m1")).toMatchObject({ messageId: "m1", body: "body m1" });
    expect(await read("m2")).toBeUndefined();
    expect(await read("missing")).toBeUndefined();
    await expect(read("m3")).rejects.toThrow();
    for (const call of fake.calls.filter(({ url }) => url.includes("gmail.googleapis.com")))
      expect(call.method).toBe("GET");
  });

  it("searches the mailbox with the owner's Gmail query using read-only calls", async () => {
    const fake = fakeGoogle((url, call) => {
      if (url.href === "https://oauth2.googleapis.com/token")
        return json({ access_token: "access-1", expires_in: 3600 });
      if (call.authorization !== "Bearer access-1") return json({}, 401);
      if (
        url.pathname.endsWith("/messages") &&
        url.searchParams.get("q") === "from:tanaka" &&
        url.searchParams.get("pageToken") === "page-2"
      )
        return json({ messages: [{ id: "m3" }] });
      if (url.pathname.endsWith("/messages") && url.searchParams.get("q") === "from:tanaka")
        return json({ messages: [{ id: "m1" }, { id: "m2" }], nextPageToken: "page-2" });
      if (url.pathname.endsWith("/messages")) return json({});
      if (url.pathname.endsWith("/messages/m1")) return json(message("m1", ["INBOX"]));
      if (url.pathname.endsWith("/messages/m2")) return json(message("m2", ["SENT"]));
      if (url.pathname.endsWith("/messages/m3")) return json(message("m3", ["INBOX"]));
      return undefined;
    });
    const reader = flatMailReader(
      createGmailReader({ oauth: oauth(fake.fetch), fetch: fake.fetch }),
    );
    const signal = new AbortController().signal;
    if (!reader.search) throw new Error("expected a search reader");
    const found = await reader.search({
      token: "refresh-1",
      query: "from:tanaka",
      limit: 5,
      signal,
    });
    expect(found.items.map(({ messageId, sentByOwner }) => [messageId, sentByOwner])).toEqual([
      ["m1", false],
      ["m2", true],
    ]);
    expect(found.nextPageToken).toBe("page-2");
    const next = await reader.search({
      token: "refresh-1",
      query: "from:tanaka",
      limit: 5,
      pageToken: "page-2",
      signal,
    });
    expect(next.items.map(({ messageId }) => messageId)).toEqual(["m3"]);
    expect(next.nextPageToken).toBeNull();
    expect(await reader.search({ token: "refresh-1", query: "nothing", limit: 5, signal })).toEqual(
      { items: [], nextPageToken: null },
    );
    const gmailCalls = fake.calls.filter(({ url }) =>
      url.startsWith("https://gmail.googleapis.com/"),
    );
    expect(new URL(gmailCalls[0]?.url ?? "").searchParams.get("maxResults")).toBe("5");
    expect(new URL(gmailCalls[1]?.url ?? "").searchParams.get("format")).toBe("metadata");
    for (const call of gmailCalls) expect(call.method).toBe("GET");
  });

  it("[I-130] a search or thread read Gmail refuses with 401 is told apart from other failures, so only an expired sign-in asks the owner to reconnect", async () => {
    let status = 401;
    const fake = fakeGoogle((url) => {
      if (url.href === "https://oauth2.googleapis.com/token")
        return json({ access_token: "access-1", expires_in: 3600 });
      return json({}, status);
    });
    const reader = flatMailReader(
      createGmailReader({ oauth: oauth(fake.fetch), fetch: fake.fetch }),
    );
    const signal = new AbortController().signal;
    if (!reader.search || !reader.thread) throw new Error("expected search and thread readers");
    const input = { token: "refresh-1", query: "from:tanaka", limit: 5, signal };
    await expect(reader.search(input)).rejects.toBeInstanceOf(ProactiveSourceUnauthorizedError);
    await expect(
      reader.thread({ token: "refresh-1", threadId: "t1", signal }),
    ).rejects.toBeInstanceOf(ProactiveSourceUnauthorizedError);
    status = 503;
    const failed = await reader.search(input).catch((error: unknown) => error);
    expect(failed).not.toBeInstanceOf(ProactiveSourceUnauthorizedError);
    expect(String(failed)).toContain("GOOGLE_SEARCH_503");
  });

  it("[PG-11] reads the connected account address from the Gmail profile", async () => {
    const fake = fakeGoogle((url, call) =>
      url.pathname.endsWith("/profile") && call.authorization === "Bearer access-new"
        ? json({ emailAddress: "Andy@Example.com", historyId: "1" })
        : json({}, 401),
    );
    expect(await readGmailAccount({ accessToken: "access-new", fetch: fake.fetch })).toBe(
      "andy@example.com",
    );
    await expect(readGmailAccount({ accessToken: "wrong", fetch: fake.fetch })).rejects.toThrow(
      "GOOGLE_UNAUTHORIZED",
    );
  });

  it("[PG-11] drops drafts and archived mail and parses sender addresses", () => {
    expect(gmailItem(message("m5", ["DRAFT", "SENT"]))).toBeUndefined();
    expect(gmailItem(message("m6", ["CATEGORY_UPDATES"]))).toBeUndefined();
    expect(senderAddress('"区役所" <Info@City.Shinjuku.LG.JP>')).toBe("info@city.shinjuku.lg.jp");
    expect(senderAddress("plain@example.com")).toBe("plain@example.com");
  });
});

describe("sending mail", () => {
  const mail = {
    to: ["tanaka@example.com"],
    cc: [],
    subject: "見積もりの件",
    body: "田中様\n\nよろしくお願いします。",
    threadId: null,
  };
  const sendFake = (options: { sendStatus?: number; sendBody?: unknown } = {}) =>
    fakeGoogle((url, call) => {
      if (url.href === "https://oauth2.googleapis.com/token")
        return json({ access_token: "access-1", expires_in: 3600 });
      if (call.authorization !== "Bearer access-1") return json({}, 401);
      if (url.pathname.endsWith("/messages/send"))
        return json(
          options.sendBody ?? { id: "sent-1", threadId: "thread-9" },
          options.sendStatus ?? 200,
        );
      if (url.pathname.endsWith("/threads/t-1"))
        return json({
          messages: [
            { payload: { headers: [{ name: "Message-ID", value: "<a@x>" }] } },
            {
              payload: {
                headers: [
                  { name: "Message-ID", value: "<b@x>" },
                  { name: "References", value: "<a@x>" },
                ],
              },
            },
          ],
        });
      return undefined;
    });
  const sender = (fake: ReturnType<typeof sendFake>) =>
    createGmailSender({ oauth: oauth(fake.fetch), fetch: fake.fetch });
  const sentRaw = (fake: ReturnType<typeof sendFake>) => {
    const call = fake.calls.find(({ url }) => url.endsWith("/messages/send"));
    return {
      call,
      body: JSON.parse(call?.body ?? "{}") as { raw: string; threadId?: string },
    };
  };

  it("posts one base64url MIME message with UTF-8 subject and body and returns the Gmail ids", async () => {
    const fake = sendFake();
    const signal = new AbortController().signal;
    expect(await sender(fake).send({ token: "refresh-1", mail, signal })).toEqual({
      messageId: "sent-1",
      threadId: "thread-9",
    });
    const { call, body } = sentRaw(fake);
    expect(call?.method).toBe("POST");
    expect(call?.authorization).toBe("Bearer access-1");
    expect(body.threadId).toBeUndefined();
    const mime = Buffer.from(body.raw, "base64url").toString("utf8");
    const [head, ...rest] = mime.split("\r\n\r\n");
    expect(head).toContain("To: tanaka@example.com");
    expect(head).not.toContain("Cc:");
    expect(head).toMatch(/Subject: =\?UTF-8\?B\?/u);
    expect(head).not.toContain("In-Reply-To");
    expect(Buffer.from(rest.join("").replace(/\s/gu, ""), "base64").toString("utf8")).toBe(
      mail.body,
    );
  });

  it("replies inside the thread with In-Reply-To and References taken from its last message", async () => {
    const fake = sendFake({ sendBody: { id: "sent-2", threadId: "t-1" } });
    const signal = new AbortController().signal;
    await sender(fake).send({
      token: "refresh-1",
      mail: { ...mail, subject: "Re: hi", threadId: "t-1" },
      signal,
    });
    const { body } = sentRaw(fake);
    expect(body.threadId).toBe("t-1");
    const head = Buffer.from(body.raw, "base64url").toString("utf8").split("\r\n\r\n")[0];
    expect(head).toContain("In-Reply-To: <b@x>");
    expect(head).toContain("References: <a@x> <b@x>");
    expect(head).toContain("Subject: Re: hi");
  });

  it("[reverse] a read-only grant is reported as missing permission and never as a lost connection", async () => {
    const fake = sendFake({
      sendStatus: 403,
      sendBody: {
        error: {
          code: 403,
          message: "Request had insufficient authentication scopes.",
          status: "PERMISSION_DENIED",
        },
      },
    });
    await expect(
      sender(fake).send({ token: "refresh-1", mail, signal: new AbortController().signal }),
    ).rejects.toBeInstanceOf(ProactiveMailPermissionError);
  });

  it("[reverse] a revoked token is unauthorized, and other failures are plain errors that are not retried", async () => {
    const revoked = fakeGoogle(() => json({ error: "invalid_grant" }, 400));
    await expect(
      sender(revoked as never).send({
        token: "refresh-1",
        mail,
        signal: new AbortController().signal,
      }),
    ).rejects.toBeInstanceOf(ProactiveSourceUnauthorizedError);
    const broken = sendFake({ sendStatus: 500 });
    await expect(
      sender(broken).send({ token: "refresh-1", mail, signal: new AbortController().signal }),
    ).rejects.not.toBeInstanceOf(ProactiveMailPermissionError);
    expect(broken.calls.filter(({ url }) => url.endsWith("/messages/send"))).toHaveLength(1);
  });

  it("[reverse] refuses addresses and subjects that could inject headers before any request", () => {
    for (const bad of [
      { ...mail, to: ["a@b.com\r\nBcc: x@y.com"] },
      { ...mail, to: ["a@b.com, c@d.com"] },
      { ...mail, to: [] },
      { ...mail, subject: "x\r\nBcc: y@z.com" },
    ])
      expect(() => buildMailMime(bad, null)).toThrow();
  });

  it("builds multipart/mixed with the exact bytes and an encoded non-ASCII file name", () => {
    const bytes = Uint8Array.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    const raw = buildMailMime(
      {
        ...mail,
        attachments: [{ name: "見積書.pdf", mediaType: "application/pdf", bytes }],
      },
      null,
    );
    const text = raw;
    const boundary = /boundary="([^"]+)"/u.exec(text)?.[1];
    expect(text).toContain("Content-Type: multipart/mixed");
    expect(boundary).toBeTruthy();
    expect(text).toContain("Content-Type: text/plain; charset=UTF-8");
    expect(text).toContain("Content-Type: application/pdf");
    expect(text).toContain("filename*=UTF-8''%E8%A6%8B%E7%A9%8D%E6%9B%B8.pdf");
    expect(text).toContain("Content-Transfer-Encoding: base64");
    expect(text).toContain(Buffer.from(bytes).toString("base64"));
    expect(text.trimEnd().endsWith(`--${boundary}--`)).toBe(true);
  });

  it("[reverse] a mail without attachments stays single-part and a bad media type is refused", () => {
    const plain = buildMailMime(mail, null);
    expect(plain).not.toContain("multipart");
    expect(() =>
      buildMailMime(
        {
          ...mail,
          attachments: [
            { name: "a.txt", mediaType: "text/plain\r\nBcc: x@y.com", bytes: new Uint8Array(1) },
          ],
        },
        null,
      ),
    ).toThrow();
  });
});
