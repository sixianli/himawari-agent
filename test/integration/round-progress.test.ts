import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ExecutionLiveFeed,
  ProductThreadGatewayAdapter,
  ThreadCommandService,
  ThreadDeletionCoordinationService,
  ThreadExecutionProjection,
  ThreadForkService,
  ThreadQueryService,
  type ThreadRunSelection,
} from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createOwnerId,
  createRunExecutionLeaseId,
  createSessionId,
  createThreadId,
  type RunId,
} from "@himawari-agent/domain";
import {
  type ThreadRoundProgress,
  threadGatewayMessageSchema,
} from "@himawari-agent/gateway-contracts";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { ManualClock } from "@himawari-agent/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProductionRoundRetry } from "../../apps/agent-service/src/production-round-retry.ts";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const ownerId = createOwnerId("owner-round");
const agentId = createAgentId("agent-round");
const deploymentId = createDeploymentId("deployment-round");
const authority = { deploymentId, authorityEpoch: 1, fencingToken: 1 };
const lease = { leaseId: createAuthorityLeaseId("lease-round"), fencingToken: 1 };
const START = "2026-12-23T06:58:00.000Z";
const NEVER = "2026-12-24T06:58:00.000Z";
const atSecond = (seconds: number) => new Date(Date.parse(START) + seconds * 1_000).toISOString();

