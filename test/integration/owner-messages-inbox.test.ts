import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  actionIntentFingerprint,
  fixedTimeZone,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  INBOX_LOOP_DEFAULTS,
  RunExecutionInputService,
  type RuntimeRequest,
  type RuntimeSteerNote,
  ThreadCommandService,
} from "@himawari-agent/application";
import {
  chatAppProof,
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createIdempotencyKey,
  createMessageId,
  createOwnerId,
  createRunExecutionLeaseId,
  createSessionId,
  type ProductAuthorityFence,
  type RunId,
} from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import {
  CHAT_OWNER_SPOKEN_TURN,
  CHAT_ROUND_TRIED_AGAIN,
  CHAT_TASK_BOUNDARY,
  OWNER_WORDS_ON_THEIR_OWN,
} from "@himawari-agent/prompt-catalog";
import { createReferenceAdapterSet, ManualClock, testModelEgress } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { applyOwnerPolicyAuthorization } from "../../apps/agent-service/src/owner-policy-authorization.ts";
import { ProductionInbox } from "../../apps/agent-service/src/production-inbox.ts";
import { ProductionInboxWorker } from "../../apps/agent-service/src/production-inbox-worker.ts";
import { ProductionOvertakenWords } from "../../apps/agent-service/src/production-overtaken-words.ts";
import {
  ProductionOwnerMessages,
  registerOwnerMessageSource,
} from "../../apps/agent-service/src/production-owner-messages.ts";
import { ProductionOwnerSteering } from "../../apps/agent-service/src/production-owner-steering.ts";
import { ProductionRoundRetry } from "../../apps/agent-service/src/production-round-retry.ts";
import { ProductionSaidWhileWorking } from "../../apps/agent-service/src/production-said-while-working.ts";
import { ProductionUploadedFiles } from "../../apps/agent-service/src/production-uploaded-files.ts";
import { ProductionVoiceThread } from "../../apps/agent-service/src/production-voice-thread.ts";
import { ProductionWordsPlacement } from "../../apps/agent-service/src/production-words-placement.ts";
import { ModelOutageBreaker } from "../../apps/agent-service/src/retry-backoff.ts";
import { PiAgentRuntimeAdapter } from "../../packages/runtime-pi/src/index.ts";
import {
  createScriptedModelFixture,
  longThought,
  type ScriptedReply,
} from "../../packages/runtime-pi/test/faux-model-fixture.ts";
import {
  allowAdmission,
  fixtureExecutionLease,
} from "../../packages/runtime-pi/test/helpers/admission.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const ownerId = createOwnerId("owner-messages-inbox");
const agentId = createAgentId("agent-messages-inbox");
const deploymentId = createDeploymentId("deployment-messages-inbox");
const authority: ProductAuthorityFence = { deploymentId, authorityEpoch: 1, fencingToken: 1 };
const lease = { leaseId: createAuthorityLeaseId("lease-messages-inbox"), fencingToken: 1 };
const scope = { ownerId, agentId };

interface Judged {
  readonly choice: string;
  readonly confidence: number;
}

interface Asked {
  readonly said: string;
  readonly before: readonly { readonly who: string; readonly text: string }[];
  readonly jobs: readonly {
    readonly id: string;
    readonly asked: string;
    readonly steps: readonly string[];
  }[];
}

const settled = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

