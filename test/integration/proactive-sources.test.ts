import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createProactiveSeal,
  defineProactiveSources,
  type FlatMailReader,
  fixedTimeZone,
  GMAIL_SOURCE,
  limitedSourceReader,
  type MailInboxPort,
  mailReader,
  PROACTIVE_SOURCES,
  type ProactiveMail,
  ProactiveMailCheckService,
  ProactiveMailPermissionError,
  type ProactiveMailReadFailure,
  type ProactiveMailSender,
  type ProactiveSource,
  type ProactiveSourceDefinition,
  type ProactiveSourceLimitHit,
  type ProactiveSourceRegistry,
  ProactiveSourceUnauthorizedError,
  proactiveSourceDefinitionProblems,
  readProactiveOverview,
  recordProactiveProgramEntry,
} from "@himawari-agent/application";
import { CALIBRATION_GROUPS, CALIBRATION_MAIL_SOURCE } from "@himawari-agent/calibration";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import {
  buildPortableExport,
  DataExportError,
  importPortableExport,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { createDataExportTextPolicy } from "@himawari-agent/platform-node";
import { DeterministicIdGenerator, ManualClock } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { createProactivePushSource } from "../../apps/agent-service/src/production-proactive.ts";
import { newProtector, openSide } from "./data-export-fixture.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-proactive-sources");
const AGENT_ID = createAgentId("agent-proactive-sources");
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const TIME_ZONE = "Asia/Tokyo";
const NOV_4_10AM_JST = "2026-11-04T01:00:00.000Z";
const PASSPHRASE = "测试口令-correct horse battery staple";

const NOTES_SOURCE = Object.freeze({ ...GMAIL_SOURCE, name: "test_notes", trust: "owner" });
const FEED_SOURCE = Object.freeze({
  ...GMAIL_SOURCE,
  name: "test_feed",
  intake: "written_by_program",
  trust: "owner",
  latestDeliveryMs: 86_400_000,
});
const NOTES = NOTES_SOURCE.name as ProactiveSource;
const FEED = FEED_SOURCE.name as ProactiveSource;
const fakeDefinitions = [GMAIL_SOURCE, NOTES_SOURCE, FEED_SOURCE] as unknown as readonly [
  ProactiveSourceDefinition<string, never>,
];
const registry = defineProactiveSources(
  fakeDefinitions,
) as unknown as ProactiveSourceRegistry<ProactiveSource>;

function mail(
  source: ProactiveSource,
  messageId: string,
  overrides: Partial<ProactiveMail> = {},
): ProactiveMail {
  return {
    source,
    messageId,
    threadId: `thread-${messageId}`,
    from: "Friend <friend@gmail.com>",
    fromAddress: "friend@gmail.com",
    subject: "週末どうする？",
    snippet: "土曜日に会える？",
    link: `https://mail.google.com/mail/u/0/#all/${messageId}`,
    receivedAt: "2026-11-04T00:30:00.000Z",
    categories: [],
    sentByOwner: false,
    body: null,
    bodyTruncated: false,
    bodyUnavailable: false,
    attachments: [],
    ...overrides,
  };
}