describe("[ADR-0395] every round tells which message it is for, when it really started and what it is doing", () => {
  useSqliteContractExecution("direct");
  let clock: ManualClock;
  let stateRoot: string;
  let control: ReturnType<typeof openQualifiedDatabase>;
  let repository: SqliteProductStateRepository;

  beforeEach(async () => {
    clock = new ManualClock(START);
    stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-round-progress-"));
    await mkdir(path.join(stateRoot, "data"));
    const databasePath = path.join(stateRoot, "data", "product.sqlite");
    await copyMigratedDatabase(databasePath);
    control = openQualifiedDatabase(databasePath);
    control.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
    control
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(agentId, ownerId);
    control
      .prepare(`INSERT INTO deployments
        (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token)
        VALUES (?, ?, ?, 0, 'active', 1, 1)`)
      .run(deploymentId, ownerId, agentId);
    control
      .prepare(`INSERT INTO authority_leases
        (id, owner_id, agent_id, deployment_id, holder_id, authority_epoch, fencing_token,
          acquired_at, expires_at)
        VALUES (?, ?, ?, ?, 'holder-round', 1, 1, ?, ?)`)
      .run(lease.leaseId, ownerId, agentId, deploymentId, START, NEVER);
    repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath,
      minimumFreeBytes: 0,
      now: () => clock.now(),
    });
  });

  afterEach(async () => {
    control.close();
    await repository.close();
    await rm(stateRoot, { recursive: true, force: true });
  });

  async function chat() {
    const protector = new EnvelopePayloadProtector({
      keys: new InMemoryDevelopmentSecretSource({ "round-key@v1": new Uint8Array(32).fill(7) }),
      activeKey: { keyRef: "round-key", kekVersion: "v1", dekVersion: "v1" },
    });
    const payloads = repository.payloadStore(ownerId, agentId);
    const threads = repository.threadRepository();
    const dispatch = repository.runDispatch(ownerId, agentId, authority, lease, "round-progress");
    const trace = repository.traceStore();
    let written = 0;
    const put = async (value: unknown) => {
      written += 1;
      const ref = `round-payload:${written}`;
      await payloads.put(
        await protector.protect({
          ownerId,
          agentId,
          ref,
          contentType: "application/json",
          dataClassification: "private",
          createdAt: clock.now(),
          plaintext: new TextEncoder().encode(JSON.stringify(value)),
        }),
      );
      return ref as never;
    };
    const commands = new ThreadCommandService({
      repository: threads,
      clock,
      authority: () => authority,
    });
    const result = await put("ok");
    const created = await commands.create({
      ownerId,
      agentId,
      idempotencyKey: "round-thread",
      resultRef: result,
    });
    const threadId = created.thread.id;
    let revision = created.thread.revision;
    let asked = 0;
    const ask = async (words: string) => {
      asked += 1;
      const admitted = await commands.admitOwnerMessage({
        ownerId,
        agentId,
        threadId,
        expectedThreadRevision: revision,
        sessionId: createSessionId("round-session"),
        idempotencyKey: `round-${asked}`,
        contentRef: await put(words),
        sourceProofRef: `proof:${asked}`,
        dataClassification: "private",
        resultRef: result,
      });
      revision = admitted.thread.revision;
      return { runId: admitted.message.runId as RunId, messageId: admitted.message.id };
    };
    const setStatus = (runId: RunId, status: string) =>
      control
        .prepare("UPDATE runs SET status = ?, revision = revision + 1 WHERE id = ?")
        .run(status, runId);
    let claims = 0;
    const claim = async (runId: RunId) => {
      claims += 1;
      const row = control
        .prepare(
          `SELECT r.revision, coalesce(l.revision, 0) AS lease FROM runs r
            LEFT JOIN run_execution_leases l ON l.run_id = r.id WHERE r.id = ?`,
        )
        .get(runId) as { revision: number; lease: number };
      const executionLeaseId = createRunExecutionLeaseId(`round-execution-${claims}`);
      const held = await dispatch.claim({
        runId,
        expectedRunRevision: row.revision,
        expectedLeaseRevision: row.lease,
        executionLeaseId,
        claimedAt: clock.now(),
        expiresAt: NEVER,
      });
      setStatus(runId, "running");
      return () =>
        dispatch.release({
          runId,
          expectedLeaseRevision: held.revision,
          executionLeaseId,
          releasedAt: clock.now(),
        });
    };
    const record = async (
      runId: RunId,
      eventType: string,
      payload: unknown,
      causationId: string | null = null,
    ) => {
      written += 1;
      await trace.appendNext({
        id: `round-event:${written}` as never,
        schemaVersion: "trace.v1",
        ownerId,
        agentId,
        sessionId: createSessionId("round-session"),
        threadId,
        runId,
        turnId: null,
        parentEventId: null,
        causationId: causationId as never,
        correlationId: `round:${runId}` as never,
        occurredAt: clock.now(),
        recordedAt: clock.now(),
        actorId: "agent",
        dataClassification: "private",
        eventType,
        payloadRef: await put(payload),
      });
    };
    const startThinking = (runId: RunId) =>
      record(runId, "runtime.message", {
        role: "assistant",
        phase: "updated",
        progress: {
          timestamp: Date.parse(clock.now()),
          thinkingBoundary: { phase: "started", contentIndex: 0 },
        },
      });
    const startStep = async (runId: RunId, id: string, toolName: string, activity: string) => {
      const args = { activity, url: "https://example.com" };
      const payloadRef = await put({
        role: "assistant",
        content: [{ type: "toolCall", id, name: toolName, arguments: args }],
      });
      await record(runId, "runtime.tool_intent", { toolCallId: id, toolName, payloadRef });
    };
    const endStep = (runId: RunId, id: string, toolName: string, succeeded: boolean) =>
      record(runId, "runtime.tool_result", {
        toolCallId: id,
        toolName,
        outcome: {
          outcome: succeeded ? "succeeded" : "failed",
          productOutcome: succeeded ? "succeeded" : "failed",
          errorCode: succeeded ? "" : "TOOL_EXECUTION_FAILED",
          execution: null,
        },
      });
    const reads: string[] = [];
    const live = new ExecutionLiveFeed(() => clock.now());
    const projection = () =>
      new ThreadExecutionProjection({
        threads,
        trace: {
          ...trace,
          readRun: (runId, from, limit) => {
            reads.push(runId);
            return trace.readRun(runId, from, limit);
          },
        } as typeof trace,
        payloads: () => payloads,
        protector,
        live,
      });
    const gateway = (
      execution: ThreadExecutionProjection,
      retryRun?: ConstructorParameters<typeof ProductThreadGatewayAdapter>[0]["retryRun"],
    ) =>
      new ProductThreadGatewayAdapter({
        ...(retryRun ? { retryRun } : {}),
        repository: threads,
        commands,
        queries: new ThreadQueryService(threads),
        forks: new ThreadForkService({ repository: threads, clock, authority: () => authority }),
        deletion: new ThreadDeletionCoordinationService({
          repository: threads,
          clock,
          authority: () => authority,
        }),
        clock,
        execution,
        changes: repository.storedChanges(),
        live,
      });
    const authentication = {
      subjectId: ownerId,
      ownerId,
      deviceId: "device-round",
      authenticatedAt: START,
      authenticationRef: "session-round",
    };
    const envelope = (kind: string, type: string, payload: unknown, more: object = {}) =>
      threadGatewayMessageSchema.parse({
        schemaVersion: "gateway.thread.v3",
        kind,
        type,
        messageId: `round-${type}`,
        correlationId: "round-correlation",
        causationId: null,
        scope: { ownerId, agentId },
        authority,
        actor: { actorType: "client", actorId: "device-round" },
        payload,
        ...more,
      });
    const shown = projection();
    const progressOf = async (runId: RunId, execution = shown) => {
      const detail = await gateway(execution).query({
        authentication,
        query: envelope("query", "thread.detail", {
          threadId,
          afterSequence: 0,
          limit: 100,
        }) as never,
      });
      if (detail.type !== "thread.detail_snapshot") throw new Error("expected a snapshot");
      const progress = detail.payload.runs.find((run) => run.runId === runId)?.progress;
      if (!progress) throw new Error("round missing");
      return progress;
    };
    return {
      threadId,
      threads,
      commands,
      put,
      dispatch,
      ask,
      claim,
      setStatus,
      record,
      startThinking,
      startStep,
      endStep,
      progressOf,
      projection,
      gateway,
      authentication,
      envelope,
      reads,
      live,
    };
  }

  it("[I-261223-ow8q] in the real order of 2026-12-23 keeps the old job's step off the new question and starts each clock at the round's own start", async () => {
    const f = await chat();
    const job = await f.ask("用浏览器依次试五个网站");
    const release = await f.claim(job.runId);
    clock.advance(20_000);
    await f.startStep(job.runId, "call-1", "browser_open", "打开第一个网站");
    f.setStatus(job.runId, "awaiting_approval");
    await release();
    clock.advance(40_000);
    expect(await f.progressOf(job.runId)).toMatchObject({
      messageId: job.messageId,
      forMessageId: job.messageId,
      line: { kind: "waiting" },
    });

    await f.threads.setRunAside({
      ownerId,
      agentId,
      runId: job.runId,
      reason: "owner_message",
      now: clock.now(),
    });
    f.setStatus(job.runId, "running");
    await f.endStep(job.runId, "call-1", "browser_open", true);
    await f.startStep(job.runId, "call-2", "browser_open", "打开第二个网站");
    const mail = await f.ask("今早有啥新邮件");
    clock.advance(1_000);
    await f.claim(mail.runId);
    clock.advance(4_000);
    expect(await f.progressOf(mail.runId)).toEqual({
      messageId: mail.messageId,
      forMessageId: mail.messageId,
      receivedAt: atSecond(60),
      startedAt: atSecond(61),
      waitedForRunId: null,
      inBackground: false,
      tookStep: false,
      receipt: null,
      foldedInto: null,
      answer: null,
      line: {
        kind: "working",
        doing: {
          activity: "preparing",
          text: null,
          icon: "",
          startedAt: atSecond(61),
          again: false,
        },
      },
    });
    expect(await f.progressOf(job.runId)).toMatchObject({
      forMessageId: job.messageId,
      startedAt: START,
      inBackground: true,
      tookStep: true,
      line: {
        kind: "working",
        doing: { activity: "step", text: "打开第二个网站", startedAt: atSecond(60) },
      },
    });
  });

  it("lists only the rounds asked for: unfinished, changed since a moment, or named, and nothing from an empty choice", async () => {
    const f = await chat();
    const old = await f.ask("昨天的事");
    f.setStatus(old.runId, "completed");
    const quiet = await f.ask("昨天的另一件");
    f.setStatus(quiet.runId, "completed");
    clock.advance(60_000);
    const working = await f.ask("正在办的");
    f.setStatus(working.runId, "running");
    const moment = clock.now();
    clock.advance(60_000);
    control.prepare("UPDATE runs SET updated_at = ? WHERE id = ?").run(clock.now(), old.runId);
    const list = async (only?: ThreadRunSelection) =>
      (await f.threads.listRuns(ownerId, agentId, f.threadId, only)).map(({ runId }) => runId);

    expect(await list()).toEqual([old.runId, quiet.runId, working.runId]);
    expect(await list({ unfinished: true })).toEqual([working.runId]);
    expect(await list({ changedSince: clock.now() })).toEqual([old.runId]);
    expect(await list({ changedSince: moment })).toEqual([old.runId, working.runId]);
    expect(await list({ runIds: [quiet.runId] })).toEqual([quiet.runId]);
    expect(await list({ unfinished: true, runIds: [quiet.runId, working.runId] })).toEqual([
      quiet.runId,
      working.runId,
    ]);
    expect(await list({ runIds: [] })).toEqual([]);
    expect(await list({})).toEqual([]);
    expect(
      await f.threads.listRuns(ownerId, agentId, createThreadId("another-thread"), {
        runIds: [working.runId],
      }),
    ).toEqual([]);
  });

  it("a page of a long talk brings only its own rounds, the pages together bring all of them, and the last page still brings all unless only its own were asked for", async () => {
    const f = await chat();
    const early = await f.ask("第一件");
    f.setStatus(early.runId, "completed");
    clock.advance(60_000);
    const stuck = await f.ask("一直没办完的");
    f.setStatus(stuck.runId, "running");
    clock.advance(60_000);
    const silent = await f.ask("没留下消息的");
    f.setStatus(silent.runId, "completed");
    control.prepare("DELETE FROM thread_messages WHERE id = ?").run(silent.messageId);
    clock.advance(60_000);
    const third = await f.ask("第三件");
    f.setStatus(third.runId, "completed");
    clock.advance(60_000);
    const last = await f.ask("最后一件");
    f.setStatus(last.runId, "completed");
    const page = async (afterSequence: number, more: { runs?: "page" } = {}) => {
      const detail = await f.gateway(f.projection()).query({
        authentication: f.authentication,
        query: f.envelope("query", "thread.detail", {
          threadId: f.threadId,
          afterSequence,
          limit: 2,
          ...more,
        }) as never,
      });
      if (detail.type !== "thread.detail_snapshot") throw new Error("expected a snapshot");
      return {
        runs: detail.payload.runs.map(({ runId }) => runId),
        next: detail.payload.nextSequence,
      };
    };

    const first = await page(0);
    expect(first).toEqual({ runs: [early.runId, stuck.runId], next: 2 });
    expect(await page(0, { runs: "page" })).toEqual(first);
    expect(await page(2, { runs: "page" })).toEqual({
      runs: [stuck.runId, silent.runId, third.runId, last.runId],
      next: null,
    });
    expect(await page(4, { runs: "page" })).toEqual({
      runs: [stuck.runId, third.runId, last.runId],
      next: null,
    });
    expect(await page(4)).toEqual({
      runs: [early.runId, stuck.runId, silent.runId, third.runId, last.runId],
      next: null,
    });

    control
      .prepare("UPDATE thread_messages SET run_id = ? WHERE id = ?")
      .run(early.runId, last.messageId);
    expect((await page(4, { runs: "page" })).runs).toEqual([
      early.runId,
      stuck.runId,
      third.runId,
      last.runId,
    ]);
    control.prepare("UPDATE runs SET updated_at = ? WHERE id = ?").run(clock.now(), silent.runId);
    expect((await page(4, { runs: "page" })).runs).toEqual([
      early.runId,
      stuck.runId,
      silent.runId,
      third.runId,
      last.runId,
    ]);
  });

  it("writes down which round a queued one waits for, only while it has not started", async () => {
    const f = await chat();
    const first = await f.ask("第一件");
    const second = await f.ask("第二件");
    expect(await f.progressOf(first.runId)).toMatchObject({
      waitedForRunId: null,
      line: { kind: "working", doing: { activity: "preparing" } },
    });
    expect(await f.progressOf(second.runId)).toMatchObject({
      startedAt: null,
      waitedForRunId: first.runId,
      line: { kind: "queued" },
    });
    await f.claim(first.runId);
    f.setStatus(first.runId, "completed");
    clock.advance(30_000);
    await f.claim(second.runId);
    await f.dispatch.noteWaitingFor({ runIds: [first.runId], waitedForRunId: second.runId });
    expect(await f.progressOf(second.runId)).toMatchObject({
      receivedAt: START,
      startedAt: atSecond(30),
      waitedForRunId: first.runId,
      line: { kind: "working" },
    });
    expect(await f.progressOf(first.runId)).toMatchObject({
      waitedForRunId: null,
      line: { kind: "done" },
    });
  });

  it("notes a round that waits for a free place, and never replaces what it first waited for", async () => {
    const f = await chat();
    const taking = await f.ask("占着位子");
    await f.claim(taking.runId);
    await f.threads.setRunAside({
      ownerId,
      agentId,
      runId: taking.runId,
      reason: "owner_message",
      now: clock.now(),
    });
    const waiting = await f.ask("等位子");
    expect((await f.progressOf(waiting.runId)).line.kind).toBe("working");
    await f.dispatch.noteWaitingFor({ runIds: [waiting.runId], waitedForRunId: taking.runId });
    const other = await f.ask("另一件");
    await f.dispatch.noteWaitingFor({ runIds: [waiting.runId], waitedForRunId: other.runId });
    expect(await f.progressOf(waiting.runId)).toMatchObject({
      waitedForRunId: taking.runId,
      line: { kind: "queued" },
    });
  });

  it("does not count the wait for a yes as time spent on the step", async () => {
    const f = await chat();
    const job = await f.ask("订酒店");
    const release = await f.claim(job.runId);
    await f.startStep(job.runId, "call-1", "browser_submit", "提交订单");
    f.setStatus(job.runId, "awaiting_approval");
    await release();
    clock.advance(200_000);
    f.setStatus(job.runId, "running");
    control
      .prepare(
        "UPDATE run_execution_leases SET claimed_at = ?, released_at = NULL WHERE run_id = ?",
      )
      .run(clock.now(), job.runId);
    clock.advance(5_000);
    expect(await f.progressOf(job.runId)).toMatchObject({
      startedAt: START,
      line: { kind: "working", doing: { text: "提交订单", startedAt: atSecond(200) } },
    });
  });

  it("says it is doing a failed step again, and REVERSE: not when the next step is a different one", async () => {
    const f = await chat();
    const job = await f.ask("查三家的价格");
    await f.claim(job.runId);
    const doing = async () => {
      const { line } = await f.progressOf(job.runId);
      return line.kind === "working" ? line.doing : null;
    };
    await f.startStep(job.runId, "call-1", "web_fetch", "查第一家的价格");
    expect(await doing()).toMatchObject({ text: "查第一家的价格", again: false });
    await f.endStep(job.runId, "call-1", "web_fetch", false);
    expect(await doing()).toMatchObject({
      activity: "thinking",
      text: "查第一家的价格",
      again: false,
    });
    await f.startStep(job.runId, "call-2", "web_fetch", "查第一家的价格");
    expect(await doing()).toMatchObject({ text: "查第一家的价格", again: true });
    await f.endStep(job.runId, "call-2", "web_fetch", true);
    await f.startStep(job.runId, "call-3", "web_fetch", "查第二家的价格");
    expect(await doing()).toMatchObject({ text: "查第二家的价格", again: false });
  });

  it("[ADR-0426] says what it is thinking about once that is known, tells a watching App, and REVERSE: a step in progress and the plain line stay as they are", async () => {
    const f = await chat();
    const job = await f.ask("去京都怎么走");
    await f.claim(job.runId);
    const doing = async () => {
      const { line } = await f.progressOf(job.runId);
      return line.kind === "working" ? line.doing : null;
    };
    const say = (words: string | null) =>
      f.live.thought({ threadId: f.threadId, runId: job.runId, words });
    say("在比较三条去京都的路线");
    expect(await doing()).toMatchObject({ activity: "preparing", text: null });
    say(null);
    await f.startThinking(job.runId);
    expect(await doing()).toMatchObject({ activity: "thinking", text: null });
    say("在比较三条去京都的路线");
    expect(await doing()).toMatchObject({ activity: "thinking", text: "在比较三条去京都的路线" });
    await f.startStep(job.runId, "call-1", "web_fetch", "查时刻表");
    expect(await doing()).toMatchObject({ text: "查时刻表" });
    await f.endStep(job.runId, "call-1", "web_fetch", true);
    await f.startThinking(job.runId);
    say(null);
    expect(await doing()).toMatchObject({ activity: "thinking", text: "查时刻表" });
  });

  it("[ADR-0429] keeps the last real thing on the line while the model is asked again, and says nothing before there is one", async () => {
    const f = await chat();
    const job = await f.ask("新闻？");
    await f.claim(job.runId);
    const doing = async () => {
      const { line } = await f.progressOf(job.runId);
      return line.kind === "working" ? line.doing : null;
    };
    const askModel = () => f.record(job.runId, "runtime.turn_started", { turnIndex: 0 });
    await askModel();
    expect(await doing()).toMatchObject({ activity: "preparing", text: null, icon: "" });
    await f.startStep(job.runId, "call-1", "web_search", "搜昨晚到今早的新闻");
    const { icon } = (await doing()) ?? { icon: "" };
    expect(icon).not.toBe("");
    await f.endStep(job.runId, "call-1", "web_search", true);
    clock.advance(1_000);
    await askModel();
    expect(await doing()).toMatchObject({
      activity: "preparing",
      text: "搜昨晚到今早的新闻",
      icon,
      startedAt: atSecond(1),
      again: false,
    });
    f.live.opening({ threadId: f.threadId, runId: job.runId, words: "我先搜一下，再写成简报。" });
    expect(await doing()).toMatchObject({ text: "我先搜一下，再写成简报。", icon });
    f.live.opening({ threadId: f.threadId, runId: job.runId, words: null });
    expect(await doing()).toMatchObject({ text: "搜昨晚到今早的新闻" });
  });

  it("[ADR-0429] tells a watching App what is stuck after five seconds without any new record, once, and REVERSE: not while the model is thinking", async () => {
    const f = await chat();
    const job = await f.ask("新闻？");
    await f.claim(job.runId);
    const abort = new AbortController();
    const stream = f.gateway(f.projection()).watchExecution({
      authentication: f.authentication,
      subscription: f.envelope("subscription", "thread.execution_events", {
        threadId: f.threadId,
      }) as never,
      signal: abort.signal,
    });
    const lines: string[] = [];
    const next: (() => Promise<unknown> | undefined)[] = [
      () => void clock.advance(4_999),
      () => void clock.advance(1),
      () => f.record(job.runId, "runtime.turn_started", { turnIndex: 0 }),
      () => void clock.advance(5_000),
      () => f.live.routeSwitched(job.runId) as undefined,
      () => f.startThinking(job.runId),
    ];
    await next.shift()?.();
    setTimeout(() => void next.shift()?.(), 60);
    for await (const event of stream) {
      if (event.type !== "thread.execution_records") continue;
      const { line } = event.payload.progress;
      if (line.kind !== "working") continue;
      lines.push(`${line.doing.activity}:${line.doing.text ?? ""}`);
      if (lines.length === 1) continue;
      if (line.doing.activity === "thinking") {
        clock.advance(20_000);
        setTimeout(() => abort.abort(), 60);
      } else await next.shift()?.();
    }
    expect(lines).toEqual([
      "preparing:",
      "stalled:服务器有点慢，还没问到模型",
      "preparing:",
      "stalled:模型还没回应",
      "stalled:模型一直没回应，换了一条路再问",
      "thinking:",
    ]);
  });

  it("says a step runs on the owner's Mac, and REVERSE: not when it runs on Himawari's own computer", async () => {
    const f = await chat();
    const job = await f.ask("用我的 Chrome 看两个网站");
    await f.claim(job.runId);
    const doing = async () => {
      const { line } = await f.progressOf(job.runId);
      return line.kind === "working" ? line.doing.text : line.kind;
    };
    const place = (id: string, where: string) =>
      f.record(job.runId, `runtime.tool_place.${where}`, {}, id);
    await f.startStep(job.runId, "call-1", "browser", "登上你的账号");
    expect(await doing()).toBe("登上你的账号");
    await place("call-1", "mac_chrome");
    expect(await doing()).toBe("登上你的账号 · 在你 Mac 上");
    await f.endStep(job.runId, "call-1", "browser", true);
    await f.startStep(job.runId, "call-2", "browser", "");
    await place("call-2", "mac_chrome");
    expect(await doing()).toBe("在你 Mac 上打开 example.com");
    await f.endStep(job.runId, "call-2", "browser", true);
    await f.startStep(job.runId, "call-3", "browser", "");
    await place("call-3", "own_computer");
    expect(await doing()).toBe("用浏览器打开 example.com");
  });

  it("tells a stopped round from a failed one, with the reason and whether it already tried again", async () => {
    const f = await chat();
    const stopped = await f.ask("停掉的");
    await f.claim(stopped.runId);
    f.setStatus(stopped.runId, "cancelled");
    const once = await f.ask("断了一次");
    await f.claim(once.runId);
    await f.record(once.runId, "runtime.failed", { errorCode: "PI_MODEL_RATE_LIMITED" });
    f.setStatus(once.runId, "failed");
    const twice = await f.ask("断了两次");
    await f.claim(twice.runId);
    await f.record(twice.runId, "runtime.failed", { errorCode: "PI_MODEL_ERROR" });
    await f.record(twice.runId, "runtime.failed", { errorCode: "PI_MODEL_UNAVAILABLE" });
    f.setStatus(twice.runId, "failed");
    const unrecorded = await f.ask("没留下原因");
    await f.claim(unrecorded.runId);
    f.setStatus(unrecorded.runId, "failed");
    const lineOf = async (runId: RunId) => (await f.progressOf(runId)).line;
    expect(await lineOf(stopped.runId)).toEqual({ kind: "stopped" });
    expect(await lineOf(once.runId)).toEqual({
      kind: "failed",
      reasonCode: "PI_MODEL_RATE_LIMITED",
      triedAgain: false,
    });
    expect(await lineOf(twice.runId)).toEqual({
      kind: "failed",
      reasonCode: "PI_MODEL_UNAVAILABLE",
      triedAgain: true,
    });
    expect(await lineOf(unrecorded.runId)).toEqual({
      kind: "failed",
      reasonCode: "RUNTIME_EXECUTION_FAILED",
      triedAgain: false,
    });
  });

  it("shows the same line whether it followed the round all along or only opened it late, and does not read finished rounds again", async () => {
    const f = await chat();
    const job = await f.ask("做很多步");
    await f.claim(job.runId);
    for (let step = 1; step <= 12; step += 1) {
      clock.advance(1_000);
      await f.startStep(job.runId, `call-${step}`, "web_fetch", `第 ${step} 步`);
      const followed = await f.progressOf(job.runId);
      expect(followed.line).toMatchObject({ doing: { text: `第 ${step} 步` } });
      expect(await f.progressOf(job.runId, f.projection())).toEqual(followed);
      await f.endStep(job.runId, `call-${step}`, "web_fetch", step % 3 !== 0);
      expect(await f.progressOf(job.runId, f.projection())).toEqual(await f.progressOf(job.runId));
    }
    await f.record(job.runId, "runtime.failed", { errorCode: "PI_MODEL_ERROR" });
    f.setStatus(job.runId, "failed");
    await f.progressOf(job.runId);
    f.reads.length = 0;
    expect((await f.progressOf(job.runId)).line.kind).toBe("failed");
    expect(f.reads).toEqual([]);
  });

  it("sends the round's line with its records, and again when it starts to wait for a place", async () => {
    const f = await chat();
    const taking = await f.ask("占着位子");
    await f.claim(taking.runId);
    await f.threads.setRunAside({
      ownerId,
      agentId,
      runId: taking.runId,
      reason: "owner_message",
      now: clock.now(),
    });
    const waiting = await f.ask("等位子");
    const abort = new AbortController();
    const stream = f.gateway(f.projection()).watchExecution({
      authentication: f.authentication,
      subscription: f.envelope("subscription", "thread.execution_events", {
        threadId: f.threadId,
      }) as never,
      signal: abort.signal,
    });
    const lines: ThreadRoundProgress["line"]["kind"][] = [];
    for await (const event of stream) {
      if (event.type !== "thread.execution_records" || event.payload.runId !== waiting.runId)
        continue;
      lines.push(event.payload.progress.line.kind);
      if (lines.length === 1)
        await f.dispatch.noteWaitingFor({ runIds: [waiting.runId], waitedForRunId: taking.runId });
      if (lines.length === 2) abort.abort();
    }
    expect(lines).toEqual(["working", "queued"]);
  });

  it("[ADR-0395] tries a failed round again under the same words, adds no message, and puts one round in its place", async () => {
    const f = await chat();
    const said = await f.ask("看看明天的天气");
    await f.claim(said.runId);
    clock.advance(5_000);
    await f.record(said.runId, "run.failed", { reasonCode: "MODEL_UNAVAILABLE" });
    f.setStatus(said.runId, "failed");
    const messages = async () =>
      (await f.threads.listMessages(ownerId, agentId, f.threadId, 0, 50)).map(({ id }) => id);
    expect(await messages()).toEqual([said.messageId]);

    let woken = 0;
    const execution = f.projection();
    const again = new ProductionRoundRetry({
      ownerId,
      agentId,
      threads: f.threads,
      commands: f.commands,
      modelSelection: async () => null,
      wakeRuns: () => {
        woken += 1;
      },
      clock,
    });
    const gateway = f.gateway(execution, (input) => again.retry(input));
    const pressed = await f.put("thread-action:retry");
    const press = (runId: RunId, times: number) =>
      gateway.execute({
        authentication: f.authentication,
        command: f.envelope(
          "command",
          "thread.run.retry",
          { threadId: f.threadId, runId, resultRef: pressed },
          { messageId: `retry-press-${times}`, idempotencyKey: `retry-press-${times}` },
        ) as never,
      });
    await press(said.runId, 1);
    expect(woken).toBe(1);
    expect(await messages()).toEqual([said.messageId]);
    const [retried] = control
      .prepare("SELECT run_id AS runId FROM run_retries WHERE retry_of_run_id = ?")
      .all(said.runId) as { runId: RunId }[];
    if (!retried) throw new Error("no round took its place");
    expect(await f.progressOf(retried.runId, execution)).toMatchObject({
      messageId: said.messageId,
      forMessageId: said.messageId,
      receivedAt: atSecond(5),
      startedAt: null,
      line: { kind: "working", doing: { activity: "preparing" } },
    });
    expect(await f.progressOf(said.runId, execution)).toMatchObject({
      messageId: null,
      forMessageId: null,
    });

    await expect(press(said.runId, 2)).resolves.toMatchObject({ kind: "conflict" });
    expect(control.prepare("SELECT COUNT(*) AS total FROM run_retries").get()).toEqual({
      total: 1,
    });
    f.setStatus(retried.runId, "failed");
    await press(retried.runId, 3);
    expect(control.prepare("SELECT DISTINCT message_id AS id FROM run_retries").all()).toEqual([
      { id: said.messageId },
    ]);
    expect(control.prepare("SELECT COUNT(*) AS total FROM run_retries").get()).toEqual({
      total: 2,
    });
  });

  it("REVERSE: [ADR-0395] a round that is still going, finished or was stopped is not tried again, one whose result nobody knows is", async () => {
    const f = await chat();
    const said = await f.ask("看看明天的天气");
    for (const status of ["running", "completed", "cancelled"]) {
      f.setStatus(said.runId, status);
      expect(
        await f.threads.readRetryableQuestion({
          ownerId,
          agentId,
          threadId: f.threadId,
          runId: said.runId,
        }),
      ).toBeUndefined();
    }
    f.setStatus(said.runId, "reconciling_external_result");
    expect(
      await f.threads.readRetryableQuestion({
        ownerId,
        agentId,
        threadId: f.threadId,
        runId: said.runId,
      }),
    ).toMatchObject({ messageId: said.messageId, retriedByRunId: null });
  });
});