describe("the owner's messages go through the inbox", () => {
  useSqliteContractExecution("direct");
  const roots: string[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  async function fixture(
    options: {
      readonly eventsPerRun?: number;
      readonly meansJob?: (question: Asked) => Judged | Promise<Judged>;
    } = {},
  ) {
    const { meansJob } = options;
    const clock = new ManualClock("2026-09-04T00:00:00.000Z");
    const asked: Asked[] = [];
    const judgedOn: { readonly instructions: string; readonly choices: readonly string[] }[] = [];
    const late: { readonly waitedMs: number }[] = [];
    const wordFailures: unknown[] = [];
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-owner-inbox-"));
    roots.push(stateRoot);
    await mkdir(path.join(stateRoot, "data"));
    const databasePath = path.join(stateRoot, "data", "product.sqlite");
    await copyMigratedDatabase(databasePath);
    const database = openQualifiedDatabase(databasePath);
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(agentId, ownerId);
    database
      .prepare(`INSERT INTO deployments
        (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token)
        VALUES (?, ?, ?, 0, 'active', 1, 1)`)
      .run(deploymentId, ownerId, agentId);
    database
      .prepare(`INSERT INTO authority_leases
        (id, owner_id, agent_id, deployment_id, holder_id, authority_epoch, fencing_token,
          acquired_at, expires_at)
        VALUES (?, ?, ?, ?, 'holder-owner-inbox', 1, 1, ?, '2026-09-05T00:00:00.000Z')`)
      .run(lease.leaseId, ownerId, agentId, deploymentId, clock.now());
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath,
      minimumFreeBytes: 0,
      now: () => clock.now(),
    });
    closers.push(() => repository.close());
    const protector = new EnvelopePayloadProtector({
      keys: new InMemoryDevelopmentSecretSource({
        "inbox-key@v1": new Uint8Array(32).fill(29),
      }),
      activeKey: { keyRef: "inbox-key", kekVersion: "v1", dekVersion: "v1" },
    });
    const payloads = repository.payloadStore(ownerId, agentId);
    const put = async (ref: string, text: string) =>
      payloads.put(
        await protector.protect({
          ownerId,
          agentId,
          ref,
          dataClassification: "private",
          contentType: "text/plain",
          createdAt: clock.now(),
          plaintext: new TextEncoder().encode(text),
        }),
      );
    await put("result-owner-inbox", "ok");
    let queued = 0;
    const threads = repository.threadRepository();
    const commands = new ThreadCommandService({
      repository: threads,
      clock,
      authority: () => authority,
      ownerInbox: {
        queued: () => {
          queued += 1;
        },
      },
    });
    const created = await commands.create({
      ownerId,
      agentId,
      idempotencyKey: "owner-inbox-thread",
      resultRef: "result-owner-inbox" as never,
    });
    const threadId = created.thread.id;
    let revision = created.thread.revision;
    const send = async (
      name: string,
      text: string,
      extra: Partial<Parameters<typeof commands.admitOwnerMessage>[0]> = {},
    ) => {
      if (!(await payloads.get(`owner-${name}` as never))) await put(`owner-${name}`, text);
      const admitted = await commands.admitOwnerMessage({
        ownerId,
        agentId,
        threadId,
        expectedThreadRevision: revision,
        sessionId: createSessionId(`session-${name}`),
        idempotencyKey: `owner-${name}`,
        contentRef: `owner-${name}` as never,
        sourceProofRef: `proof:${name}`,
        dataClassification: "private",
        resultRef: "result-owner-inbox" as never,
        ...extra,
      });
      revision = admitted.thread.revision;
      return admitted;
    };
    const steering = new ProductionOwnerSteering({
      ownerId,
      agentId,
      threads,
      payloads,
      protector,
      skills: { readNamedSkill: async () => undefined },
      readCarried: (input) => threads.readCarriedOwnerWords(input),
      ...(meansJob
        ? {
            hearing: {
              receipts: threads,
              withinMs: 5_000,
              now: () => clock.now(),
              onLate: ({ waitedMs }) => late.push({ waitedMs }),
              onFailure: (error) => wordFailures.push(error),
            },
          }
        : {}),
    });
    const whileWorking = meansJob
      ? new ProductionSaidWhileWorking({
          ownerId,
          agentId,
          threads,
          payloads,
          protector,
          judge: {
            settings: () => ({ modelRef: "judge", minConfidence: 900, timeoutMs: 1_000 }),
            judge: async ({ data, instructions, choices }) => {
              judgedOn.push({ instructions, choices });
              const question = data as unknown as Asked;
              asked.push(question);
              return meansJob(question) as never;
            },
          },
          steps: async () => ["正在写 game.html"],
          onFailure: (error) => wordFailures.push(error),
        })
      : undefined;
    let released = 0;
    const takenBack: { readonly runId: string; readonly leavesNoWords: boolean }[] = [];
    const overtaken = new ProductionOvertakenWords({
      ownerId,
      agentId,
      threads,
      runs: repository.runLifecycle(ownerId, agentId, authority),
      calls: undefined,
      cancelRun: async ({ runId, leavesNoWords }) => {
        takenBack.push({ runId, leavesNoWords: leavesNoWords === true });
        exec("UPDATE runs SET status = 'cancelled' WHERE id = ?", runId);
      },
      clock,
      onFailure: (error) => wordFailures.push(error),
    });
    const ownerMessages = new ProductionOwnerMessages({
      ownerId,
      agentId,
      threads,
      steering,
      ...(whileWorking ? { whileWorking } : {}),
      overtaken,
      limit: () => options.eventsPerRun ?? INBOX_LOOP_DEFAULTS.eventsPerRun,
      clock,
      released: () => {
        released += 1;
      },
      pollMs: 1,
    });
    const call = new ProductionVoiceThread({
      ownerId,
      agentId,
      threadId,
      sessionId: createSessionId("session-call"),
      deviceId: "phone-1",
      callId: "call-1",
      threads,
      commands,
      modelSelection: async () => null,
      payloads,
      protector,
      clock,
    });
    const answer = async (runId: RunId, words: string) => {
      const contentRef = `answer-${runId}`;
      await put(contentRef, words);
      const { message } = await commands.commitAssistantMessage({
        ownerId,
        agentId,
        threadId,
        expectedThreadRevision: (await threads.read(ownerId, agentId, threadId))?.revision ?? 0,
        turnId: runId.replace("run:", "turn:") as never,
        runId,
        idempotencyKey: `final:${runId}`,
        contentRef: contentRef as never,
        dataClassification: "private",
        resultRef: "result-owner-inbox" as never,
      });
      return message.id;
    };
    const speech = (messageIds: readonly string[]) =>
      threads.readCallSpeech({ ownerId, agentId, messageIds: messageIds as never });
    const messages = () => threads.listMessages(ownerId, agentId, threadId, 0, 100);
    const typed = async (name: string, text: string) => {
      revision = (await threads.read(ownerId, agentId, threadId))?.revision ?? revision;
      return send(name, text);
    };
    const store = repository.inbox();
    const inbox = new ProductionInbox({ scope, store, payloads, protector, clock });
    registerOwnerMessageSource(inbox.sources);
    const breaker = new ModelOutageBreaker({
      settings: () => ({ firstRetryMs: 60_000, longestRetryMs: 3_600_000 }),
      random: () => 0,
    });
    const worker = new ProductionInboxWorker({
      scope,
      inbox,
      store,
      payloads,
      protector,
      clock,
      delivery: {
        deliver: async (input) => {
          if (input.threadId === null) throw new Error("owner messages name their conversation");
          return ownerMessages.deliver({
            threadId: input.threadId,
            events: input.events,
            signal: input.signal,
          });
        },
      },
      ...(options.eventsPerRun ? { eventsPerRun: options.eventsPerRun } : {}),
      model: breaker,
    });
    const deliver = async () => {
      const claim = await worker.claim();
      if (!claim) return undefined;
      return worker.handle(claim);
    };
    const query = <T>(sql: string, ...args: unknown[]): T[] => {
      const db = openQualifiedDatabase(databasePath);
      try {
        return db.prepare(sql).all(...args) as T[];
      } finally {
        db.close();
      }
    };
    const exec = (sql: string, ...args: unknown[]) => {
      const db = openQualifiedDatabase(databasePath);
      try {
        db.prepare(sql).run(...args);
      } finally {
        db.close();
      }
    };
    const dispatch = repository.runDispatch(ownerId, agentId, authority, lease, "owner-inbox");
    const { ids } = createReferenceAdapterSet({ clock });
    const claimable = async () =>
      (await dispatch.listClaimable({ now: clock.now(), limit: 50 })).map(({ runId }) => runId);
    const status = async (runId: RunId | null | undefined) =>
      runId
        ? (await repository.runLifecycle(ownerId, agentId, authority).readRun(runId))?.run.status
        : undefined;
    const searchTexts = new Map<string, string>();
    const inputFor = async (runId: RunId) => {
      const claimed = await dispatch.claim({
        runId,
        expectedRunRevision: 1,
        expectedLeaseRevision: 0,
        executionLeaseId: createRunExecutionLeaseId(`execution-${runId}`),
        claimedAt: clock.now(),
        expiresAt: "2026-09-05T00:00:00.000Z",
      });
      const source = await repository.runExecutionSource(ownerId, agentId).read(runId);
      if (!source) throw new Error("missing source");
      const held = await dispatch.assertHeld({
        runId,
        expectedLeaseRevision: claimed.revision,
        executionLeaseId: createRunExecutionLeaseId(`execution-${runId}`),
      });
      const service = new RunExecutionInputService({
        roundMs: 60_000,
        source: repository.runExecutionSource(ownerId, agentId),
        artifacts: repository.runPayloadArtifactPort(ownerId, agentId, {
          product: authority,
          lease,
        }),
        payloads,
        protector,
        clock,
        ids,
        dispatch,
        policy: async () => ({
          modelRef: "primary-owner-inbox",
          systemInstructionRef: "result-owner-inbox",
          policyVersion: "production-policy-v1",
          policies: [],
          capabilities: [],
          memoryLimit: 10,
        }),
        folds: threads,
        searchText: ({ runId: id }) => searchTexts.get(id),
      });
      const input = await service.create({
        candidate: {
          ...source,
          runRevision: 1,
          runStatus: "accepted" as const,
          checkpointPhase: null,
          leaseRevision: 0,
          action: "start" as const,
        },
        lease: held,
      });
      const read = async (ref: string) => {
        const payload = await payloads.get(ref as never);
        if (!payload) return undefined;
        return new TextDecoder().decode(await protector.unprotect({ ownerId, agentId, payload }));
      };
      return { source, input, text: await read(input.context.trigger.payloadRef) };
    };
    const rows = () =>
      query<{ sourceRef: string; status: string; outcome: string | null; runId: string | null }>(
        `SELECT source_ref AS sourceRef, status, outcome, run_id AS runId FROM inbox_events
         WHERE source_kind = 'owner_message' ORDER BY created_at, rowid`,
      );
    const receipt = async (runId: RunId | null | undefined) =>
      (await threads.readRoundFacts({ ownerId, agentId, runIds: [runId as RunId] }))[0]?.receipt;
    return {
      asked,
      judgedOn,
      late,
      wordFailures,
      overtaken,
      takenBack,
      receipt,
      clock,
      repository,
      databasePath,
      stateRoot,
      threadId,
      threads,
      commands,
      send,
      typed,
      call,
      answer,
      speech,
      messages,
      deliver,
      worker,
      breaker,
      steering,
      store,
      payloads,
      protector,
      query,
      exec,
      claimable,
      status,
      inputFor,
      searchTexts,
      rows,
      queued: () => queued,
      released: () => released,
    };
  }

  it("[ADR-0285] writes the message and its inbox row together, and her run waits for the inbox", async () => {
    const f = await fixture();
    const first = await f.send("a", "查东京天气");
    expect(f.queued()).toBe(1);
    expect(f.rows()).toEqual([
      { sourceRef: first.message.id, status: "queued", outcome: null, runId: null },
    ]);
    expect(await f.claimable()).toEqual([]);
    await f.deliver();
    expect(f.rows()).toEqual([
      {
        sourceRef: first.message.id,
        status: "done",
        outcome: "answered",
        runId: first.message.runId,
      },
    ]);
    expect(f.released()).toBe(1);
    expect(await f.claimable()).toEqual([first.message.runId]);
  });

  it("REVERSE: sending the same message twice keeps one message, one row and one run", async () => {
    const f = await fixture();
    const first = await f.send("same", "一");
    const db = openQualifiedDatabase(f.databasePath);
    const revision = (
      db.prepare("SELECT revision FROM threads WHERE id = ?").get(f.threadId) as {
        revision: number;
      }
    ).revision;
    db.close();
    const repeated = await new ThreadCommandService({
      repository: f.repository.threadRepository(),
      clock: f.clock,
      authority: () => authority,
      ownerInbox: { queued: () => undefined },
    }).admitOwnerMessage({
      ownerId,
      agentId,
      threadId: f.threadId,
      expectedThreadRevision: revision - 1,
      sessionId: createSessionId("session-same"),
      idempotencyKey: "owner-same",
      contentRef: "owner-same" as never,
      sourceProofRef: "proof:same",
      dataClassification: "private",
      resultRef: "result-owner-inbox" as never,
    });
    expect(repeated.message.id).toBe(first.message.id);
    expect(f.rows()).toHaveLength(1);
    expect(f.query("SELECT id FROM runs")).toHaveLength(1);
  });

  it("[ADR-0285] answers three messages sent in a row in one run and completes the others", async () => {
    const f = await fixture();
    const first = await f.send("a", "查东京天气");
    const second = await f.send("b", "查今天科技新闻");
    const third = await f.send("c", "查附近评分高的拉面店");
    await f.deliver();
    expect(f.rows().map(({ outcome, runId }) => [outcome, runId])).toEqual([
      ["answered", first.message.runId],
      ["folded", first.message.runId],
      ["folded", first.message.runId],
    ]);
    expect(await f.claimable()).toEqual([first.message.runId]);
    expect(await f.status(second.message.runId)).toBe("completed");
    expect(await f.status(third.message.runId)).toBe("completed");
    const run = await f.inputFor(first.message.runId as RunId);
    expect(run.input.context.trigger.payloadRef).toBe(`fold-prompt:${first.message.runId}`);
    expect(run.text).toContain(`<owner-message id="${first.message.id}">\n查东京天气`);
    expect(run.text).toContain(`<owner-message id="${second.message.id}">\n查今天科技新闻`);
    expect(run.text).toContain(`<owner-message id="${third.message.id}">\n查附近评分高的拉面店`);
    expect(run.input.context.memoryQueryText).toBe(
      "查东京天气\n\n查今天科技新闻\n\n查附近评分高的拉面店",
    );
    expect(run.text?.split("查东京天气")).toHaveLength(2);
    expect(run.text?.indexOf("查东京天气")).toBeLessThan(run.text?.indexOf("拉面店") ?? 0);
  });

  it("[ADR-0285] folds a message sent while the first still waits to start into that run", async () => {
    const f = await fixture();
    const first = await f.send("a", "一");
    await f.deliver();
    const later = await f.send("b", "二");
    await f.deliver();
    expect(f.rows().map(({ outcome, runId }) => [outcome, runId])).toEqual([
      ["answered", first.message.runId],
      ["folded", first.message.runId],
    ]);
    const run = await f.inputFor(first.message.runId as RunId);
    expect(run.text).toContain(`<owner-message id="${later.message.id}">\n二`);
  });

  it("[ADR-0388] answers what was asked in the App and in LINE one by one, and folds two from LINE", async () => {
    const f = await fixture();
    const fromLine = (id: string) => ({ sourceProofRef: chatAppProof("line", id) });
    const app = await f.send("a", "在 App 里问的");
    const line = await f.send("b", "在 LINE 里问的", fromLine("m1"));
    const lineAgain = await f.send("c", "在 LINE 里接着问", fromLine("m2"));
    await f.deliver();
    await f.deliver();
    expect(f.rows().map(({ outcome, runId }) => [outcome, runId])).toEqual([
      ["answered", app.message.runId],
      ["answered", line.message.runId],
      ["folded", line.message.runId],
    ]);
    f.exec("UPDATE runs SET status = 'completed' WHERE id = ?", app.message.runId);
    const both = await f.inputFor(line.message.runId as RunId);
    expect(both.text).toContain(
      `<owner-message id="${line.message.id}" source="chat-app" app="line">\n在 LINE 里问的`,
    );
    expect(both.text).toContain(
      `<owner-message id="${lineAgain.message.id}" source="chat-app" app="line">\n在 LINE 里接着问`,
    );
    expect(both.text).not.toContain("在 App 里问的");
    const source =
      /<owner-message id="[^"]+" (source="[^"]+")/u.exec(both.text ?? "")?.[1] ?? "none";
    expect(CHAT_TASK_BOUNDARY.text).toContain(`<owner-message> 带 ${source} 的`);
  });

  it("[I-261225-f0qx] a tapped option reaches the model as Himawari's own wording, and typed words do not", async () => {
    const f = await fixture();
    const tapped = await f.send("tap", "从 App 导出 JSON 发我", {
      messageId: createMessageId("message:option:export"),
    });
    await f.deliver();
    const picked = await f.inputFor(tapped.message.runId as RunId);
    expect(picked.text).toBe(
      '<owner-message id="message:option:export" source="tapped-option">\n从 App 导出 JSON 发我\n</owner-message>',
    );
    expect(CHAT_TASK_BOUNDARY.text).toContain('<owner-message> 带 source="tapped-option" 的');
    f.exec("UPDATE runs SET status = 'completed' WHERE id = ?", tapped.message.runId);
    const typed = await f.send("typed", "从 App 导出 JSON 发我");
    await f.deliver();
    expect((await f.inputFor(typed.message.runId as RunId)).text).toBe("从 App 导出 JSON 发我");
  });

  it("REVERSE: a message from LINE is not slipped into an answer that goes to the App", async () => {
    const f = await fixture();
    const first = await f.send("a", "帮我比较三家牙科诊所");
    await f.deliver();
    const firstRun = first.message.runId as RunId;
    f.exec("UPDATE runs SET status = 'running' WHERE id = ?", firstRun);
    const notes: unknown[] = [];
    const stop = f.steering.subscribe(firstRun, (note) => {
      notes.push(note);
      return true;
    });
    const later = await f.send("b", "明天几点的飞机", {
      sourceProofRef: chatAppProof("line", "m1"),
    });
    await f.deliver();
    stop();
    expect(notes).toEqual([]);
    expect(f.rows().at(-1)).toMatchObject({ outcome: "answered", runId: later.message.runId });
  });

  it("[ADR-0285] steers a message sent while her answer runs into that run, once", async () => {
    const f = await fixture();
    const first = await f.send("a", "帮我比较三家牙科诊所");
    await f.deliver();
    const firstRun = first.message.runId as RunId;
    f.exec("UPDATE runs SET status = 'running' WHERE id = ?", firstRun);
    const notes: { ref: string; modelContent: string }[] = [];
    const stop = f.steering.subscribe(firstRun, (note) => {
      notes.push(note);
      return true;
    });
    const later = await f.send("b", "只要周六开门的");
    await f.deliver();
    expect(notes).toHaveLength(1);
    expect(notes[0]?.modelContent).toBe(
      `<owner-message id="${later.message.id}">\n只要周六开门的\n</owner-message>`,
    );
    expect(await f.status(later.message.runId)).toBe("completed");
    const third = await f.send("c", "再加一条：要能刷卡");
    await f.deliver();
    stop();
    expect(notes).toHaveLength(2);
    expect(notes[1]?.modelContent).toContain("要能刷卡");
    expect(f.rows().map(({ outcome, runId }) => [outcome, runId])).toEqual([
      ["answered", firstRun],
      ["steered", firstRun],
      ["steered", firstRun],
    ]);
    expect(await f.status(third.message.runId)).toBe("completed");
  });

  it("[REPLY] quotes the message a follow-up sent while her answer runs replies to", async () => {
    const f = await fixture();
    const first = await f.send("a", "帮我比较三家牙科诊所");
    await f.deliver();
    const firstRun = first.message.runId as RunId;
    f.exec("UPDATE runs SET status = 'running' WHERE id = ?", firstRun);
    const notes: string[] = [];
    const stop = f.steering.subscribe(firstRun, (note) => notes.push(note.modelContent) > 0);
    const reply = await f.send("b", `<reply to="${first.message.id}"/>\n改成两家就行`);
    await f.deliver();
    const lost = await f.send("c", '<reply to="message-gone"/>\n要能刷卡');
    await f.deliver();
    stop();
    expect(notes).toEqual([
      `<owner-message id="${reply.message.id}">\n<reply-to role="user">\n帮我比较三家牙科诊所\n</reply-to>\n\n改成两家就行\n</owner-message>`,
      `<owner-message id="${lost.message.id}">\n要能刷卡\n</owner-message>`,
    ]);
  });

  it("[ADR-0409] tells a spoken turn and a chat-app turn to send passwords to the card on the phone", async () => {
    const f = await fixture();
    const first = await f.send("a", "帮我比较三家牙科诊所");
    await f.deliver();
    const firstRun = first.message.runId as RunId;
    f.exec("UPDATE runs SET status = 'running' WHERE id = ?", firstRun);
    const notes: string[] = [];
    const stop = f.steering.subscribe(firstRun, (note) => notes.push(note.modelContent) > 0);
    await f.send("b", "我把密码念给你", { sourceProofRef: "device-talk:phone-1" });
    await f.deliver();
    await f.send("c", "不用念了");
    await f.deliver();
    stop();
    expect(notes[0]).toContain("手机上有张卡，请在那里填");
    expect(notes[1]).not.toContain("手机上有张卡");
    expect(CHAT_TASK_BOUNDARY.text).toContain("手机上有张卡，请在那里填");
  });

  it("marks a voice message and adds the spoken-turn note when steering it", async () => {
    const f = await fixture();
    const first = await f.send("a", "帮我比较三家牙科诊所");
    await f.deliver();
    const firstRun = first.message.runId as RunId;
    f.exec("UPDATE runs SET status = 'running' WHERE id = ?", firstRun);
    const notes: string[] = [];
    const stop = f.steering.subscribe(firstRun, (note) => notes.push(note.modelContent) > 0);
    const voice = await f.send("b", "只要周六开门的", { sourceProofRef: "device-voice:phone-1" });
    await f.deliver();
    const talk = await f.send("c", "要能刷卡", { sourceProofRef: "device-talk:phone-1" });
    await f.deliver();
    stop();
    expect(notes).toEqual([
      `<owner-message id="${voice.message.id}" source="phone-voice">\n只要周六开门的\n</owner-message>`,
      `<owner-message id="${talk.message.id}">\n要能刷卡\n</owner-message>\n\n${CHAT_OWNER_SPOKEN_TURN.text}`,
    ]);
  });

  it("[ADR-0428-D1] hands a sentence of a call to the main conversation like a typed one, marked only as spoken in a call", async () => {
    const f = await fixture();
    const { messageId, runId } = f.call.idsOf("call-1:1");
    const said = {
      sentenceId: "call-1:1",
      text: "明天下午三点提醒我给千叶打电话",
      occurredAt: "2026-09-04T00:00:00.000Z",
    };
    expect(await f.call.admit(said)).toEqual({ messageId });
    expect(await f.call.admit(said)).toEqual({ messageId });
    await f.deliver();

    expect((await f.inputFor(runId)).text).toBe(
      `<owner-message id="${messageId}" source="voice-call">\n明天下午三点提醒我给千叶打电话\n</owner-message>`,
    );
    expect(await f.messages()).toMatchObject([{ id: messageId, role: "owner", runId }]);
    expect(await f.speech([messageId])).toMatchObject([
      { messageId, callId: "call-1", cut: false },
    ]);
  });

  it("[ADR-0428-D12] steers what is said in the call into the run that is already working", async () => {
    const f = await fixture();
    const first = await f.typed("a", "帮我比较三家牙科诊所");
    await f.deliver();
    const firstRun = first.message.runId as RunId;
    f.exec("UPDATE runs SET status = 'running' WHERE id = ?", firstRun);
    const notes: string[] = [];
    const stop = f.steering.subscribe(firstRun, (note) => notes.push(note.modelContent) > 0);
    const { messageId } = await f.call.admit({
      sentenceId: "call-1:1",
      text: "只要周六开门的",
      occurredAt: "2026-09-04T00:00:00.000Z",
    });
    await f.deliver();
    stop();
    expect(notes).toEqual([
      `<owner-message id="${messageId}" source="voice-call">\n只要周六开门的\n</owner-message>`,
    ]);
  });

  it("[ADR-0428-D5] marks where the reading of an answer stopped, once", async () => {
    const f = await fixture();
    const { runId } = f.call.idsOf("call-1:1");
    await f.call.admit({
      sentenceId: "call-1:1",
      text: "周六开门的有哪家",
      occurredAt: "2026-09-04T00:00:00.000Z",
    });
    await f.deliver();
    const answered = await f.answer(runId, "南口那家周六开门。");
    await f.call.stoppedReading({ messageId: answered, lastWords: "南口那家" });
    await f.call.stoppedReading({ messageId: answered, lastWords: "南口那家" });
    const [mark, ...others] = await f.speech([answered]);
    expect(others).toEqual([]);
    expect(mark).toMatchObject({ messageId: answered, callId: "call-1", cut: true });
    expect(mark?.notesRef).toMatch(/^call-stopped:/);
  });

  it("REVERSE: a reading mark on a message that was never said is refused", async () => {
    const f = await fixture();
    const first = await f.typed("a", "你好");
    await expect(
      f.call.stoppedReading({ messageId: first.message.id, lastWords: "你好" }),
    ).rejects.toMatchObject({ code: "PORT_NOT_FOUND" });
    expect(await f.speech([first.message.id])).toEqual([]);
  });

  it("lists a file sent while her answer runs among the uploaded files", async () => {
    const f = await fixture();
    const first = await f.send("a", "帮我看看这份行程");
    await f.deliver();
    const firstRun = first.message.runId as RunId;
    f.exec("UPDATE runs SET status = 'running' WHERE id = ?", firstRun);
    const stop = f.steering.subscribe(firstRun, () => true);
    const later = await f.send(
      "b",
      '还有这个\n\n<file name="北海道.md" ref="owner-file" bytes="12" kind="text"/>',
    );
    await f.deliver();
    stop();
    const store = f.repository.threadArtifacts();
    let next = 0;
    const uploads = new ProductionUploadedFiles({
      threads: f.repository.threadRepository(),
      payloads: f.payloads,
      protector: f.protector,
      store,
      ids: { next: (name: string) => `${name}-inbox-${++next}` },
      now: () => f.clock.now(),
    });
    await uploads.start({ ownerId, agentId, threadId: f.threadId, runId: firstRun } as never);
    const listed = await store.list({
      ownerId,
      agentId,
      threadId: null,
      kind: null,
      search: null,
      before: null,
      origin: "uploaded",
      limit: 10,
    });
    expect(listed.items.map(({ path: name, runId }) => [name, runId])).toEqual([
      ["北海道.md", later.message.runId],
    ]);
  });

  it("REVERSE: when the running answer cannot take the message, it gets its own run", async () => {
    const f = await fixture();
    const first = await f.send("a", "一");
    await f.deliver();
    const firstRun = first.message.runId as RunId;
    f.exec("UPDATE runs SET status = 'running' WHERE id = ?", firstRun);
    const stop = f.steering.subscribe(firstRun, () => false);
    const later = await f.send("b", "二");
    await f.deliver();
    stop();
    expect(await f.status(later.message.runId)).toBe("accepted");
    expect(f.rows().at(-1)).toMatchObject({ outcome: "answered", runId: later.message.runId });
    expect(
      await f.repository
        .threadRepository()
        .readFoldedOwnerMessages({ ownerId, agentId, runId: firstRun }),
    ).toEqual([]);
  });

  it("REVERSE: does not steer into a run that waits on an approval card", async () => {
    const f = await fixture();
    const first = await f.send("a", "一");
    await f.deliver();
    const firstRun = first.message.runId as RunId;
    f.exec("UPDATE runs SET status = 'awaiting_approval' WHERE id = ?", firstRun);
    let called = false;
    const stop = f.steering.subscribe(firstRun, () => {
      called = true;
      return true;
    });
    const later = await f.send("b", "二");
    await f.deliver();
    stop();
    expect(called).toBe(false);
    expect(await f.status(later.message.runId)).toBe("accepted");
    expect(await f.claimable()).toContain(later.message.runId);
  });

  it("[I-261223-msdr] answers at once when only a background command of the previous answer still runs", async () => {
    const f = await fixture();
    const first = await f.send("a", "把 12 月的月结跑一遍");
    await f.deliver();
    const firstRun = first.message.runId as RunId;
    f.exec("UPDATE runs SET status = 'running' WHERE id = ?", firstRun);
    f.exec(
      `INSERT INTO run_background_holds
        (owner_id, agent_id, run_id, task_ref, thread_id, started_at, deadline_at, parked_at)
        VALUES (?, ?, ?, 'background-command:closing', ?, ?, '2026-09-04T00:30:00.000Z', ?)`,
      ownerId,
      agentId,
      firstRun,
      f.threadId,
      f.clock.now(),
      f.clock.now(),
    );
    await f.repository.threadRepository().setRunAside({
      ownerId,
      agentId,
      runId: firstRun,
      reason: "background_command",
      now: f.clock.now(),
    });
    const later = await f.send("b", "350 美元是多少日元");
    const delivered = f.deliver();
    const placed = await Promise.race([
      delivered.then(() => "placed" as const),
      new Promise<"waiting">((resolve) => setTimeout(() => resolve("waiting"), 1_000)),
    ]);
    const claimable = await f.claimable();
    f.exec("UPDATE runs SET status = 'completed' WHERE id = ?", firstRun);
    await delivered;
    expect(placed).toBe("placed");
    expect(claimable).toEqual([later.message.runId]);
    expect(f.rows().at(-1)).toMatchObject({ outcome: "answered", runId: later.message.runId });
  });

  it("[I-261223-ow8q] in the real order of 2026-12-23, starts the next question at once after the old job got its yes", async () => {
    const f = await fixture();
    const placedWithin = async (delivered: Promise<unknown>, milliseconds: number) =>
      Promise.race([
        delivered.then(() => true),
        new Promise<false>((resolve) => setTimeout(() => resolve(false), milliseconds)),
      ]);
    const job = await f.send("job", "用浏览器依次试五个网站");
    await f.deliver();
    const jobRun = job.message.runId as RunId;
    f.exec("UPDATE runs SET status = 'running' WHERE id = ?", jobRun);
    f.exec("UPDATE runs SET status = 'awaiting_approval' WHERE id = ?", jobRun);

    const yen = await f.send("yen", "350 美元是多少日元");
    await f.deliver();
    expect(await f.claimable()).toEqual([yen.message.runId]);
    f.exec("UPDATE runs SET status = 'completed' WHERE id = ?", yen.message.runId);

    f.exec("UPDATE runs SET status = 'running' WHERE id = ?", jobRun);
    const mail = await f.send("mail", "今早有啥新邮件");
    const delivered = f.deliver();
    const placed = await placedWithin(delivered, 1_000);
    const claimable = await f.claimable();
    f.exec("UPDATE runs SET status = 'completed' WHERE id = ?", jobRun);
    await delivered;
    expect(placed).toBe(true);
    expect(claimable).toEqual([mail.message.runId]);
  });

  describe("[ADR-0395] when the old job is in the middle of a step", () => {
    type Fixture = Awaited<ReturnType<typeof fixture>>;

    const toolAction = (f: Fixture, runId: RunId): GovernedActionIntent => ({
      id: "intent-owner-inbox-tool",
      contractVersion: "authorization.v2",
      ownerId,
      agentId,
      runId,
      threadId: f.threadId,
      capabilityRef: "coding",
      capabilityVersion: "1",
      operation: "bash",
      resourceRef: "workspace",
      actionKind: "INSTALL_OR_EXECUTE_CODE",
      targets: [{ type: "file", ref: "workspace" }],
      resourceRefs: ["workspace"],
      dataClassification: "private",
      sideEffect: "reversible",
      estimatedCostMicros: 0,
      frequency: { count: 1, intervalMs: null },
      idempotencyKey: createIdempotencyKey("intent-owner-inbox-tool"),
      reversible: true,
      requestedAt: f.clock.now(),
      disclosure: "none",
      recipients: [],
      credentialOrAccessChange: false,
      expiresAt: "2026-09-04T01:00:00.000Z",
      modelClassification: {
        actionKind: "INSTALL_OR_EXECUTE_CODE",
        suggestedRisk: "LOW",
        reasonCode: "sandbox",
      },
      deterministicFacts: [],
      finalRisk: "LOW",
    });

    async function allowedByStandingPolicy(f: Fixture, runId: RunId) {
      f.exec(
        `INSERT INTO product_state_records (key, owner_id, agent_id, revision, value_json, updated_at)
         VALUES ('workspace-authorization', ?, ?, 1, '{"enabled":true}', ?)`,
        ownerId,
        agentId,
        f.clock.now(),
      );
      await applyOwnerPolicyAuthorization({
        store: f.repository.authorizationStore(),
        clock: f.clock,
        ids: createReferenceAdapterSet({ clock: f.clock }).ids,
        intent: toolAction(f, runId),
        key: "workspace-authorization",
        revision: 1,
        auditId: "audit-owner-inbox-tool",
        auditAction: "workspace.authorize",
        appendAudit: (record) => f.repository.auditLedger().append(record),
      });
    }

    async function allowedOnACard(f: Fixture, runId: RunId) {
      const intent = toolAction(f, runId);
      const card: GovernedApprovalRequest = {
        id: "approval-owner-inbox-card",
        revision: 1,
        ownerId,
        agentId,
        runId,
        intentId: intent.id,
        intentSnapshot: intent,
        semanticSnapshotHash: actionIntentFingerprint(intent),
        status: "pending",
        deliveryState: "deliverable",
        requestedAt: intent.requestedAt,
        expiresAt: intent.expiresAt,
        decidedAt: null,
        grantId: null,
        finalRisk: intent.finalRisk,
        recentAuthenticationRequired: false,
        recentAuthenticationRef: null,
      };
      await f.repository.authorizationStore().createApproval(card);
    }

    async function inAStep(before?: (f: Fixture, runId: RunId) => Promise<void>) {
      const f = await fixture();
      const job = await f.send("job", "用浏览器依次试五个网站");
      await f.deliver();
      const jobRun = job.message.runId as RunId;
      await before?.(f, jobRun);
      f.exec("UPDATE runs SET status = 'running' WHERE id = ?", jobRun);
      const step = f.steering.follow(jobRun);
      const later = await f.send("later", "只要周六开门的");
      let placed = false;
      const delivered = f.deliver().then(() => {
        placed = true;
      });
      const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
      await settle();
      expect(placed).toBe(false);
      const asides = () => f.query("SELECT run_id, reason FROM run_set_asides");
      return { f, jobRun, step, later, delivered, settle, asides, placed: () => placed };
    }

    it("joins the same round when the step ends within 3 seconds", async () => {
      const { f, jobRun, step, later, delivered, asides } = await inAStep();
      f.clock.advance(2_999);
      const notes = await step.take();
      await delivered;
      expect(notes.map(({ modelContent }) => modelContent)).toEqual([
        `<owner-message id="${later.message.id}">\n只要周六开门的\n</owner-message>`,
      ]);
      expect(f.rows().at(-1)).toMatchObject({ outcome: "steered", runId: jobRun });
      expect(asides()).toEqual([]);
    });

    it("[REPLY] quotes the replied-to message when the step picks the follow-up up", async () => {
      const f = await fixture();
      const job = await f.send("job", "用浏览器依次试五个网站");
      await f.deliver();
      const jobRun = job.message.runId as RunId;
      f.exec("UPDATE runs SET status = 'running' WHERE id = ?", jobRun);
      const step = f.steering.follow(jobRun);
      const later = await f.send("later", `<reply to="${job.message.id}"/>\n只要周六开门的`);
      const delivered = f.deliver();
      await new Promise((resolve) => setTimeout(resolve, 60));
      const notes = await step.take();
      await delivered;
      expect(notes.map(({ modelContent }) => modelContent)).toEqual([
        `<owner-message id="${later.message.id}">\n<reply-to role="user">\n用浏览器依次试五个网站\n</reply-to>\n\n只要周六开门的\n</owner-message>`,
      ]);
      step.close();
    });

    it("[I-261224-c1ej] a tool the standing permission let through is not a stop: the reply still joins the same round", async () => {
      const { f, jobRun, step, delivered, asides } = await inAStep(allowedByStandingPolicy);
      expect(f.query("SELECT status FROM approval_requests WHERE run_id = ?", jobRun)).toEqual([
        { status: "approved" },
      ]);
      f.clock.advance(2_999);
      expect(await step.take()).toHaveLength(1);
      await delivered;
      expect(f.rows().at(-1)).toMatchObject({ outcome: "steered", runId: jobRun });
      expect(asides()).toEqual([]);
    });

    it("REVERSE: a card the owner really had to answer is a stop, and the next question starts at once", async () => {
      const f = await fixture();
      const job = await f.send("job", "用浏览器依次试五个网站");
      await f.deliver();
      const jobRun = job.message.runId as RunId;
      await allowedOnACard(f, jobRun);
      f.exec("UPDATE runs SET status = 'running' WHERE id = ?", jobRun);
      f.steering.follow(jobRun);
      const later = await f.send("later", "今早有啥新邮件");
      await f.deliver();
      expect(f.rows().at(-1)).toMatchObject({ outcome: "answered", runId: later.message.runId });
      expect(f.query("SELECT run_id, reason FROM run_set_asides")).toEqual([
        { run_id: jobRun, reason: "owner_message" },
      ]);
    });

    it("goes ahead on its own after 3 seconds, and the old job never sees it", async () => {
      const { f, jobRun, step, later, delivered, asides } = await inAStep();
      f.clock.advance(3_000);
      await delivered;
      expect(f.rows().at(-1)).toMatchObject({ outcome: "answered", runId: later.message.runId });
      expect(asides()).toEqual([{ run_id: jobRun, reason: "owner_message" }]);
      expect(await f.claimable()).toEqual([later.message.runId]);
      expect(await step.take()).toEqual([]);
      expect(await f.status(jobRun)).toBe("running");
    });

    it("waits past 3 seconds while the old round writes its answer, then joins it", async () => {
      const { f, jobRun, step, delivered, settle, asides, placed } = await inAStep();
      step.answering(true);
      f.clock.advance(10_000);
      await settle();
      expect(placed()).toBe(false);
      expect(asides()).toEqual([]);
      expect(await step.take()).toHaveLength(1);
      await delivered;
      expect(f.rows().at(-1)).toMatchObject({ outcome: "steered", runId: jobRun });
    });

    it("gives up tidying the conversation for a reply to an answer already said, and answers it in the next round", async () => {
      const { f, jobRun, step, later, delivered, settle, asides, placed } = await inAStep();
      let abandoned = 0;
      step.tidying(() => {
        abandoned += 1;
      });
      expect(abandoned).toBe(1);
      f.clock.advance(10_000);
      await settle();
      expect(placed()).toBe(false);
      expect(asides()).toEqual([]);
      f.exec("UPDATE runs SET status = 'completed' WHERE id = ?", jobRun);
      step.close();
      await delivered;
      expect(f.rows().at(-1)).toMatchObject({ outcome: "answered", runId: later.message.runId });
      expect(asides()).toEqual([]);
    });

    it("gives up tidying that had already begun when the reply comes; REVERSE: without a reply it goes on", async () => {
      const f = await fixture();
      const job = await f.send("job", "今早有啥新邮件");
      await f.deliver();
      const jobRun = job.message.runId as RunId;
      f.exec("UPDATE runs SET status = 'running' WHERE id = ?", jobRun);
      const step = f.steering.follow(jobRun);
      let abandoned = 0;
      step.tidying(() => {
        abandoned += 1;
        f.exec("UPDATE runs SET status = 'completed' WHERE id = ?", jobRun);
        step.close();
      });
      expect(abandoned).toBe(0);
      const later = await f.send("later", "继续前面那个");
      await f.deliver();
      expect(abandoned).toBe(1);
      expect(f.rows().at(-1)).toMatchObject({ outcome: "answered", runId: later.message.runId });
      expect(f.query("SELECT run_id FROM run_set_asides")).toEqual([]);
    });

    it("REVERSE: starts as the next round, with nothing set aside, when the old round ends first", async () => {
      const { f, jobRun, step, later, delivered, asides } = await inAStep();
      f.exec("UPDATE runs SET status = 'completed' WHERE id = ?", jobRun);
      step.close();
      await delivered;
      expect(f.rows().at(-1)).toMatchObject({ outcome: "answered", runId: later.message.runId });
      expect(asides()).toEqual([]);
    });
  });

  describe("[ADR-0418] [I-261228-tr1q] words said while a job is running", () => {
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    const sure = (choice: string) => ({ choice, confidence: 980 });
    const theJob = () => sure("job_1");

    const working = async (f: Fixture, name = "job", words = "做一个戳泡泡的小游戏") => {
      const { message } = await f.send(name, words);
      await f.deliver();
      const runId = message.runId as RunId;
      f.exec("UPDATE runs SET status = 'running' WHERE id = ?", runId);
      const notes: RuntimeSteerNote[] = [];
      let listens = true;
      f.steering.follow(runId);
      const stop = f.steering.subscribe(runId, (note) => {
        if (listens) notes.push(note);
        return listens;
      });
      return {
        runId,
        messageId: message.id,
        notes,
        stop,
        turnsAway: () => {
          listens = false;
        },
        hears: async () => {
          f.steering.heard(
            runId,
            notes.map(({ ref }) => ref),
            f.clock.now(),
          );
          await settled();
        },
      };
    };

    it("goes into the job at once, without the three-second wait or a round of its own, and says when it was heard", async () => {
      const f = await fixture({ meansJob: theJob });
      const job = await working(f);
      const later = await f.send("later", "泡泡要粉色和黄色");
      await f.deliver();
      expect(f.asked).toEqual([
        {
          before: [{ who: "user", text: "做一个戳泡泡的小游戏" }],
          said: "泡泡要粉色和黄色",
          jobs: [{ id: "job_1", asked: "做一个戳泡泡的小游戏", steps: ["正在写 game.html"] }],
        },
      ]);
      expect(job.notes).toHaveLength(1);
      expect(job.notes[0]).toMatchObject({ cutsIn: true });
      expect(job.notes[0]?.modelContent).toContain("泡泡要粉色和黄色");
      expect(job.notes[0]?.modelContent).toContain("先用一句话告诉用户改什么、留什么");
      expect(f.rows().at(-1)).toMatchObject({ outcome: "steered", runId: job.runId });
      expect(await f.claimable()).toEqual([]);
      expect(f.query("SELECT run_id FROM run_set_asides")).toEqual([]);
      expect(await f.receipt(later.message.runId)).toMatchObject({
        meant: "this_job",
        jobRunId: job.runId,
        jobMessageId: job.messageId,
        heardAt: null,
      });
      f.clock.advance(1_000);
      await job.hears();
      expect((await f.receipt(later.message.runId))?.heardAt).toBe(f.clock.now());
      expect(f.late).toEqual([]);
      expect(f.wordFailures).toEqual([]);
    });

    it("REVERSE: another matter is answered at once on its own, and the job is not told a word", async () => {
      const f = await fixture({ meansJob: () => sure("separate") });
      const job = await working(f);
      const later = await f.send("later", "明天东京几度？");
      await f.deliver();
      expect(job.notes).toEqual([]);
      expect(f.rows().at(-1)).toMatchObject({ outcome: "answered", runId: later.message.runId });
      expect(await f.claimable()).toEqual([later.message.runId]);
      expect(await f.status(job.runId)).toBe("running");
      expect(await f.receipt(later.message.runId)).toMatchObject({
        meant: "something_else",
        heardAt: null,
      });
      await job.hears();
      expect((await f.receipt(later.message.runId))?.heardAt).toBeNull();
    });

    const theSameJob = () => sure("still_job_1");
    const finishes = (f: Fixture, runId: RunId, status = "completed") => {
      f.exec("UPDATE runs SET status = ? WHERE id = ?", status, runId);
      return f.overtaken.told(runId);
    };

    it("[ADR-0437-D1] every kind of answer the judge may give is explained in the question it is asked", async () => {
      const f = await fixture({ meansJob: theSameJob });
      await working(f);
      await f.send("urge", "好了没有");
      await f.deliver();
      const [question] = f.judgedOn;
      expect(question?.choices).toEqual(["job_1", "still_job_1", "separate"]);
      for (const explained of ["选那一件的 id", "选 still_ 加那一件的 id", "选 separate"])
        expect(question?.instructions).toContain(explained);
    });

    it("[ADR-0437-D4] typed urging is answered on its own, and is taken back without a trace once the job has answered first", async () => {
      const f = await fixture({ meansJob: theSameJob });
      const job = await working(f);
      const urge = await f.send("urge", "好了没有");
      await f.deliver();
      expect(job.notes).toEqual([]);
      expect(await f.claimable()).toEqual([urge.message.runId]);
      expect(await f.receipt(urge.message.runId)).toMatchObject({
        meant: "same_job",
        jobRunId: job.runId,
        heardAt: null,
      });
      await f.answer(job.runId, "做好了，点开就能玩。");
      f.clock.advance(1_000);
      await finishes(f, job.runId);
      expect(f.takenBack).toEqual([{ runId: urge.message.runId, leavesNoWords: true }]);
      expect(await f.receipt(urge.message.runId)).toMatchObject({ heardAt: f.clock.now() });
      expect(f.wordFailures).toEqual([]);
    });

    it("[ADR-0437-D4] a job that failed also takes the urging back; REVERSE: one stopped by the owner, or one that said nothing, leaves it to be answered", async () => {
      for (const [status, taken] of [
        ["failed", 1],
        ["cancelled", 0],
        ["completed", 0],
      ] as const) {
        const f = await fixture({ meansJob: theSameJob });
        const job = await working(f);
        await f.send("urge", "好了没有");
        await f.deliver();
        await finishes(f, job.runId, status);
        expect(f.takenBack).toHaveLength(taken);
      }
    });

    it("[ADR-0437-D3] of three in a row only the last is left to answer", async () => {
      const f = await fixture({ meansJob: theSameJob });
      await working(f);
      const said = [];
      for (const [name, words] of [
        ["one", "好了没有"],
        ["two", "戳泡泡的那个"],
        ["three", "还要多久"],
      ] as const) {
        said.push(await f.send(name, words));
        await f.deliver();
      }
      expect(f.takenBack.map(({ runId }) => runId)).toEqual(
        said.slice(0, 2).map(({ message }) => message.runId),
      );
      expect(await f.claimable()).toEqual([said[2]?.message.runId]);
    });

    it("[ADR-0437-D2] is taken back at once when the job answered while the sentence was being judged", async () => {
      let answers = async () => undefined as unknown;
      const f = await fixture({
        meansJob: async () => {
          await answers();
          return theSameJob();
        },
      });
      const job = await working(f);
      const urge = await f.send("urge", "好了没有");
      answers = async () => {
        await f.answer(job.runId, "做好了。");
        await finishes(f, job.runId);
      };
      await f.deliver();
      expect(f.takenBack.map(({ runId }) => runId)).toEqual([urge.message.runId]);
      expect(f.rows().at(-1)).toMatchObject({ outcome: "cancelled", runId: job.runId });
    });

    it("[ADR-0437-D1] REVERSE: another matter is never taken back when the job answers", async () => {
      const f = await fixture({ meansJob: () => sure("separate") });
      const job = await working(f);
      await f.send("other", "一打鸡蛋是几个");
      await f.deliver();
      await f.answer(job.runId, "做好了。");
      await finishes(f, job.runId);
      expect(f.takenBack).toEqual([]);
    });

    it("REVERSE: when the judge is not sure, or gives no answer, the old way decides", async () => {
      for (const meansJob of [
        () => ({ choice: "job_1", confidence: 700 }),
        () => ({ choice: "still_job_1", confidence: 700 }),
        () => {
          throw new Error("JUDGE_DOWN");
        },
      ]) {
        const f = await fixture({ meansJob });
        const job = await working(f);
        const later = await f.send("later", "再大一点");
        const delivered = f.deliver();
        await settled();
        expect(f.rows().at(-1)?.status).toBe("running");
        f.clock.advance(3_000);
        await delivered;
        expect(job.notes).toEqual([]);
        expect(f.rows().at(-1)).toMatchObject({ outcome: "answered", runId: later.message.runId });
        expect((await f.receipt(later.message.runId))?.meant).toBe("not_sure");
      }
    });

    it("hears three in a row, two of them at odds, each once, in order, each with its own receipt", async () => {
      const f = await fixture({ meansJob: theJob });
      const job = await working(f);
      const said = [];
      for (const [name, words] of [
        ["one", "泡泡改成蓝色"],
        ["two", "算了，还是粉色"],
        ["three", "戳破要有声音"],
      ] as const)
        said.push(await f.send(name, words));
      await f.deliver();
      expect(
        job.notes.map(({ modelContent }) => /\n(.*)\n<\/owner-message>/u.exec(modelContent)?.[1]),
      ).toEqual(["泡泡改成蓝色", "算了，还是粉色", "戳破要有声音"]);
      await job.hears();
      for (const { message } of said)
        expect(await f.receipt(message.runId)).toMatchObject({
          meant: "this_job",
          heardAt: f.clock.now(),
        });
    });

    it("words that arrive just as the job ends are answered in a new round on what it made", async () => {
      const f = await fixture({ meansJob: theJob });
      const job = await working(f);
      job.turnsAway();
      const later = await f.send("later", "加一个计分");
      const delivered = f.deliver();
      await settled();
      f.exec("UPDATE runs SET status = 'completed' WHERE id = ?", job.runId);
      await delivered;
      const own = later.message.runId as RunId;
      expect(await f.claimable()).toEqual([own]);
      expect(await f.receipt(own)).toMatchObject({ meant: "job_done", jobRunId: job.runId });
      f.steering.heard(own, [], f.clock.now());
      await settled();
      expect((await f.receipt(own))?.heardAt).toBe(f.clock.now());
      expect(f.late).toEqual([]);
    });

    it("goes to a job already set aside even when another round is under way", async () => {
      const f = await fixture({
        meansJob: ({ said, jobs }) =>
          sure(
            said.includes("游戏")
              ? (jobs.find(({ asked }) => asked.includes("游戏"))?.id ?? "")
              : "separate",
          ),
      });
      const job = await working(f);
      await f.threads.setRunAside({
        ownerId,
        agentId,
        runId: job.runId,
        reason: "owner_message",
        now: f.clock.now(),
      });
      const mail = await working(f, "mail", "今早有啥新邮件");
      await f.send("later", "游戏背景改成晚上");
      await f.deliver();
      expect(job.notes).toHaveLength(1);
      expect(mail.notes).toEqual([]);
      expect(f.rows().at(-1)).toMatchObject({ outcome: "steered", runId: job.runId });
    });

    it("a job waiting for the owner's yes is left to the main model, at once", async () => {
      const f = await fixture({ meansJob: theJob });
      const job = await working(f);
      f.exec("UPDATE runs SET status = 'awaiting_approval' WHERE id = ?", job.runId);
      const later = await f.send("later", "改成周六");
      await f.deliver();
      expect(f.rows().at(-1)).toMatchObject({ outcome: "answered", runId: later.message.runId });
      expect((await f.receipt(later.message.runId))?.meant).toBe("not_sure");
    });

    it("notes words heard more than five seconds late; REVERSE: not when a step that cannot stop held them up", async () => {
      const f = await fixture({ meansJob: theJob });
      const job = await working(f);
      await f.send("late", "改成猫");
      await f.deliver();
      f.clock.advance(5_001);
      await job.hears();
      expect(f.late).toEqual([{ waitedMs: 5_001 }]);
      const held = await f.send("held", "改成周六");
      await f.deliver();
      f.steering.held(job.runId, job.notes.at(-1)?.ref ?? "");
      await settled();
      expect((await f.receipt(held.message.runId))?.heldAt).toBe(f.clock.now());
      f.clock.advance(60_000);
      await job.hears();
      expect(f.late).toHaveLength(1);
    });

    const placing = (f: Fixture) => {
      const stopped: string[] = [];
      const placement = new ProductionWordsPlacement({
        ownerId,
        agentId,
        threads: f.threads,
        commands: f.commands,
        steering: f.steering,
        cancelRun: async ({ runId }) => {
          stopped.push(runId);
          f.exec("UPDATE runs SET status = 'cancelled' WHERE id = ?", runId);
        },
        modelSelection: async () => null,
        wakeRuns: () => undefined,
        clock: f.clock,
      });
      const place = (messageId: string, jobRunId: RunId | null) =>
        placement.place({
          threadId: f.threadId,
          messageId: messageId as never,
          jobRunId,
          sessionId: createSessionId("session-placing"),
          resultRef: "result-owner-inbox" as never,
        });
      const again = () =>
        f.query("SELECT run_id FROM run_retries") as unknown as { run_id: RunId }[];
      return { place, stopped, again };
    };

    it("the owner says it was not about the job: the job is told to undo it, and it is answered on its own", async () => {
      const f = await fixture({ meansJob: theJob });
      const job = await working(f);
      const later = await f.send("later", "明天东京几度？");
      await f.deliver();
      await job.hears();
      const { place, again } = placing(f);
      expect(await place(later.message.id, null)).toEqual({ changed: true });
      expect(job.notes.at(-1)).toMatchObject({ cutsIn: true });
      expect(job.notes.at(-1)?.modelContent).toContain("不是冲着你手上这件事说的");
      expect(job.notes.at(-1)?.modelContent).toContain("明天东京几度？");
      expect(
        await f.threads.readFoldedOwnerMessages({ ownerId, agentId, runId: job.runId }),
      ).toEqual([]);
      const [own] = again();
      expect(await f.claimable()).toEqual([own?.run_id]);
      const { text } = await f.inputFor(own?.run_id as RunId);
      expect(text).toContain("明天东京几度？");
      expect(text).toContain(OWNER_WORDS_ON_THEIR_OWN.text);
      expect(await f.receipt(own?.run_id)).toMatchObject({ meant: "something_else" });
      expect(await place(later.message.id, null)).toEqual({ changed: false });
      expect(again()).toHaveLength(1);
      job.stop();
      expect((await f.steering.carriedNotes(job.runId)).map(({ ref }) => ref)).toEqual([
        job.notes.at(-1)?.ref,
      ]);
    });

    it("the owner says it was about the job after all: its own answer stops and the job hears it once", async () => {
      const f = await fixture({ meansJob: () => sure("separate") });
      const job = await working(f);
      const later = await f.send("later", "粉色好看");
      await f.deliver();
      const own = later.message.runId as RunId;
      f.exec("UPDATE runs SET status = 'running' WHERE id = ?", own);
      const { place, stopped, again } = placing(f);
      expect(await place(later.message.id, job.runId)).toEqual({ changed: true });
      expect(stopped).toEqual([own]);
      expect(job.notes).toHaveLength(1);
      expect(job.notes[0]?.modelContent).toContain("粉色好看");
      expect(again()).toEqual([]);
      f.steering.heard(job.runId, [job.notes[0]?.ref ?? ""], f.clock.now());
      await settled();
      expect(await f.receipt(own)).toMatchObject({
        meant: "this_job",
        jobRunId: job.runId,
        heardAt: f.clock.now(),
      });
      expect(await place(later.message.id, job.runId)).toEqual({ changed: false });
    });

    it("moves it from one job to another, and on to one that is already done as a new round on what it made", async () => {
      const f = await fixture({ meansJob: ({ jobs }) => sure(jobs[0]?.id ?? "") });
      const game = await working(f);
      await f.threads.setRunAside({
        ownerId,
        agentId,
        runId: game.runId,
        reason: "owner_message",
        now: f.clock.now(),
      });
      const mail = await working(f, "mail", "给房东写一封信");
      const later = await f.send("later", "语气再客气一点");
      await f.deliver();
      const { place, again } = placing(f);
      await place(later.message.id, mail.runId);
      expect(game.notes.at(-1)?.modelContent).toContain("不是冲着你手上这件事说的");
      expect(mail.notes.at(-1)?.modelContent).toContain("语气再客气一点");
      f.exec("UPDATE runs SET status = 'completed' WHERE id = ?", game.runId);
      await place(later.message.id, game.runId);
      expect(mail.notes.at(-1)?.modelContent).toContain("不是冲着你手上这件事说的");
      const [own] = again();
      const { text } = await f.inputFor(own?.run_id as RunId);
      expect(text).toContain("语气再客气一点");
      expect(text).toContain("做一个戳泡泡的小游戏");
      expect(text).toContain("在它做好的成品上照这句改");
      f.steering.heard(own?.run_id as string, [], f.clock.now());
      await settled();
      expect(await f.receipt(own?.run_id)).toMatchObject({
        meant: "job_done",
        jobRunId: game.runId,
        heardAt: f.clock.now(),
      });
    });

    it("REVERSE: words that were never said near a job, or a job that does not exist, cannot be moved", async () => {
      const f = await fixture({ meansJob: theJob });
      const job = await working(f);
      const { place } = placing(f);
      await expect(place(job.messageId, null)).rejects.toMatchObject({ code: "PORT_NOT_FOUND" });
      await expect(place(job.messageId, "run-nowhere" as RunId)).rejects.toMatchObject({
        code: "PORT_NOT_FOUND",
      });
      await expect(place("message-nowhere", job.runId)).rejects.toMatchObject({
        code: "PORT_NOT_FOUND",
      });
      expect(job.notes).toEqual([]);
    });

    const reallyWorking = async (f: Fixture, runId: RunId, replies: readonly ScriptedReply[]) => {
      const model = await createScriptedModelFixture(replies, 1_000);
      let segments = 0;
      const adapter = new PiAgentRuntimeAdapter({
        timeZone: fixedTimeZone("Asia/Tokyo"),
        egress: testModelEgress(),
        projection: {
          resolveProjection: async () => ({
            systemInstruction: "你是 Himawari。",
            history: [],
            prompt: { id: "prompt", content: "做一个戳泡泡的小游戏", occurredAt: f.clock.now() },
            contextBlocks: [],
          }),
          captureHistory: async ({ runId: captured, messages }) => ({
            runId: captured,
            segmentId: `segment-${++segments}`,
            length: messages.length,
            dataClassification: "private" as const,
          }),
          historyMessageRef: async ({ segmentId }) => `entry:${segmentId}`,
          captureFinalAnswer: async () => "final-answer",
          proposeCompaction: async () => "compaction",
        },
        tools: {
          listAuthorized: async () => [],
          preflight: async () => {
            throw new Error("no tools here");
          },
          execute: async () => {
            throw new Error("no tools here");
          },
          subscribeSteer: (_run, listener) => f.steering.subscribe(runId, listener),
          wordsHeard: (_run, refs, at) => f.steering.heard(runId, refs, at),
        },
        models: model.models,
        cwd: f.stateRoot,
        now: () => f.clock.now(),
        admission: async (asked) => allowAdmission(asked),
        logicalSlot: (_request, ordinal) => `replay:${ordinal}`,
      });
      const run = async () => {
        const events = [];
        for await (const event of adapter.run({
          ownerId,
          agentId,
          executionLease: fixtureExecutionLease(),
          runId,
          sessionId: "session",
          threadId: f.threadId,
          modelRef: model.descriptor.ref,
          systemInstructionRef: "system",
          contextEnvelopeRef: "context",
          workerResultRefs: [],
          budget: { maxTurns: 10 },
          correlationId: "correlation",
          dataClassification: "private",
        } as unknown as RuntimeRequest))
          events.push(event.type);
        return events;
      };
      const requests = () =>
        model.observed.map((request) =>
          JSON.stringify((request as { readonly messages: readonly unknown[] }).messages),
        );
      return { run, requests };
    };

    const THOUGHT = longThought(350);

    const replayOfDecember27 = async (
      options: Parameters<typeof fixture>[0],
      says: (f: Fixture) => Promise<void>,
    ) => {
      const f = await fixture(options);
      const { message } = await f.send("job", "做一个戳泡泡的小游戏，给宝宝玩");
      await f.deliver();
      const runId = message.runId as RunId;
      f.exec("UPDATE runs SET status = 'running' WHERE id = ?", runId);
      f.steering.follow(runId);
      let saying: Promise<void> | undefined;
      const round = await reallyWorking(f, runId, [
        {
          thinking: THOUGHT,
          text: "做好了",
          before: () =>
            void setTimeout(() => {
              saying = says(f);
            }, 300),
        },
        { text: "换成粉色和黄色了" },
      ]);
      const events = await round.run();
      await saying;
      await settled();
      return { f, runId, events, requests: round.requests() };
    };

    it("replays 2026-12-27: a change said in the middle of a long thought is in the very next request, not after the thought", async () => {
      const { f, runId, events, requests } = await replayOfDecember27(
        { meansJob: theJob },
        async (f) => {
          await f.send("pink", "泡泡要粉色和黄色");
          await f.deliver();
        },
      );
      expect(events.at(-1)).toBe("runtime.completed");
      expect(requests).toHaveLength(2);
      expect(requests[1]?.split("泡泡要粉色和黄色")).toHaveLength(2);
      expect(requests[1]).toContain("先想好关卡");
      expect(requests[1]).toContain("写到一半，因为用户又说了话而停下");
      const [pink] = f.query("SELECT job_run_id AS job, meant, heard_at FROM owner_word_receipts");
      expect(pink).toEqual({ job: runId, meant: "this_job", heard_at: f.clock.now() });
      expect(f.late).toEqual([]);
      expect(f.wordFailures).toEqual([]);
    });

    it("sending the same change twice after a lost connection is heard once and keeps one receipt", async () => {
      const { f, requests } = await replayOfDecember27({ meansJob: theJob }, async (f) => {
        const first = await f.send("pink", "泡泡要粉色和黄色");
        const again = await f.send("pink", "泡泡要粉色和黄色");
        expect(again.message.id).toBe(first.message.id);
        await f.deliver();
        expect(await f.deliver()).toBeUndefined();
      });
      expect(requests).toHaveLength(2);
      expect(requests[1]?.split("泡泡要粉色和黄色")).toHaveLength(2);
      expect(f.query("SELECT message_id FROM owner_word_receipts")).toHaveLength(1);
    });

    it("REVERSE: with the switch off the change waits for the whole thought, as it did on 2026-12-27", async () => {
      let thoughtOver = false;
      const { f, requests } = await replayOfDecember27({}, async (f) => {
        await f.send("pink", "泡泡要粉色和黄色");
        const delivered = f.deliver();
        await settled(1_500);
        thoughtOver = f.rows().at(-1)?.status !== "running";
        f.clock.advance(3_000);
        await delivered;
      });
      expect(thoughtOver).toBe(false);
      expect(requests).toHaveLength(1);
      expect(f.query("SELECT message_id FROM owner_word_receipts")).toEqual([]);
    });

    it("words already in the job's prompt after a restart count as heard with its first request", async () => {
      const f = await fixture({ meansJob: theJob });
      const job = await working(f);
      const later = await f.send("later", "改成猫");
      await f.deliver();
      job.stop();
      f.steering.subscribe(job.runId, () => true);
      f.steering.heard(job.runId, [], f.clock.now());
      await settled();
      expect((await f.receipt(later.message.runId))?.heardAt).toBe(f.clock.now());
    });
  });

  it("[ADR-0395] a round tried again hears everything the failed one was told, and that it is a second try; REVERSE: an ordinary round is not told so", async () => {
    const f = await fixture();
    const first = await f.send("a", "帮我找一家牙科诊所");
    const added = await f.send("b", "只要周六开门的");
    await f.deliver();
    const failed = first.message.runId as RunId;
    const words = `<owner-message id="${first.message.id}">\n帮我找一家牙科诊所\n</owner-message>\n\n<owner-message id="${added.message.id}">\n只要周六开门的\n</owner-message>`;
    expect((await f.inputFor(failed)).text).toBe(words);
    const other = await f.send("c", "查东京天气");
    const passed = await f.send("d", "离公司近一点");
    f.exec(
      `INSERT INTO run_carried_words (run_id, message_id, owner_id, agent_id, from_run_id, position, carried_at)
        VALUES (?, ?, ?, ?, ?, 1, ?)`,
      failed,
      passed.message.id,
      ownerId,
      agentId,
      other.message.runId,
      f.clock.now(),
    );
    const retry = new ProductionRoundRetry({
      ownerId,
      agentId,
      threads: f.threads,
      commands: f.commands,
      modelSelection: async () => null,
      wakeRuns: () => undefined,
      clock: f.clock,
    });
    const tryAgain = async (runId: RunId) => {
      f.exec("UPDATE runs SET status = 'failed' WHERE id = ?", runId);
      const { message } = await retry.retry({
        threadId: f.threadId,
        runId,
        sessionId: createSessionId("session-retry"),
        resultRef: "result-owner-inbox" as never,
      });
      return message.runId as RunId;
    };
    for (const { message } of [other, passed])
      f.exec("UPDATE runs SET status = 'completed' WHERE id = ?", message.runId);
    const again = `${words}\n\n${CHAT_ROUND_TRIED_AGAIN.text}`;
    const second = await tryAgain(failed);
    expect((await f.inputFor(second)).text).toBe(again);
    const third = await tryAgain(second);
    expect((await f.inputFor(third)).text).toBe(again);
    expect(
      (await f.threads.readCarriedOwnerWords({ ownerId, agentId, runId: third })).map(
        ({ messageId }) => messageId,
      ),
    ).toEqual([passed.message.id]);
    expect(
      (await f.threads.readRunOwnerMessages({ ownerId, agentId, runId: third })).map(
        ({ messageId }) => messageId,
      ),
    ).toEqual([first.message.id, added.message.id, passed.message.id]);
    await expect(tryAgain(failed)).rejects.toMatchObject({ code: "PORT_CONFLICT" });
  });

  it("REVERSE: a message alone is not folded and keeps its own words", async () => {
    const f = await fixture();
    const only = await f.send("solo", "你好");
    await f.deliver();
    const run = await f.inputFor(only.message.runId as RunId);
    expect(run.input.context.trigger.payloadRef).toBe(run.source.payloadRef);
  });

  it("[ADR-0389] looks things up with what came in, while the message she reads stays the same", async () => {
    const f = await fixture();
    const only = await f.send("solo", "给模型看的整条消息");
    await f.deliver();
    f.searchTexts.set(only.message.runId as string, "周四家长会改到三点");
    const run = await f.inputFor(only.message.runId as RunId);
    expect(run.input.context.memoryQueryText).toBe("周四家长会改到三点");
    expect(run.input.context.memoryQueryRef).toBe(run.source.payloadRef);
    expect(run.text).toBe("给模型看的整条消息");
  });

  it("REVERSE: a message alone is looked up with its own words, straight from the message", async () => {
    const f = await fixture();
    const only = await f.send("solo", "你好");
    await f.deliver();
    const run = await f.inputFor(only.message.runId as RunId);
    expect(run.input.context.memoryQueryRef).toBe(run.source.payloadRef);
    expect(run.input.context.memoryQueryText).toBeUndefined();
  });

  it("REVERSE: stops at the per-run limit and starts a new run for the rest", async () => {
    const f = await fixture({ eventsPerRun: 2 });
    const first = await f.send("a", "一");
    await f.send("b", "二");
    const third = await f.send("c", "三");
    await f.deliver();
    await f.deliver();
    expect(f.rows().map(({ outcome, runId }) => [outcome, runId])).toEqual([
      ["answered", first.message.runId],
      ["folded", first.message.runId],
      ["answered", third.message.runId],
    ]);
    const run = await f.inputFor(first.message.runId as RunId);
    expect(run.text).toContain("二");
    expect(run.text).not.toContain("三");
  });

  it("REVERSE: never folds a message that chose a different model", async () => {
    const f = await fixture();
    const first = await f.send("a", "一");
    const other = await f.send("b", "二", {
      modelSelection: { modelRef: "other-model", thinkingLevel: "low" },
    });
    await f.deliver();
    expect(f.rows().map(({ outcome, runId }) => [outcome, runId])).toEqual([
      ["answered", first.message.runId],
      ["answered", other.message.runId],
    ]);
    expect(await f.status(other.message.runId)).toBe("accepted");
  });

  it("folds a message that named no model into the one before it, since it keeps that model", async () => {
    const f = await fixture();
    const chosen = { modelRef: "other-model", thinkingLevel: "low" } as const;
    const first = await f.send("a", "一", { modelSelection: chosen });
    const plain = await f.send("b", "二");
    await f.deliver();
    expect(await f.status(plain.message.runId)).toBe("completed");
    const run = await f.inputFor(first.message.runId as RunId);
    expect(run.source.modelSelection).toEqual(chosen);
    expect(run.text).toContain("二");
  });

  it("REVERSE: never folds past an outside event queued between two owner messages", async () => {
    const f = await fixture();
    const first = await f.send("a", "一");
    await f.deliver();
    const event = await f.send("event", "新邮件", {
      triggerSource: "external_event",
      internal: true,
    });
    const later = await f.send("c", "三");
    await f.deliver();
    expect(await f.status(event.message.runId)).toBe("accepted");
    expect(await f.status(later.message.runId)).toBe("accepted");
    expect(f.rows().map(({ sourceRef }) => sourceRef)).toEqual([
      first.message.id,
      later.message.id,
    ]);
    const run = await f.inputFor(first.message.runId as RunId);
    expect(run.input.context.trigger.payloadRef).toBe(run.source.payloadRef);
  });

  it("REVERSE: a message stopped before the inbox reached it is recorded as cancelled and starts nothing", async () => {
    const f = await fixture();
    const only = await f.send("a", "算了");
    f.exec("UPDATE runs SET status = 'cancelled' WHERE id = ?", only.message.runId);
    await f.deliver();
    expect(f.rows()).toEqual([
      {
        sourceRef: only.message.id,
        status: "done",
        outcome: "cancelled",
        runId: only.message.runId,
      },
    ]);
    expect(await f.claimable()).toEqual([]);
  });

  it("REVERSE: after a restart a message the old process had taken is delivered at once", async () => {
    const f = await fixture();
    const only = await f.send("a", "你好");
    await f.store.claimBatch({ ...scope, now: f.clock.now(), limit: 10 });
    expect(f.rows()[0]?.status).toBe("running");
    expect(await f.claimable()).toEqual([]);
    await f.deliver();
    expect(f.rows()[0]).toMatchObject({ status: "done", runId: only.message.runId });
    expect(await f.claimable()).toEqual([only.message.runId]);
  });

  it("[I-261212-hijf] still hands her the owner's message while the model is down", async () => {
    const f = await fixture();
    f.breaker.observe({
      since: f.clock.now(),
      lastAt: f.clock.now(),
      httpStatus: 503,
      quotaExceeded: false,
    });
    expect(f.breaker.allows(f.clock.now())).toBe(false);
    const only = await f.send("a", "你还在吗");
    await f.deliver();
    expect(f.rows()[0]).toMatchObject({ status: "done", runId: only.message.runId });
  });
});