describe("[iOS-7] proactive source registry", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const repositories: SqliteProductStateRepository[] = [];
  afterEach(async () => {
    await Promise.all(repositories.splice(0).map((repository) => repository.close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function harness(options: { registered?: boolean } = {}) {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-proactive-sources-"));
    directories.push(stateRoot);
    const databasePath = path.join(stateRoot, "product.sqlite");
    const database = await openMigratedDatabase(databasePath);
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database.close();
    const clock = new ManualClock(NOV_4_10AM_JST);
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => clock.now(),
      ...(options.registered === false
        ? {}
        : {
            proactiveSources: registry.definitions.map(({ name, safetyLimits }) => ({
              name,
              safetyLimits,
            })),
          }),
    });
    repositories.push(repository);
    const store = repository.proactive();
    const ids = new DeterministicIdGenerator();
    const protector = newProtector();
    const payloadStore = repository.payloadStore(OWNER_ID, AGENT_ID);
    const seal = createProactiveSeal({ payloads: payloadStore, protector, ids });
    await store.writeSettings({
      ...scope,
      enabled: true,
      quietHours: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "23:00", end: "07:00" }],
      importantSenders: [],
      now: clock.now(),
    });
    const connect = async (
      source: ProactiveSource,
      extra: { email?: string; key?: string; token?: string } = {},
    ) =>
      store.saveConnection({
        ...scope,
        connection: {
          source,
          ...(extra.key ? { accountKey: extra.key } : {}),
          accountRef: await seal.seal({
            ...scope,
            text: extra.email ?? "andy@example.com",
            at: clock.now(),
          }),
          tokenRef: await seal.seal({
            ...scope,
            text: extra.token ?? "refresh-token",
            at: clock.now(),
          }),
          cursor: extra.key ? `cursor-${extra.key}` : "cursor-1",
          status: "connected",
          connectedAt: clock.now(),
          updatedAt: clock.now(),
        },
      });
    const checker = (
      source: ProactiveSource,
      extra: {
        limits?: ProactiveSourceLimitHit[];
        perCheckMs?: number;
        accept?: () => boolean;
        search?: FlatMailReader["search"];
        message?: FlatMailReader["message"];
        sender?: ProactiveMailSender;
        onReadFailed?: (failure: ProactiveMailReadFailure) => void;
      } = {},
    ) => {
      const reader: FlatMailReader & {
        items: ProactiveMail[];
        nextCursor: string | null;
        byToken: Record<string, ProactiveMail[]>;
        cursors: (string | null)[];
      } = {
        source,
        items: [],
        nextCursor: "cursor-2",
        byToken: {},
        cursors: [],
        async fetch(input) {
          reader.cursors.push(input.cursor);
          return {
            kind: "items" as const,
            items: reader.byToken[input.token] ?? reader.items,
            cursor:
              reader.nextCursor !== null && input.token in reader.byToken
                ? `${reader.nextCursor}-${input.token}`
                : reader.nextCursor,
          };
        },
        ...(extra.search ? { search: extra.search } : {}),
        ...(extra.message ? { message: extra.message } : {}),
      };
      const limits = extra.limits;
      const submitted: Parameters<MailInboxPort["submit"]>[0][] = [];
      const service = new ProactiveMailCheckService({
        scope,
        store,
        seal,
        reader: limitedSourceReader({
          reader: mailReader(reader),
          scope,
          store,
          clock,
          timeZone: fixedTimeZone(TIME_ZONE),
          ...(limits ? { onLimit: (hit: ProactiveSourceLimitHit) => limits.push(hit) } : {}),
        }),
        ...(extra.sender ? { sender: extra.sender } : {}),
        inbox: {
          submit: async (input) => {
            const accepted = extra.accept?.() ?? true;
            if (accepted) submitted.push(input);
            return { accepted };
          },
        },
        perCheckMs: extra.perCheckMs ?? 180_000,
        timeZone: fixedTimeZone(TIME_ZONE),
        clock,
        ids,
        ...(extra.onReadFailed ? { onReadFailed: extra.onReadFailed } : {}),
      });
      return { reader, service, submitted };
    };
    const overview = (source: ProactiveSource) =>
      readProactiveOverview({
        scope,
        source,
        store,
        seal,
        timeZone: fixedTimeZone(TIME_ZONE),
        dailyCostMicros: 1_000_000,
        now: clock.now(),
      });
    const query = (sql: string, ...parameters: unknown[]) => {
      const opened = openQualifiedDatabase(databasePath);
      try {
        return opened.prepare(sql).all(...parameters) as Record<string, unknown>[];
      } finally {
        opened.close();
      }
    };
    const exec = (sql: string) => {
      const opened = openQualifiedDatabase(databasePath);
      try {
        opened.exec(sql);
      } finally {
        opened.close();
      }
    };
    const entry = (
      input: Parameters<typeof recordProactiveProgramEntry>[1],
      through: typeof store = store,
    ) =>
      recordProactiveProgramEntry(
        { scope, store: through, seal, clock, ids, timeZone: fixedTimeZone(TIME_ZONE), registry },
        input,
      );
    const exported = async () => {
      const opened = openQualifiedDatabase(databasePath);
      try {
        return await buildPortableExport({
          database: opened,
          scope,
          migrationSequence: (await loadBundledMigrations()).length,
          protector,
          policy: createDataExportTextPolicy(),
          now: () => clock.now(),
          sealPassphrase: PASSPHRASE,
          withEvidence: true,
        });
      } finally {
        opened.close();
      }
    };
    return {
      clock,
      store,
      seal,
      connect,
      checker,
      overview,
      query,
      exec,
      entry,
      exported,
      pushes: createProactivePushSource({ scope, store, seal }),
    };
  }

  it("[I-130] a mail search that fails once is retried by Himawari, and one that keeps failing is reported to developers, not handed to the owner", async () => {
    const h = await harness();
    await h.connect(NOTES);
    const failures: ProactiveMailReadFailure[] = [];
    let calls = 0;
    const flaky = h.checker(NOTES, {
      search: async () => {
        calls += 1;
        if (calls === 1) throw new Error("GOOGLE_SEARCH_503");
        return { items: [mail(NOTES, "note-1")], nextPageToken: null };
      },
      onReadFailed: (failure) => failures.push(failure),
    });
    const found = await flaky.service.searchMail("from:friend", 20, new AbortController().signal);
    expect(found).toMatchObject({ kind: "found", mails: [{ messageId: "note-1" }] });
    expect(calls).toBe(2);
    expect(failures).toEqual([]);

    const broken = h.checker(NOTES, {
      search: async () => {
        throw new Error("GOOGLE_SEARCH_500");
      },
      onReadFailed: (failure) => failures.push(failure),
    });
    expect(
      await broken.service.searchMail("from:friend", 20, new AbortController().signal),
    ).toEqual({ kind: "failed" });
    expect(failures).toEqual([
      expect.objectContaining({ source: NOTES, operation: "search", attempts: 2 }),
    ]);
    expect((await h.store.readConnection({ ...scope, source: NOTES }))?.status).toBe("connected");
  });

  it("[I-130][reverse] a mail search refused because the sign-in expired asks the owner to reconnect and is not retried or reported", async () => {
    const h = await harness();
    await h.connect(NOTES);
    const failures: ProactiveMailReadFailure[] = [];
    let calls = 0;
    const expired = h.checker(NOTES, {
      search: async () => {
        calls += 1;
        throw new ProactiveSourceUnauthorizedError();
      },
      onReadFailed: (failure) => failures.push(failure),
    });
    expect(
      await expired.service.searchMail("from:friend", 20, new AbortController().signal),
    ).toEqual({ kind: "not_connected" });
    expect(calls).toBe(1);
    expect(failures).toEqual([]);
    expect((await h.store.readConnection({ ...scope, source: NOTES }))?.status).toBe(
      "needs_reconnect",
    );
  });

  it("[MAIL-4] sends one letter through the connected mailbox with the stored token, and never retries a send", async () => {
    const h = await harness();
    await h.connect(NOTES);
    const letter = { to: ["a@example.com"], cc: [], subject: "s", body: "b", threadId: null };
    const sends: string[] = [];
    const ok = h.checker(NOTES, {
      sender: {
        async send({ token, mail }) {
          sends.push(`${token}:${mail.subject}`);
          return { messageId: "m-1", threadId: "t-1" };
        },
      },
    });
    expect(await ok.service.sendMail(letter, new AbortController().signal)).toEqual({
      kind: "sent",
      messageId: "m-1",
      threadId: "t-1",
      account: "andy@example.com",
    });
    expect(sends).toHaveLength(1);

    const failures: ProactiveMailReadFailure[] = [];
    let attempts = 0;
    const broken = h.checker(NOTES, {
      sender: {
        async send() {
          attempts += 1;
          throw new Error("GOOGLE_SEND_500");
        },
      },
      onReadFailed: (failure) => failures.push(failure),
    });
    expect(await broken.service.sendMail(letter, new AbortController().signal)).toEqual({
      kind: "failed",
    });
    expect(attempts).toBe(1);
    expect(failures).toEqual([expect.objectContaining({ operation: "send", attempts: 1 })]);
  });

  it("[MAIL-5][reverse] a read-only grant says needs_permission and keeps the connection, an expired sign-in asks to reconnect, and no connection or no sender sends nothing", async () => {
    const h = await harness();
    const letter = { to: ["a@example.com"], cc: [], subject: "s", body: "b", threadId: null };
    const signal = new AbortController().signal;
    let calls = 0;
    const counting = (error: Error) => ({
      async send() {
        calls += 1;
        throw error;
      },
    });
    expect(
      await h.checker(NOTES, { sender: counting(new Error("x")) }).service.sendMail(letter, signal),
    ).toEqual({ kind: "not_connected" });
    expect(calls).toBe(0);
    await h.connect(NOTES);
    expect(await h.checker(NOTES).service.sendMail(letter, signal)).toEqual({
      kind: "unsupported",
    });
    expect(
      await h
        .checker(NOTES, { sender: counting(new ProactiveMailPermissionError()) })
        .service.sendMail(letter, signal),
    ).toEqual({ kind: "needs_permission" });
    expect((await h.store.readConnection({ ...scope, source: NOTES }))?.status).toBe("connected");
    expect(
      await h
        .checker(NOTES, { sender: counting(new ProactiveSourceUnauthorizedError()) })
        .service.sendMail(letter, signal),
    ).toEqual({ kind: "not_connected" });
    expect((await h.store.readConnection({ ...scope, source: NOTES }))?.status).toBe(
      "needs_reconnect",
    );
    expect(calls).toBe(2);
  });

  it("[iOS-7] registers Gmail alone, with every pipeline fact filled in", () => {
    expect(PROACTIVE_SOURCES.names).toEqual(["gmail"]);
    for (const definition of PROACTIVE_SOURCES.definitions)
      expect(proactiveSourceDefinitionProblems(definition)).toEqual([]);
    expect(PROACTIVE_SOURCES.get("gmail")).toMatchObject({
      intake: "reader",
      trust: "external",
      latestDeliveryMs: null,
    });
    expect(PROACTIVE_SOURCES.has("test_notes")).toBe(false);
  });

  it("[iOS-7] calibration reads the registered Gmail source name and knows every registered evaluation group", () => {
    expect(CALIBRATION_MAIL_SOURCE).toBe(GMAIL_SOURCE.name);
    for (const definition of PROACTIVE_SOURCES.definitions)
      for (const group of definition.evaluation.calibrationGroups)
        expect(CALIBRATION_GROUPS).toContain(group);
  });

  it("[iOS-7][reverse] refuses a source without a trust mark, with a bad name, or registered twice", () => {
    const { trust: _trust, ...withoutTrust } = NOTES_SOURCE;
    expect(proactiveSourceDefinitionProblems(withoutTrust)).toEqual(["trust"]);
    expect(() => defineProactiveSources([withoutTrust as never])).toThrow(
      /PROACTIVE_SOURCE_INVALID test_notes: trust/u,
    );
    expect(() => defineProactiveSources([{ ...NOTES_SOURCE, name: "Bad Name" } as never])).toThrow(
      /PROACTIVE_SOURCE_INVALID Bad Name: name/u,
    );
    expect(() => defineProactiveSources([NOTES_SOURCE as never, NOTES_SOURCE as never])).toThrow(
      /PROACTIVE_SOURCE_DUPLICATE test_notes/u,
    );
    expect(
      proactiveSourceDefinitionProblems({
        ...NOTES_SOURCE,
        safetyLimits: {
          ...NOTES_SOURCE.safetyLimits,
          perCheck: { defaultLimit: 500, minimum: 1, maximum: 501 },
        },
      }),
    ).toEqual(["safetyLimits.perCheck"]);
    expect(
      proactiveSourceDefinitionProblems({
        ...NOTES_SOURCE,
        safetyLimits: { ...NOTES_SOURCE.safetyLimits, perDay: undefined },
        evaluation: { calibrationGroups: [] },
      }),
    ).toEqual(["safetyLimits.perDay", "evaluation"]);
  });

  it("[iOS-7] a newly registered source hands each new item to the inbox and records it, so the next check hands nothing again", async () => {
    const h = await harness();
    await h.connect(NOTES);
    const notes = h.checker(NOTES);
    notes.reader.items = [mail(NOTES, "note-1", { subject: "牙医", snippet: "明天十点看牙" })];
    expect(await notes.service.run()).toMatchObject({
      scenario: "test_notes",
      verdict: "silent",
      reasonCode: "HANDED_TO_INBOX",
      pushSourceKey: null,
    });
    expect(notes.submitted).toEqual([
      expect.objectContaining({ sourceKind: "mail", sourceRef: "note-1", externalContent: true }),
    ]);
    expect(notes.submitted[0]?.summary).toContain("明天十点看牙");
    expect(notes.submitted[0]?.summary).toContain("收到：2026-11-04T09:30:00+09:00");
    expect(await h.pushes.listReady(h.clock.now())).toEqual([]);
    expect(h.query("SELECT id FROM source_insights")).toEqual([]);
    expect(h.query("SELECT source, message_id, outcome FROM proactive_processed_messages")).toEqual(
      [{ source: "test_notes", message_id: "note-1", outcome: "check" }],
    );
    await notes.service.run();
    expect(notes.submitted).toHaveLength(1);
  });

  it("[iOS-7][reverse] spam and the owner's own mail are recorded as skipped and never reach her", async () => {
    const h = await harness();
    await h.connect("gmail");
    const gmail = h.checker("gmail");
    gmail.reader.items = [
      mail("gmail", "spam-1", { categories: ["spam"] }),
      mail("gmail", "mine-1", { sentByOwner: true }),
      mail("gmail", "mail-1"),
    ];
    expect(await gmail.service.run()).toMatchObject({
      counts: { fetched: 3, skipped: 2, check: 1 },
    });
    expect(gmail.submitted.map(({ sourceRef }) => sourceRef)).toEqual(["mail-1"]);
    expect(
      h.query(
        "SELECT message_id, outcome, skip_reason FROM proactive_processed_messages ORDER BY message_id",
      ),
    ).toEqual([
      { message_id: "mail-1", outcome: "check", skip_reason: null },
      { message_id: "mine-1", outcome: "skipped", skip_reason: "own_mail" },
      { message_id: "spam-1", outcome: "skipped", skip_reason: "category" },
    ]);
  });

  it("[iOS-7][reverse] a mail the inbox refuses is not marked done and is handed again on the next check", async () => {
    const h = await harness();
    await h.connect("gmail");
    let open = false;
    const gmail = h.checker("gmail", { accept: () => open });
    gmail.reader.items = [mail("gmail", "mail-1")];
    expect(await gmail.service.run()).toMatchObject({
      verdict: "failed",
      reasonCode: "INBOX_SUBMIT_FAILED",
    });
    expect(h.query("SELECT message_id FROM proactive_processed_messages")).toEqual([]);
    expect((await h.store.readConnection({ ...scope, source: "gmail" }))?.cursor).toBe("cursor-1");
    open = true;
    expect(await gmail.service.run()).toMatchObject({ reasonCode: "HANDED_TO_INBOX" });
    expect(gmail.submitted.map(({ sourceRef }) => sourceRef)).toEqual(["mail-1"]);
    expect((await h.store.readConnection({ ...scope, source: "gmail" }))?.cursor).toBe("cursor-2");
  });

  it("[iOS-7][reverse] the database refuses a source name that is not registered", async () => {
    const h = await harness({ registered: false });
    await expect(h.connect(NOTES)).rejects.toThrow(/not registered/u);
    await expect(
      h.store.writeSourceSettings({
        ...scope,
        source: NOTES,
        enabled: true,
        perDay: 10,
        perCheck: 5,
        changeId: "change-1",
        now: h.clock.now(),
      }),
    ).rejects.toThrow(/not registered/u);
    await expect(
      h.store.unprocessed({ ...scope, source: NOTES, messageIds: ["note-1"] }),
    ).rejects.toThrow(/not registered/u);
    await h.connect("gmail");
    expect(h.query("SELECT source FROM proactive_connections")).toEqual([{ source: "gmail" }]);
    expect((await h.store.listSourceSettings(scope)).map(({ source }) => source)).toEqual([
      "gmail",
    ]);
  });

  it("[iOS-7] each source has its own switch and caps, defaults come from the registry, and a cap holds items back without dropping them", async () => {
    const h = await harness();
    expect(await h.store.listSourceSettings(scope)).toEqual([
      { source: "gmail", enabled: true, perDay: 5_000, perCheck: 500, updatedAt: null },
      { source: "test_notes", enabled: true, perDay: 5_000, perCheck: 500, updatedAt: null },
      { source: "test_feed", enabled: true, perDay: 5_000, perCheck: 500, updatedAt: null },
    ]);
    await h.connect(NOTES);
    await h.store.writeSourceSettings({
      ...scope,
      source: NOTES,
      enabled: true,
      perDay: 3,
      perCheck: 2,
      changeId: "change-1",
      now: h.clock.now(),
    });
    await expect(
      h.store.writeSourceSettings({
        ...scope,
        source: NOTES,
        enabled: true,
        perDay: 0,
        perCheck: 2,
        changeId: "change-2",
        now: h.clock.now(),
      }),
    ).rejects.toThrow(/settings are invalid/u);
    const limits: ProactiveSourceLimitHit[] = [];
    const notes = h.checker(NOTES, { limits });
    notes.reader.items = ["a", "b", "c", "d", "e"].map((id) => mail(NOTES, id));
    const judged = async () =>
      h
        .query("SELECT message_id FROM proactive_processed_messages ORDER BY message_id")
        .map((row) => row["message_id"]);
    await notes.service.run();
    expect(await judged()).toEqual(["a", "b"]);
    expect(limits).toEqual([{ source: "test_notes", kind: "per_check", limit: 2, heldBack: 3 }]);
    expect((await h.store.readConnection({ ...scope, source: NOTES }))?.cursor).toBe("cursor-1");

    await notes.service.run();
    expect(await judged()).toEqual(["a", "b", "c"]);
    expect(limits[1]).toEqual({ source: "test_notes", kind: "per_day", limit: 3, heldBack: 2 });

    h.clock.set("2026-11-05T01:00:00.000Z");
    await notes.service.run();
    expect(await judged()).toEqual(["a", "b", "c", "d", "e"]);
    expect(limits).toHaveLength(2);
    expect((await h.store.readConnection({ ...scope, source: NOTES }))?.cursor).toBe("cursor-2");
    expect((await h.store.listSourceSettings(scope))[0]).toMatchObject({
      source: "gmail",
      perDay: 5_000,
      perCheck: 500,
    });
  });

  it("[iOS-7] a source written by another program delivers one entry at once and one at its set time, and both can be rated", async () => {
    const h = await harness();
    const base = {
      source: FEED,
      reason: "",
      link: "",
      result: "act" as const,
      priority: null,
      dueAt: null,
    };
    const now = await h.entry({
      ...base,
      entryId: "feed-now",
      summary: "快递到了",
      deliverAt: null,
    });
    expect(now).toMatchObject({
      kind: "recorded",
      decision: { scenario: "test_feed", verdict: "pushed", reasonCode: "PROGRAM_ENTRY" },
    });
    const later = await h.entry({
      ...base,
      entryId: "feed-later",
      summary: "下午三点提醒开会",
      deliverAt: "2026-11-04T06:00:00.000Z",
    });
    expect(later).toMatchObject({
      kind: "recorded",
      decision: { verdict: "deferred", reasonCode: "DELIVER_AT" },
    });

    const overview = await h.overview(FEED);
    expect(overview.insights.map(({ summary }) => summary).sort()).toEqual(
      ["下午三点提醒开会", "快递到了"].sort(),
    );
    const readyNow = await h.pushes.listReady(h.clock.now());
    expect(readyNow).toHaveLength(1);
    expect(await h.pushes.content(readyNow[0]?.id ?? "")).toMatchObject({ text: "快递到了" });
    await h.pushes.markEnqueued(readyNow[0]?.id ?? "", h.clock.now());
    expect(await h.pushes.listReady("2026-11-04T05:59:59.000Z")).toEqual([]);
    const readyLater = await h.pushes.listReady("2026-11-04T06:00:00.000Z");
    expect(readyLater).toHaveLength(1);
    expect(await h.pushes.content(readyLater[0]?.id ?? "")).toMatchObject({
      text: "下午三点提醒开会",
    });

    if (now.kind !== "recorded" || later.kind !== "recorded") throw new Error("not recorded");
    expect(
      await h.store.updateInsight({
        ...scope,
        insightId: later.insightId,
        rating: "unneeded",
        now: h.clock.now(),
      }),
    ).toBe(true);
    expect(
      await h.store.rateDecision({
        ...scope,
        decisionId: now.decision.id,
        rating: "useful",
        now: h.clock.now(),
      }),
    ).toBe(true);
    expect(
      h.query("SELECT thread_id, owner_rating FROM source_insights ORDER BY thread_id"),
    ).toEqual([
      { thread_id: "feed-later", owner_rating: "unneeded" },
      { thread_id: "feed-now", owner_rating: null },
    ]);
  });

  it("[iOS-7][reverse] a program entry is not recorded twice, past the daily cap, with its source off, or for a source that has a reader", async () => {
    const h = await harness();
    const base = {
      reason: "",
      link: "",
      result: "act" as const,
      priority: null,
      dueAt: null,
      deliverAt: null,
    };
    const feed = (entryId: string) => h.entry({ ...base, source: FEED, entryId, summary: entryId });
    expect((await feed("one")).kind).toBe("recorded");
    expect(await feed("one")).toEqual({ kind: "not_recorded", reason: "already_recorded" });
    expect(await h.entry({ ...base, source: NOTES, entryId: "x", summary: "x" })).toEqual({
      kind: "not_recorded",
      reason: "source_has_reader",
    });
    expect(
      await h.entry({ ...base, source: "nowhere" as ProactiveSource, entryId: "x", summary: "x" }),
    ).toEqual({ kind: "not_recorded", reason: "source_not_registered" });
    for (const invalid of [
      { result: "know", priority: null },
      { result: "act", priority: "low" },
      { result: "act", priority: null, summary: " " },
      { result: "act", priority: null, summary: "x".repeat(2_001) },
      { result: "act", priority: null, reason: "x".repeat(2_001) },
      { result: "act", priority: null, link: "x".repeat(2_001) },
      { result: "act", priority: null, dueAt: "tomorrow" },
      { result: "act", priority: null, deliverAt: "9999" },
      { result: "act", priority: null, deliverAt: "2026-11-04T15:00:00+09:00" },
      { result: "act", priority: null, dueAt: `2026-11-04T15:00:00.000Z${" ".repeat(100)}` },
      { result: "act", priority: null, link: "javascript:alert(1)" },
      { result: "act", priority: null, link: "data:text/html,x" },
      { result: "act", priority: null, link: "http://example.com/a" },
      { result: "act", priority: null, link: "not a link" },
    ])
      expect(
        await h.entry({ ...base, source: FEED, entryId: "bad", summary: "x", ...invalid } as never),
      ).toEqual({ kind: "not_recorded", reason: "entry_invalid" });
    expect(await h.entry(null as never)).toEqual({ kind: "not_recorded", reason: "entry_invalid" });
    expect(
      (
        await h.entry({
          ...base,
          source: FEED,
          entryId: "linked",
          summary: "linked",
          link: "https://example.com/a",
        })
      ).kind,
    ).toBe("recorded");
    const settings = { ...scope, source: FEED, perCheck: 5, now: h.clock.now() };
    await h.store.writeSourceSettings({ ...settings, changeId: "c0", enabled: true, perDay: 50 });
    const loweredMidway = {
      ...h.store,
      processedSince: async (input: Parameters<typeof h.store.processedSince>[0]) => {
        const used = await h.store.processedSince(input);
        await h.store.writeSourceSettings({
          ...settings,
          changeId: "c-midway",
          enabled: true,
          perDay: 2,
        });
        return used;
      },
    };
    expect(
      await h.entry({ ...base, source: FEED, entryId: "midway", summary: "midway" }, loweredMidway),
    ).toEqual({ kind: "not_recorded", reason: "daily_limit" });
    await h.store.writeSourceSettings({ ...settings, changeId: "c1", enabled: true, perDay: 1 });
    expect(await feed("two")).toEqual({ kind: "not_recorded", reason: "daily_limit" });
    await h.store.writeSourceSettings({ ...settings, changeId: "c2", enabled: false, perDay: 50 });
    expect(await feed("two")).toEqual({ kind: "not_recorded", reason: "source_off" });
    await h.store.writeSourceSettings({ ...settings, changeId: "c3", enabled: true, perDay: 50 });
    await h.store.writeSettings({
      ...scope,
      enabled: false,
      quietHours: [],
      importantSenders: [],
      now: h.clock.now(),
    });
    expect(await feed("two")).toEqual({ kind: "not_recorded", reason: "proactive_off" });
    expect(
      h.query("SELECT message_id FROM proactive_processed_messages ORDER BY message_id"),
    ).toEqual([{ message_id: "linked" }, { message_id: "one" }]);
  });

  it("[iOS-7][reverse] two writers racing on one entry, or on the last slot of the day, record it once", async () => {
    const h = await harness();
    const base = {
      source: FEED,
      reason: "",
      link: "",
      result: "act" as const,
      priority: null,
      dueAt: null,
      deliverAt: null,
    };
    const same = await Promise.all(
      [1, 2, 3].map(() => h.entry({ ...base, entryId: "race", summary: "快递到了" })),
    );
    expect(same.filter(({ kind }) => kind === "recorded")).toHaveLength(1);
    expect(same.filter((outcome) => outcome.kind === "not_recorded")).toEqual([
      { kind: "not_recorded", reason: "already_recorded" },
      { kind: "not_recorded", reason: "already_recorded" },
    ]);
    await h.store.writeSourceSettings({
      ...scope,
      source: FEED,
      enabled: true,
      perDay: 2,
      perCheck: 5,
      changeId: "race-cap",
      now: h.clock.now(),
    });
    const last = await Promise.all(
      ["a", "b", "c"].map((entryId) => h.entry({ ...base, entryId, summary: entryId })),
    );
    expect(last.filter(({ kind }) => kind === "recorded")).toHaveLength(1);
    expect(last.filter((outcome) => outcome.kind === "not_recorded")).toEqual([
      { kind: "not_recorded", reason: "daily_limit" },
      { kind: "not_recorded", reason: "daily_limit" },
    ]);
    expect(h.query("SELECT COUNT(*) AS total FROM proactive_processed_messages")).toEqual([
      { total: 2 },
    ]);
    expect(
      h.query("SELECT COUNT(*) AS total FROM decision_ledger WHERE kind = 'proactive'"),
    ).toEqual([{ total: 2 }]);
    expect(h.query("SELECT COUNT(*) AS total FROM source_insights")).toEqual([{ total: 2 }]);
  });

  it("[iOS-7][reverse] a cap change whose decision record cannot be written changes nothing", async () => {
    const h = await harness();
    const change = (changeId: string, perDay: number) =>
      h.store.writeSourceSettings({
        ...scope,
        source: NOTES,
        enabled: false,
        perDay,
        perCheck: 5,
        changeId,
        now: h.clock.now(),
      });
    await expect(change("x".repeat(101), 10)).rejects.toThrow(/settings are invalid/u);
    h.exec(
      `CREATE TRIGGER refuse_limit_change BEFORE INSERT ON decision_ledger
       WHEN NEW.kind = 'limit_change'
       BEGIN SELECT RAISE(ABORT, 'LIMIT_CHANGE_REFUSED'); END`,
    );
    await expect(change("change-1", 10)).rejects.toThrow();
    expect(h.query("SELECT COUNT(*) AS total FROM proactive_source_settings")).toEqual([
      { total: 0 },
    ]);
    h.exec("DROP TRIGGER refuse_limit_change");
    await change("change-1", 10);
    expect(h.query("SELECT enabled, per_day FROM proactive_source_settings")).toEqual([
      { enabled: 0, per_day: 10 },
    ]);
    expect(
      h.query("SELECT id FROM decision_ledger WHERE kind = 'limit_change' ORDER BY id"),
    ).toEqual([{ id: "change-1:perCheck" }, { id: "change-1:perDay" }]);
  });

  it("[iOS-7][reverse] clearing the records of one source, or disconnecting it, leaves the other source alone", async () => {
    const h = await harness();
    const seed = async () => {
      for (const [source, id] of [
        ["gmail", `mail-${h.clock.now()}`],
        [NOTES, `note-${h.clock.now()}`],
      ] as const) {
        if ((await h.store.readConnection({ ...scope, source })) === undefined)
          await h.connect(source);
        const check = h.checker(source);
        check.reader.items = [mail(source, id)];
        expect(await check.service.run()).toMatchObject({ scenario: source, verdict: "silent" });
      }
    };
    const left = (table: string, column = "source", where = "") =>
      h
        .query(`SELECT ${column} AS source FROM ${table} ${where} ORDER BY 1`)
        .map((row) => row["source"]);
    const everywhere = () => ({
      insights: left("source_insights"),
      processed: left("proactive_processed_messages"),
      decisions: left("decision_ledger", "scenario", "WHERE kind = 'proactive'"),
      connections: left("proactive_connections"),
      pushes: h.query("SELECT COUNT(*) AS total FROM proactive_pushes")[0]?.["total"],
    });
    const both = ["gmail", "test_notes"];
    await seed();
    expect(await everywhere()).toEqual({
      insights: [],
      processed: both,
      decisions: both,
      connections: both,
      pushes: 0,
    });

    await h.store.clearRecords({ ...scope, source: NOTES });
    expect(await everywhere()).toEqual({
      insights: [],
      processed: ["gmail"],
      decisions: ["gmail"],
      connections: both,
      pushes: 0,
    });

    h.clock.advance(60_000);
    await seed();
    await h.store.removeSource({ ...scope, source: NOTES });
    const after = await everywhere();
    expect(after).toMatchObject({
      insights: [],
      processed: ["gmail", "gmail"],
      connections: ["gmail"],
    });
    expect(after.decisions.filter((source) => source === "gmail")).toHaveLength(2);
    await expect(
      h.store.clearRecords({ ...scope, source: "nowhere" as ProactiveSource }),
    ).rejects.toThrow(/not registered/u);
  });

  it("[iOS-7] entries of newly registered sources survive export and import, and an unregistered name is refused on import", async () => {
    const h = await harness();
    await h.connect(NOTES);
    const notes = h.checker(NOTES);
    notes.reader.items = [mail(NOTES, "note-1")];
    await notes.service.run();
    const base = { source: FEED, reason: "", link: "", result: "act" as const, priority: null };
    await h.entry({
      ...base,
      entryId: "feed-now",
      summary: "快递到了",
      dueAt: null,
      deliverAt: null,
    });
    await h.entry({
      ...base,
      entryId: "feed-later",
      summary: "下午三点提醒开会",
      dueAt: null,
      deliverAt: "2026-11-04T06:00:00.000Z",
    });
    const { files } = await h.exported();
    const target = await openSide("proactive-sources-target");
    directories.push(target.directory);
    const options = {
      database: target.database,
      scope: { ownerId: target.ownerId, agentId: target.agentId },
      migrationSequence: target.migrationSequence,
      protector: target.protector,
      now: () => h.clock.now(),
      passphrase: PASSPHRASE,
    };
    const refused = await importPortableExport(files, options).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(DataExportError);
    expect((refused as DataExportError).code).toBe("DATA_IMPORT_LINE_INVALID");
    expect(target.database.prepare("SELECT COUNT(*) FROM decision_ledger").pluck().get()).toBe(0);

    await importPortableExport(files, { ...options, proactiveSources: registry.names });
    const column = (sql: string) => target.database.prepare(sql).pluck().all();
    expect(
      column(
        "SELECT scenario FROM decision_ledger WHERE kind = 'proactive' ORDER BY checked_at, id",
      ),
    ).toEqual(expect.arrayContaining(["test_notes", "test_feed", "test_feed"]));
    expect(column("SELECT thread_id FROM source_insights ORDER BY thread_id")).toEqual([
      "feed-later",
      "feed-now",
    ]);
    expect(column("SELECT source FROM proactive_processed_messages ORDER BY message_id")).toEqual([
      "test_feed",
      "test_feed",
      "test_notes",
    ]);
    target.database.close();
  });

  it("[ACCT-1] checks every connected mailbox on its own, with its own cursor, and keeps their mail ids apart", async () => {
    const h = await harness();
    await h.connect("gmail", { key: "primary", email: "andy@example.com", token: "tok-a" });
    await h.connect("gmail", { key: "work1", email: "andy@work.example", token: "tok-b" });
    const c = h.checker("gmail");
    c.reader.byToken = {
      "tok-a": [mail("gmail", "same-id", { threadId: "thread-a" })],
      "tok-b": [mail("gmail", "same-id", { threadId: "thread-b" })],
    };
    const decisions = await c.service.runAll();
    expect(decisions).toHaveLength(2);
    expect(c.submitted.map(({ sourceRef }) => sourceRef).sort()).toEqual([
      "same-id",
      "work1:same-id",
    ]);
    expect(c.submitted.every(({ summary }) => summary.includes("收件邮箱："))).toBe(true);
    expect([...c.reader.cursors].sort()).toEqual(["cursor-primary", "cursor-work1"]);
    const connections = await h.store.listConnections({ ...scope, source: "gmail" });
    expect(Object.fromEntries(connections.map((x) => [x.accountKey, x.cursor]))).toEqual({
      primary: "cursor-2-tok-a",
      work1: "cursor-2-tok-b",
    });
    expect((await c.service.runAll()).length).toBe(2);
    expect(c.submitted).toHaveLength(2);
  });

  it("[I-261212-hijf] reads one old mail again by its number from the mailbox it came from, written the same way as when it arrived", async () => {
    const h = await harness();
    await h.connect("gmail", { key: "primary", email: "andy@example.com", token: "tok-a" });
    await h.connect("gmail", { key: "work1", email: "andy@work.example", token: "tok-b" });
    const asked: string[] = [];
    const c = h.checker("gmail", {
      message: async ({ token, messageId }) => {
        asked.push(`${token} ${messageId}`);
        if (messageId === "broken") throw new Error("network");
        return token === "tok-b" && messageId === "old"
          ? mail("gmail", "old", { threadId: "thread-b" })
          : undefined;
      },
    });
    c.reader.byToken = { "tok-b": [mail("gmail", "old", { threadId: "thread-b" })] };
    await c.service.runAll();
    const signal = new AbortController().signal;
    expect(await c.service.rereadForInbox("work1:old", signal)).toEqual({
      kind: "found",
      summary: c.submitted[0]?.summary,
    });
    expect(asked).toEqual(["tok-b old"]);
    expect(await c.service.rereadForInbox("old", signal)).toMatchObject({ kind: "found" });
    expect(await c.service.rereadForInbox("deleted", signal)).toEqual({ kind: "gone" });
    expect(await c.service.rereadForInbox("work1:broken", signal)).toEqual({ kind: "unreadable" });
    asked.length = 0;
    expect(await c.service.rereadForInbox("removed1:old", signal)).toEqual({ kind: "unreadable" });
    expect(asked).toEqual([]);
    expect(await h.checker("gmail").service.rereadForInbox("old", signal)).toEqual({
      kind: "unreadable",
    });
  });

  it("[ACCT-2] sends from the chosen mailbox, from the default one when none is chosen, and refuses a mailbox that is not connected", async () => {
    const h = await harness();
    await h.connect("gmail", { key: "primary", email: "andy@example.com", token: "tok-a" });
    await h.connect("gmail", { key: "work1", email: "andy@work.example", token: "tok-b" });
    const letter = { to: ["a@example.com"], cc: [], subject: "s", body: "b", threadId: null };
    const sends: string[] = [];
    const c = h.checker("gmail", {
      sender: {
        async send({ token }) {
          sends.push(token);
          return { messageId: "m-1", threadId: "t-1" };
        },
      },
    });
    const signal = new AbortController().signal;
    expect(await c.service.sendMail(letter, signal)).toMatchObject({
      kind: "sent",
      account: "andy@example.com",
    });
    expect(await c.service.sendMail(letter, signal, "ANDY@work.example")).toMatchObject({
      kind: "sent",
      account: "andy@work.example",
    });
    expect(sends).toEqual(["tok-a", "tok-b"]);
    expect(await c.service.sendMail(letter, signal, "nobody@example.com")).toEqual({
      kind: "unknown_account",
      available: ["andy@example.com", "andy@work.example"],
    });
    expect(sends).toHaveLength(2);
    const makeDefault = (accountKey: string) =>
      h.store.setDefaultConnection({ ...scope, source: "gmail", accountKey, now: h.clock.now() });
    expect(await makeDefault("work1")).toBe(true);
    expect(await c.service.sendMail(letter, signal)).toMatchObject({
      account: "andy@work.example",
    });
    expect(await makeDefault("ghost")).toBe(false);
    expect((await c.service.senderAccount()).kind).toBe("account");
  });

  it("[ACCT-3][reverse] one mailbox expiring or being disconnected leaves the other one working, and the default moves to the one that is left", async () => {
    const h = await harness();
    await h.connect("gmail", { key: "primary", email: "andy@example.com", token: "tok-a" });
    await h.connect("gmail", { key: "work1", email: "andy@work.example", token: "tok-b" });
    const letter = { to: ["a@example.com"], cc: [], subject: "s", body: "b", threadId: null };
    const signal = new AbortController().signal;
    const c = h.checker("gmail", {
      sender: {
        async send({ token }) {
          if (token === "tok-b") throw new ProactiveSourceUnauthorizedError();
          return { messageId: "m-1", threadId: "t-1" };
        },
      },
    });
    expect(await c.service.sendMail(letter, signal, "andy@work.example")).toEqual({
      kind: "not_connected",
    });
    const status = async () =>
      Object.fromEntries(
        (await h.store.listConnections({ ...scope, source: "gmail" })).map((x) => [
          x.accountKey,
          x.status,
        ]),
      );
    expect(await status()).toEqual({ primary: "connected", work1: "needs_reconnect" });
    expect(await c.service.sendMail(letter, signal)).toMatchObject({ kind: "sent" });
    const overview = await h.overview("gmail");
    expect(overview.connection.status).toBe("needs_reconnect");
    expect(overview.accounts.map((x) => [x.key, x.status, x.isDefault])).toEqual([
      ["primary", "connected", true],
      ["work1", "needs_reconnect", false],
    ]);
    const released = await h.store.removeSource({
      ...scope,
      source: "gmail",
      accountKey: "primary",
    });
    expect(released).toHaveLength(2);
    const left = await h.store.listConnections({ ...scope, source: "gmail" });
    expect(left.map((x) => [x.accountKey, x.isDefault])).toEqual([["work1", true]]);
    await h.store.removeSource({ ...scope, source: "gmail", accountKey: "work1" });
    expect(await h.store.listConnections({ ...scope, source: "gmail" })).toEqual([]);
    expect((await c.service.sendMail(letter, signal)).kind).toBe("not_connected");
  });

  it("[ACCT-4] a search without a mailbox asks every connected one and says which one each mail is in, and with a mailbox asks only that one", async () => {
    const h = await harness();
    await h.connect("gmail", { key: "primary", email: "andy@example.com", token: "tok-a" });
    await h.connect("gmail", { key: "work1", email: "andy@work.example", token: "tok-b" });
    const asked: string[] = [];
    const c = h.checker("gmail", {
      search: async ({ token, pageToken }) => {
        asked.push(pageToken ? `${token}@${pageToken}` : token);
        return {
          items: [mail("gmail", `hit-${token}`)],
          nextPageToken: token === "tok-b" && !pageToken ? "page-2" : null,
        };
      },
    });
    const signal = new AbortController().signal;
    expect(await c.service.searchMail("q", 20, signal)).toMatchObject({
      kind: "found",
      mailAccounts: ["andy@example.com", "andy@work.example"],
      searchedAccounts: ["andy@example.com", "andy@work.example"],
      unavailableAccounts: [],
      more: [{ account: "andy@work.example", pageToken: "page-2" }],
    });
    asked.length = 0;
    expect(await c.service.searchMail("q", 20, signal, "andy@work.example")).toMatchObject({
      mailAccounts: ["andy@work.example"],
    });
    expect(asked).toEqual(["tok-b"]);
    asked.length = 0;
    expect(
      await c.service.searchMail("q", 20, signal, "andy@work.example", "page-2"),
    ).toMatchObject({ searchedAccounts: ["andy@work.example"], more: [] });
    expect(asked).toEqual(["tok-b@page-2"]);
    expect(await c.service.searchMail("q", 20, signal, "x@example.com")).toEqual({
      kind: "unknown_account",
      available: ["andy@example.com", "andy@work.example"],
    });
  });

  it("[ACCT-5] saving the same mailbox again updates its row, and the first one connected is the default", async () => {
    const h = await harness();
    await h.connect("gmail", { key: "primary", email: "andy@example.com", token: "tok-a" });
    await h.connect("gmail", { key: "primary", email: "andy@example.com", token: "tok-new" });
    await h.connect("gmail", { key: "work1", email: "andy@work.example", token: "tok-b" });
    const rows = await h.store.listConnections({ ...scope, source: "gmail" });
    expect(rows.map((x) => [x.accountKey, x.isDefault])).toEqual([
      ["primary", true],
      ["work1", false],
    ]);
  });
});
