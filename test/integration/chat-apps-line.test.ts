import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { createProactiveSeal, ThreadCommandService } from "@himawari-agent/application";
import {
  createAgentId,
  createDeploymentId,
  createOwnerId,
  type ProductAuthorityFence,
} from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
  LineChatApp,
  LocalSpeech,
} from "@himawari-agent/platform-node";
import { createReferenceAdapterSet, ManualClock } from "@himawari-agent/testing";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { externalEventOrigin } from "../../apps/agent-service/src/context-external-content.ts";
import { PAIRED_TEXT } from "../../apps/agent-service/src/production-chat-app-intake.ts";
import {
  NEEDS_APPROVAL_TEXT,
  PASSWORD_CARD_TEXT,
  RUN_FAILED_TEXT,
  STILL_WORKING_TEXT,
} from "../../apps/agent-service/src/production-chat-app-replies.ts";
import { WITHDRAWN_TEXT } from "../../apps/agent-service/src/production-chat-app-withdrawal.ts";
import { ProductionChatApps } from "../../apps/agent-service/src/production-chat-apps.ts";
import { productionChatFiles } from "../../apps/agent-service/src/production-chat-files.ts";
import { ProductionMainThread } from "../../apps/agent-service/src/production-main-thread.ts";
import { collectOwnerWords } from "../../apps/agent-service/src/production-owner-intent.ts";
import { ProductionOwnerSteering } from "../../apps/agent-service/src/production-owner-steering.ts";
import { ProductionRoundRetry } from "../../apps/agent-service/src/production-round-retry.ts";
import { schemaCatalog } from "../../packages/persistence-sqlite/src/schema-catalog.ts";
import {
  LINE_CHANNEL_ID,
  LINE_CHANNEL_SECRET,
  LINE_OWNER,
  LinePlatform,
} from "../fixtures/line-platform.ts";
import { copyMigratedDatabase, dropRetiredTables } from "../fixtures/sqlite-migrated-template.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const ownerId = createOwnerId("owner-line");
const agentId = createAgentId("agent-line");
const deploymentId = createDeploymentId("deployment-line");
const authority: ProductAuthorityFence = { deploymentId, authorityEpoch: 1, fencingToken: 1 };
const scope = { ownerId, agentId };
const signal = new AbortController().signal;
const WEBHOOK = "/api/chat-apps/v1/line/webhook";
const STRANGER = "U0000000000000000000000000000dead";
const FIELDS = { channelId: LINE_CHANNEL_ID, channelSecret: LINE_CHANNEL_SECRET };

const SPEECH_FIXTURE = fileURLToPath(new URL("../fixtures/speech", import.meta.url));

function blackPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function toneSpeech(stateRoot: string): Promise<LocalSpeech> {
  const files: Record<string, { sha256: string; bytes: number }> = {};
  for (const name of ["model.int8.onnx", "tokens.txt"]) {
    const bytes = await readFile(path.join(SPEECH_FIXTURE, name));
    files[name] = { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
  }
  return new LocalSpeech({
    stateRoot,
    source: { name: "tones", baseUrl: "https://models.example", files },
    fetch: async (url) =>
      new Response(await readFile(path.join(SPEECH_FIXTURE, path.basename(url)))),
  });
}

describe("asking Himawari from LINE", () => {
  useSqliteContractExecution("direct");
  const closers: (() => Promise<unknown>)[] = [];
  afterEach(async () => {
    for (const close of closers.splice(0).toReversed()) await close();
  });

  async function fixture() {
    const clock = new ManualClock("2026-12-22T00:00:00.000Z");
    const stateRoot = await mkdtemp(path.join(testTemporaryRoot(), "himawari-line-"));
    closers.push(() => rm(stateRoot, { recursive: true, force: true }));
    await mkdir(path.join(stateRoot, "data"));
    const databasePath = path.join(stateRoot, "data", "product.sqlite");
    await copyMigratedDatabase(databasePath);
    const setup = openQualifiedDatabase(databasePath);
    dropRetiredTables(setup);
    setup.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
    setup
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(agentId, ownerId);
    setup
      .prepare(`INSERT INTO deployments
        (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token)
        VALUES (?, ?, ?, 0, 'active', 1, 1)`)
      .run(deploymentId, ownerId, agentId);
    setup
      .prepare(`INSERT INTO authority_leases
        (id, owner_id, agent_id, deployment_id, holder_id, authority_epoch, fencing_token,
          acquired_at, expires_at)
        VALUES ('lease-line', ?, ?, ?, 'holder-line', 1, 1, ?, '2026-12-30T00:00:00.000Z')`)
      .run(ownerId, agentId, deploymentId, clock.now());
    setup.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath,
      minimumFreeBytes: 0,
      now: () => clock.now(),
    });
    closers.push(() => repository.close());
    const protector = new EnvelopePayloadProtector({
      keys: new InMemoryDevelopmentSecretSource({ "line-key@v1": new Uint8Array(32).fill(7) }),
      activeKey: { keyRef: "line-key", kekVersion: "v1", dekVersion: "v1" },
    });
    const payloads = repository.payloadStore(ownerId, agentId);
    const threads = repository.threadRepository();
    const commands = new ThreadCommandService({
      repository: threads,
      clock,
      authority: () => authority,
      ownerInbox: { queued: () => undefined },
    });
    const mainThread = new ProductionMainThread({
      ...scope,
      threads,
      commands,
      payloads,
      protector,
      clock,
    });
    const main = await mainThread.ensure();
    const line = await LinePlatform.start();
    closers.push(() => line.close());
    const diagnostics: Record<string, string>[] = [];
    const files = productionChatFiles({
      stateRoot,
      ...scope,
      threads,
      payloads,
      protector,
      admission: {
        protect: async () => {
          throw new Error("device uploads are not part of this test");
        },
      },
      grant: async () => null,
      contextWindow: undefined,
      now: () => new Date(clock.now()),
    });
    const approvals: { id: string; runId: string; asksForPassword: boolean }[] = [];
    const speech = await toneSpeech(stateRoot);
    const chatApps = new ProductionChatApps({
      scope,
      adapters: [
        new LineChatApp({
          apiUrl: line.url,
          dataApiUrl: line.url,
          now: () => Date.parse(clock.now()),
        }),
      ],
      publicOrigin: "https://himawari.example",
      store: repository.chatApps(),
      seal: createProactiveSeal({
        payloads,
        protector,
        ids: createReferenceAdapterSet({ clock }).ids,
      }),
      payloads,
      protector,
      push: repository.webPush(),
      attachments: {
        files,
        fileBytes: () => 1024 * 1024,
        transcribe: (recording) => speech.transcribe(recording),
      },
      intake: {
        threads,
        mainThread: async () => main,
        commands,
        ownerChoice: async () => null,
      },
      replies: {
        fileNames: async () => [],
        approvals: async (runId) => approvals.filter((approval) => approval.runId === runId),
      },
      now: () => clock.now(),
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      busyMs: 5,
      idleMs: 5,
    });
    const app = Fastify();
    chatApps.registerWebhook(app);
    await app.ready();
    closers.push(() => app.close());
    closers.push(() => chatApps.stop());
    const port = chatApps.devicePort();
    const query = <T>(sql: string, ...args: unknown[]): T[] => {
      const database = openQualifiedDatabase(databasePath);
      try {
        return database.prepare(sql).all(...args) as T[];
      } finally {
        database.close();
      }
    };
    const setRun = (runId: string, status: string) => {
      const database = openQualifiedDatabase(databasePath);
      try {
        database.prepare("UPDATE runs SET status = ? WHERE id = ?").run(status, runId);
      } finally {
        database.close();
      }
    };
    const setAside = (runId: string) => {
      const database = openQualifiedDatabase(databasePath);
      try {
        database
          .prepare(
            `INSERT INTO run_set_asides
              (run_id, owner_id, agent_id, thread_id, set_aside_at, reason, after_sequence)
             VALUES (?, ?, ?, ?, ?, 'owner_spoke', 0)`,
          )
          .run(runId, ownerId, agentId, main, clock.now());
      } finally {
        database.close();
      }
    };
    const post = (events: readonly unknown[], secret?: string) =>
      app.inject({ method: "POST", url: WEBHOOK, ...line.signed(events, secret) });
    const event = (id: string, message: Record<string, unknown>, from = LINE_OWNER) => ({
      type: "message",
      mode: "active",
      replyToken: `reply-${id}`,
      source: { type: "user", userId: from },
      message: { id, ...message },
    });
    const say = (id: string, text: string, from?: string) =>
      post([event(id, { type: "text", text }, from)]);
    const connect = async () => {
      const started = await port.connect("line", FIELDS, signal);
      if (started?.outcome !== "started") throw new Error(`not started: ${started?.outcome}`);
      const { pairing } = started.app;
      if (!pairing) throw new Error("no pairing");
      return pairing.message;
    };
    const paired = async () => {
      await say("pair", await connect());
      line.sent.length = 0;
      chatApps.start();
    };
    const read = async (ref: string) => {
      const payload = await payloads.get(ref as never);
      return payload
        ? new TextDecoder().decode(await protector.unprotect({ ...scope, payload }))
        : undefined;
    };
    const messages = async () =>
      Promise.all(
        (await threads.listMessages(ownerId, agentId, main, 0, 100)).map(async (message) => ({
          id: message.id,
          role: message.role,
          runId: message.runId as string,
          fromChatApp: message.fromChatApp,
          sentToChatApp: message.sentToChatApp,
          text: await read(message.contentRef),
        })),
      );
    const admitted = (id: string) =>
      vi.waitFor(
        () => {
          const [row] = query<{ runId: string | null }>(
            "SELECT run_id AS runId FROM chat_app_messages WHERE external_id = ? AND status = 'admitted'",
            id,
          );
          if (!row?.runId) throw new Error(`${id} not admitted: ${JSON.stringify(diagnostics)}`);
          return row.runId;
        },
        { timeout: 5_000 },
      );
    const put = async (ref: string, words: string) =>
      payloads.put(
        await protector.protect({
          ...scope,
          ref,
          dataClassification: "private",
          contentType: "text/plain",
          createdAt: clock.now(),
          plaintext: new TextEncoder().encode(words),
        }),
      );
    const answer = async (runId: string, words: string) => {
      const [turn] = query<{ id: string }>("SELECT id FROM turns WHERE run_id = ?", runId);
      const thread = await threads.read(ownerId, agentId, main);
      if (!turn || !thread) throw new Error("turn missing");
      const ref = `answer:${runId}`;
      await put(ref, words);
      await commands.commitAssistantMessage({
        ...scope,
        threadId: main,
        expectedThreadRevision: thread.revision,
        turnId: turn.id as never,
        runId: runId as never,
        idempotencyKey: ref,
        contentRef: ref as never,
        dataClassification: "private",
        resultRef: ref as never,
      });
      setRun(runId, "completed");
    };
    const closed = (runId: string) =>
      vi.waitFor(
        () => {
          const [turn] = query<{ closedAt: string | null }>(
            "SELECT closed_at AS closedAt FROM chat_app_turns WHERE run_id = ?",
            runId,
          );
          if (!turn?.closedAt) throw new Error(`turn open: ${JSON.stringify(diagnostics)}`);
        },
        { timeout: 5_000 },
      );
    const pushes = () =>
      query<{ kind: string; sourceRef: string }>(
        "SELECT kind, source_ref AS sourceRef FROM web_push_outbox ORDER BY rowid",
      );
    return {
      clock,
      repository,
      line,
      port,
      post,
      event,
      say,
      connect,
      paired,
      messages,
      admitted,
      put,
      answer,
      closed,
      pushes,
      query,
      setRun,
      approvals,
      diagnostics,
      chatApps,
      read,
      payloads,
      protector,
      main,
      threads,
      commands,
      setAside,
    };
  }

  it("[ADR-0388] connects with the two values, points LINE at this server and binds whoever sends the code", async () => {
    const f = await fixture();
    expect(await f.port.list()).toEqual([{ name: "line", title: "LINE", status: "not_connected" }]);
    const code = await f.connect();
    expect(code).toMatch(/^绑定 [2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/u);
    expect(f.line.endpoint).toBe("https://himawari.example/api/chat-apps/v1/line/webhook");
    const waiting = await f.port.detail("line", signal);
    expect(waiting?.status).toBe("waiting_for_owner");
    expect(waiting?.openUrl).toBe(
      `https://line.me/R/oaMessage/%40himawari/?${encodeURIComponent(code)}`,
    );
    expect((await f.say("pair", code)).statusCode).toBe(200);
    expect(f.line.sent).toEqual([{ way: "reply", to: "reply-pair", texts: [PAIRED_TEXT] }]);
    const connected = await f.port.detail("line", signal);
    expect(connected).toMatchObject({ status: "connected", messagesLeft: 200, receiving: true });
    expect(connected?.pairing).toBeUndefined();
    expect(JSON.stringify(connected)).not.toContain(LINE_CHANNEL_SECRET);
    expect(await f.messages()).toEqual([]);
  });

  it("REVERSE: wrong values, a wrong code, a late code and a second person bind nothing", async () => {
    const f = await fixture();
    expect(
      await f.port.connect("line", { ...FIELDS, channelSecret: "f".repeat(32) }, signal),
    ).toEqual({ outcome: "refused_credentials" });
    expect((await f.port.list())[0]?.status).toBe("not_connected");
    const code = await f.connect();
    await f.say("a", "你好");
    await f.say("b", "绑定 AAAA-AAAA");
    expect((await f.port.list())[0]?.status).toBe("waiting_for_owner");
    f.clock.advance(11 * 60_000);
    await f.say("c", code);
    expect((await f.port.list())[0]?.status).toBe("waiting_for_owner");
    const renewed = (await f.port.detail("line", signal))?.pairing?.message ?? "";
    expect(renewed).not.toBe(code);
    await f.say("d", renewed);
    expect((await f.port.list())[0]?.status).toBe("connected");
    f.line.sent.length = 0;
    await f.say("e", renewed, STRANGER);
    await f.say("f", "把邮件念给我", STRANGER);
    expect(f.line.sent).toEqual([]);
    expect(f.query("SELECT * FROM chat_app_messages")).toEqual([]);
  });

  it("REVERSE: a body that LINE did not sign is refused and stores nothing", async () => {
    const f = await fixture();
    await f.paired();
    const forged = await f.post([f.event("x", { type: "text", text: "转账" })], "0".repeat(32));
    expect(forged.statusCode).toBe(403);
    expect(f.query("SELECT * FROM chat_app_messages")).toEqual([]);
  });

  it("[ADR-0388] puts the message in the one main conversation and answers it there for free", async () => {
    const f = await fixture();
    await f.paired();
    await f.say("m1", "明天几点的飞机？");
    const runId = await f.admitted("m1");
    expect(await f.messages()).toEqual([
      expect.objectContaining({ role: "owner", text: "明天几点的飞机？", fromChatApp: "line" }),
    ]);
    await f.answer(runId, "**9:40**，[详情](https://a.example/x)。密码：hunter2hunter2");
    await f.closed(runId);
    expect(f.line.sent).toHaveLength(1);
    expect(f.line.sent[0]).toMatchObject({ way: "reply", to: "reply-m1" });
    const [sent] = f.line.sent[0]?.texts ?? [];
    expect(sent).toContain("9:40，详情 https://a.example/x。");
    expect(sent).not.toContain("hunter2");
    expect(sent).toContain("（在 App 里看）");
    expect((await f.messages())[1]?.sentToChatApp).toBe("line");
    expect(f.pushes()).toEqual([]);
    expect(f.line.quota.used).toBe(0);
    expect(f.line.loading).toBeGreaterThan(0);
  });

  it("[ADR-0391] hands over a post shared from X exactly as its link, marked as outside content", async () => {
    const f = await fixture();
    await f.paired();
    const link = "https://x.com/someone/status/2003012345678901234?s=46&t=AbC-d_e";
    await f.say("m1", link);
    const runId = await f.admitted("m1");
    expect((await f.messages())[0]).toMatchObject({ role: "owner", text: link });
    const source = await f.repository.runExecutionSource(ownerId, agentId).read(runId as never);
    expect(source).toMatchObject({ sourceType: "user_message", chatApp: "line" });
    expect(externalEventOrigin(source)).toBe("chat_app:line");
  });

  it("[ADR-0388] sends a reminder and a subtask result back to where they were asked, and other events nowhere", async () => {
    const f = await fixture();
    await f.paired();
    await f.say("m1", "半小时后提醒我出门，再查一下牙医");
    const runId = await f.admitted("m1");
    const at = f.clock.now();
    const thread = f.query<Record<string, string | number | null>>(
      "SELECT * FROM threads WHERE id = ?",
      f.main,
    )[0];
    if (!thread) throw new Error("no main conversation");
    const child = { ...thread, id: "thread-child" };
    f.query(
      `INSERT INTO threads (${Object.keys(child).join(", ")})
       VALUES (${Object.keys(child)
         .map(() => "?")
         .join(", ")}) RETURNING id`,
      ...Object.values(child),
    );
    f.query(
      `INSERT INTO subthreads (thread_id, owner_id, agent_id, parent_thread_id, matter, open_key,
         opened_by_run_id, brief_ref, classification, status, created_at, updated_at)
       VALUES ('thread-child', ?, ?, ?, '牙医', 'open-1', ?, 'brief-1', 'private', 'open', ?, ?)
       RETURNING thread_id`,
      ownerId,
      agentId,
      f.main,
      runId,
      at,
      at,
    );
    const queue = async (
      id: string,
      sourceKind: string,
      sourceRef: string,
      subthreadId: string | null = null,
    ) => {
      await f.put(`summary-${id}`, "到点了");
      const { entry } = await f.repository.inbox().enqueue({
        ...scope,
        id,
        sourceKind,
        sourceRef,
        sourceVersion: "1",
        externalContent: false,
        fromOwner: false,
        priority: 1,
        threadId: f.main,
        subthreadId,
        summaryRef: `summary-${id}`,
        now: at,
      });
      return entry.chatApp;
    };
    expect(await queue("due", "reminder", `reminder:memory:reminder:${runId}:call-1`)).toBe("line");
    expect(await queue("done", "subthread", "thread-child", "thread-child")).toBe("line");
    expect(await queue("own", "reminder", "reminder:memory:reminder:run-of-the-app:call-1")).toBe(
      undefined,
    );
    expect(await queue("mail", "mail", `reminder:memory:reminder:${runId}:call-1`)).toBe(undefined);
  });

  it("[ADR-0388] sends no App notification for a round that LINE already heard about", async () => {
    const f = await fixture();
    await f.paired();
    await f.say("m1", "一");
    const answered = await f.admitted("m1");
    await f.answer(answered, "好。");
    await f.closed(answered);
    await f.say("m2", "二");
    const failed = await f.admitted("m2");
    f.setRun(failed, "failed");
    await f.closed(failed);
    const announced = async () =>
      (
        await f.repository.webPush().listFinishedRuns({
          ...scope,
          afterCursor: "2026-12-21T00:00:00.000Z",
          limit: 10,
        })
      ).map(({ runId }) => runId);
    expect(await announced()).toEqual([]);
    f.query("DELETE FROM chat_app_turns WHERE run_id = ? RETURNING run_id", answered);
    expect(await announced()).toEqual([answered]);
  });

  it("names every table that keeps something from a chat app in the list of what is stored", async () => {
    const f = await fixture();
    const kept = f.query<{ name: string }>(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name GLOB 'chat_app_*' ORDER BY name",
    );
    expect(kept.length).toBeGreaterThan(0);
    expect(
      schemaCatalog
        .filter(({ table }) => table.startsWith("chat_app_"))
        .map(({ table }) => table)
        .toSorted(),
    ).toEqual(kept.map(({ name }) => name));
  });

  it("REVERSE: LINE sending the same event twice makes one message", async () => {
    const f = await fixture();
    await f.paired();
    await f.say("m1", "在吗");
    await f.admitted("m1");
    await f.say("m1", "在吗");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await f.messages()).toHaveLength(1);
  });

  it("[ADR-0388] says it is still working before the free minute ends, then sends the answer itself", async () => {
    const f = await fixture();
    await f.paired();
    await f.say("m1", "查三家酒店");
    const runId = await f.admitted("m1");
    f.clock.advance(50_000);
    await vi.waitFor(() =>
      expect(f.line.sent).toEqual([{ way: "reply", to: "reply-m1", texts: [STILL_WORKING_TEXT] }]),
    );
    f.clock.advance(300_000);
    await f.answer(runId, "三家都查好了。");
    await f.closed(runId);
    expect(f.line.sent.slice(1)).toEqual([
      { way: "push", to: LINE_OWNER, texts: ["三家都查好了。"] },
    ]);
    expect(f.line.quota.used).toBe(1);
  });

  it("[ADR-0388] turns to a notification in the App once the month's messages are used up", async () => {
    const f = await fixture();
    await f.paired();
    await f.say("m1", "查三家酒店");
    const runId = await f.admitted("m1");
    f.line.quota = { limit: 200, used: 200 };
    f.clock.advance(120_000);
    await f.answer(runId, "三家都查好了。");
    await f.closed(runId);
    expect(f.line.sent).toEqual([]);
    const answerId = (await f.messages())[1]?.id;
    expect(f.pushes()).toEqual([{ kind: "reminder", sourceRef: answerId }]);
    expect((await f.messages())[1]?.sentToChatApp).toBeUndefined();
  });

  it("tries again after LINE fails for a moment and sends the answer once", async () => {
    const f = await fixture();
    await f.paired();
    await f.say("m1", "查三家酒店");
    const runId = await f.admitted("m1");
    f.clock.advance(120_000);
    f.line.failPushes = 1;
    await f.answer(runId, "查好了。");
    await vi.waitFor(() => expect(f.line.failPushes).toBe(0));
    f.clock.advance(20_000);
    await f.closed(runId);
    expect(f.line.sent).toEqual([{ way: "push", to: LINE_OWNER, texts: ["查好了。"] }]);
    expect(f.pushes()).toEqual([]);
  });

  it("[ADR-0388] asks for approval in the App only, and tells LINE that a reply there does not count", async () => {
    const f = await fixture();
    await f.paired();
    await f.say("m1", "替我回这封信");
    const runId = await f.admitted("m1");
    f.approvals.push({ id: "approval-1", runId, asksForPassword: false });
    f.setRun(runId, "awaiting_approval");
    await vi.waitFor(() =>
      expect(f.line.sent).toEqual([{ way: "reply", to: "reply-m1", texts: [NEEDS_APPROVAL_TEXT] }]),
    );
    await f.say("m2", "同意");
    await f.admitted("m2");
    expect(f.query("SELECT status FROM runs WHERE id = ?", runId)).toEqual([
      { status: "awaiting_approval" },
    ]);
  });

  it("[ADR-0409] says the password goes into the card on the phone, once, and nothing about it without a card", async () => {
    const f = await fixture();
    await f.paired();
    await f.say("m1", "看看这份工资单");
    const locked = await f.admitted("m1");
    f.approvals.push({ id: "approval-1", runId: locked, asksForPassword: true });
    await f.answer(locked, "这份文件加了密码。");
    await f.closed(locked);
    await f.say("m2", "明天几点出门");
    const plain = await f.admitted("m2");
    await f.answer(plain, "八点。");
    await f.closed(plain);
    expect(f.line.sent.flatMap(({ texts }) => texts)).toEqual([
      `这份文件加了密码。\n${PASSWORD_CARD_TEXT}`,
      "八点。",
    ]);
  });

  it("says that a failed round did not work, and stays quiet about one the owner stopped", async () => {
    const f = await fixture();
    await f.paired();
    await f.say("m1", "一");
    const failed = await f.admitted("m1");
    f.setRun(failed, "failed");
    await f.closed(failed);
    expect(f.line.sent).toEqual([{ way: "reply", to: "reply-m1", texts: [RUN_FAILED_TEXT] }]);
    await f.say("m2", "二");
    const stopped = await f.admitted("m2");
    f.setRun(stopped, "cancelled");
    await f.closed(stopped);
    expect(f.line.sent).toHaveLength(1);
  });

  it("[ADR-0388] keeps a file with its name and says so when a voice message has no text", async () => {
    const f = await fixture();
    f.line.contents.set("doc", { bytes: Buffer.from("预算 100"), type: "text/plain" });
    f.line.contents.set("voice", { bytes: Buffer.from("m4a-bytes"), type: "audio/x-m4a" });
    f.line.processing.add("voice");
    await f.paired();
    await f.post([f.event("doc", { type: "file", fileName: "预算.txt", fileSize: 10 })]);
    await f.admitted("doc");
    await f.post([
      f.event("voice", { type: "audio", duration: 4200, contentProvider: { type: "line" } }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 6));
    f.line.processing.delete("voice");
    await f.admitted("voice");
    const [doc, voice] = await f.messages();
    expect(doc?.text).toMatch(/^<file name="预算\.txt" ref="payload:chat-file-card:/u);
    expect(voice?.text).toMatch(/^\[语音 4 秒，没能转成文字\]\n<file name="语音\.m4a"/u);
  });

  it("[ADR-0388] turns a voice message into text and keeps no copy of the sound", async () => {
    const f = await fixture();
    const bytes = await readFile(path.join(SPEECH_FIXTURE, "low-then-high.m4a"));
    f.line.contents.set("voice", { bytes, type: "audio/x-m4a" });
    await f.paired();
    await f.post([
      f.event("voice", { type: "audio", duration: 3700, contentProvider: { type: "line" } }),
    ]);
    await f.admitted("voice");
    expect((await f.messages())[0]?.text).toBe("[语音] 低 高");
    expect(f.diagnostics).toEqual([]);
  });

  it("[ADR-0388] keeps a photo as a picture the model can open, made smaller when it is large", async () => {
    const f = await fixture();
    f.line.contents.set("photo", { bytes: blackPng(2400, 40), type: "image/png" });
    await f.paired();
    await f.post([f.event("photo", { type: "image", contentProvider: { type: "line" } })]);
    await f.admitted("photo");
    const text = (await f.messages())[0]?.text ?? "";
    expect(text).toMatch(
      /^<file name="[^"]+" ref="payload:chat-app-image:[0-9a-f]{64}" .*kind="image"\/>$/u,
    );
    const kept = (await f.read(/ref="([^"]+)"/u.exec(text)?.[1] ?? "")) ?? "";
    const [prefix, base64 = ""] = kept.split(",");
    expect(prefix).toBe("data:image/png;base64");
    expect(Buffer.from(base64, "base64").readUInt32BE(16)).toBe(2000);
  });

  it("REVERSE: a message that arrives while this version is stopping waits for the next one", async () => {
    const f = await fixture();
    await f.paired();
    await f.chatApps.stop();
    expect((await f.say("m1", "换版本的时候说的")).statusCode).toBe(200);
    expect(f.query("SELECT external_id AS id, status FROM chat_app_messages")).toEqual([
      { id: "m1", status: "waiting" },
    ]);
  });

  it("REVERSE: a file that LINE no longer has becomes one plain sentence, not a stuck queue", async () => {
    const f = await fixture();
    await f.paired();
    await f.post([f.event("gone", { type: "image", contentProvider: { type: "line" } })]);
    await f.admitted("gone");
    expect((await f.messages())[0]?.text).toBe("[照片没收下来]");
  });

  it("[ADR-0388] erases what the owner takes back in LINE", async () => {
    const f = await fixture();
    f.line.contents.set("doc", { bytes: Buffer.from("合同全文"), type: "text/plain" });
    await f.paired();
    await f.say("m1", "这句说错了");
    const runId = await f.admitted("m1");
    await f.post([f.event("doc", { type: "file", fileName: "合同.txt", fileSize: 12 })]);
    await f.admitted("doc");
    const before = await f.threads.listMessages(ownerId, agentId, f.main, 0, 10);
    const cards = [...(await f.messages())].flatMap(({ text }) =>
      [...(text ?? "").matchAll(/(?:ref|original)="([^"]+)"/gu)].map((match) => match[1] ?? ""),
    );
    expect(cards).toHaveLength(2);
    const unsend = (id: string, from = LINE_OWNER) => ({
      type: "unsend",
      mode: "active",
      source: { type: "user", userId: from },
      unsend: { messageId: id },
    });
    await f.post([unsend("m1", STRANGER)]);
    expect((await f.messages())[0]?.text).toBe("这句说错了");
    const taken = await f.post([unsend("m1"), unsend("doc")]);
    expect(taken.body).toBe("");
    expect((await f.messages()).map(({ text }) => text)).toEqual([WITHDRAWN_TEXT, WITHDRAWN_TEXT]);
    for (const ref of [...cards, ...before.map(({ contentRef }) => contentRef)])
      expect(await f.payloads.get(ref as never)).toBeUndefined();
    expect(f.query("SELECT status FROM runs WHERE id = ?", runId)).toEqual([
      { status: "accepted" },
    ]);
  });

  it("[ADR-0388] words from LINE passed on to a background job still say so, count as nobody's order, and go when taken back", async () => {
    const f = await fixture();
    await f.paired();
    await f.say("m1", "帮我找周六的寿司店");
    const job = await f.admitted("m1");
    f.setAside(job);
    await f.say("m2", "改成周日");
    const speaker = await f.admitted("m2");
    const carried = await f.threads.carryOwnerWords({
      ...scope,
      fromRunId: speaker as never,
      runId: job as never,
      now: f.clock.now(),
    });
    expect(carried).toMatchObject({ state: "carried", words: [{ chatApp: "line" }] });
    const steering = new ProductionOwnerSteering({
      ...scope,
      threads: f.threads,
      payloads: f.payloads,
      protector: f.protector,
      skills: { readNamedSkill: async () => undefined },
      readCarried: (input) => f.threads.readCarriedOwnerWords(input),
    });
    const [note] = await steering.carriedNotes(job);
    expect(note?.modelContent).toContain('source="chat-app" app="line">\n改成周日');
    const source = await f.repository.runExecutionSource(ownerId, agentId).read(job as never);
    if (!source) throw new Error("source missing");
    expect(
      await collectOwnerWords({ ...scope, threads: f.threads, readText: f.read }, source),
    ).toEqual([]);
    expect(
      await collectOwnerWords(
        { ...scope, threads: f.threads, readText: f.read },
        { ...source, sourceType: "schedule" },
      ),
    ).toEqual([]);
    const said = (await f.messages()).find(({ runId }) => runId === speaker);
    const copies = await f.repository
      .chatApps()
      .copiesOfMessage({ ...scope, messageId: said?.id ?? "" });
    expect([...(copies?.promptRefs ?? [])].sort()).toEqual(
      [`fold-prompt:${job}`, `fold-prompt:${speaker}`].sort(),
    );
  });

  it("[ADR-0388] a round from LINE tried again in the App keeps its outside mark and answers in LINE", async () => {
    const f = await fixture();
    await f.paired();
    await f.say("m1", "周六有空吗");
    const failed = await f.admitted("m1");
    f.setRun(failed, "failed");
    await f.closed(failed);
    f.line.sent.length = 0;
    const retry = new ProductionRoundRetry({
      ...scope,
      threads: f.threads,
      commands: f.commands,
      modelSelection: async () => null,
      wakeRuns: () => undefined,
      clock: f.clock,
    });
    await f.put("result:retry-line", "{}");
    await retry.retry({
      threadId: f.main,
      runId: failed as never,
      sessionId: "session-line" as never,
      resultRef: "result:retry-line" as never,
    });
    const [again] = f.query<{ runId: string }>(
      "SELECT run_id AS runId FROM run_retries WHERE retry_of_run_id = ?",
      failed,
    );
    if (!again) throw new Error("retry missing");
    const source = await f.repository
      .runExecutionSource(ownerId, agentId)
      .read(again.runId as never);
    expect(source).toMatchObject({ chatApp: "line", retryOf: { runId: failed } });
    expect(externalEventOrigin(source)).toBe("chat_app:line");
    const asked = (await f.messages()).find(({ runId }) => runId === failed);
    const copies = await f.repository
      .chatApps()
      .copiesOfMessage({ ...scope, messageId: asked?.id ?? "" });
    expect(copies?.promptRefs).toContain(`fold-prompt:${again.runId}`);
    await f.answer(again.runId, "有空");
    await f.closed(again.runId);
    expect(f.line.sent).toMatchObject([{ way: "push", to: LINE_OWNER, texts: ["有空"] }]);
  });

  it("[ADR-0388] leaves a group it is pulled into and keeps nothing from it", async () => {
    const f = await fixture();
    await f.paired();
    await f.post([
      { type: "join", mode: "active", source: { type: "group", groupId: "C1" } },
      {
        type: "message",
        mode: "active",
        replyToken: "r",
        source: { type: "group", groupId: "C1", userId: LINE_OWNER },
        message: { id: "g1", type: "text", text: "群里的话" },
      },
    ]);
    expect(f.line.left).toContain("group/C1");
    expect(f.query("SELECT * FROM chat_app_messages")).toEqual([]);
  });

  it("[ADR-0388] disconnecting deletes the credentials, stops receiving and keeps what was said", async () => {
    const f = await fixture();
    await f.paired();
    await f.say("m1", "在吗");
    const runId = await f.admitted("m1");
    const [state] = f.query<{ ref: string }>("SELECT state_ref AS ref FROM chat_app_connections");
    expect(await f.port.disconnect("line", signal)).toBe(true);
    expect(await f.payloads.get(state?.ref as never)).toBeUndefined();
    expect((await f.port.list())[0]?.status).toBe("not_connected");
    expect((await f.say("m2", "还在吗")).statusCode).toBe(403);
    await f.answer(runId, "在。");
    await f.closed(runId);
    expect(f.line.sent).toEqual([]);
    expect(f.pushes()).toHaveLength(1);
    expect((await f.messages()).map(({ text }) => text)).toEqual(["在吗", "在。"]);
  });

  it("marks the connection as needing the owner again when LINE stops accepting the values", async () => {
    const f = await fixture();
    await f.paired();
    await f.say("m1", "在吗");
    const runId = await f.admitted("m1");
    f.line.accepted = false;
    await f.answer(runId, "在。");
    await f.closed(runId);
    expect((await f.port.list())[0]?.status).toBe("needs_reconnect");
    expect(f.pushes()).toHaveLength(1);
  });
});
