import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fixedTimeZone, ThreadCommandService } from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createOwnerId,
  createRunId,
  type ProductAuthorityFence,
} from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.ts";
import type { ProductionTrialFiles } from "../../apps/agent-service/src/production-computer-tools.ts";
import { ProductionInbox } from "../../apps/agent-service/src/production-inbox.ts";
import {
  InboxRunRegistry,
  ProductionInboxDelivery,
} from "../../apps/agent-service/src/production-inbox-delivery.ts";
import { ProductionInboxWorker } from "../../apps/agent-service/src/production-inbox-worker.ts";
import { ProductionMainThread } from "../../apps/agent-service/src/production-main-thread.ts";
import { ProductionSkillBook } from "../../apps/agent-service/src/production-skill-book.ts";
import { ProductionSkillTools } from "../../apps/agent-service/src/production-skills.ts";
import { ProductionSubthreads } from "../../apps/agent-service/src/production-subthreads.ts";
import { ProductionThreadTasks } from "../../apps/agent-service/src/production-thread-tasks.ts";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.ts";
import {
  ProductionTrials,
  type StartTrialInput,
} from "../../apps/agent-service/src/production-trials.ts";
import { loadSkillCatalog } from "../../apps/agent-service/src/skill-catalog.ts";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-trials");
const AGENT_ID = createAgentId("agent-trials");
const DEPLOYMENT_ID = createDeploymentId("deployment-trials");
const LEASE_ID = createAuthorityLeaseId("lease-trials");
const START = "2026-12-22T00:00:00.000Z";
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const authority: ProductAuthorityFence = {
  deploymentId: DEPLOYMENT_ID,
  authorityEpoch: 1,
  fencingToken: 1,
};
const bytes = (value: string) => new TextEncoder().encode(value);
const SKILL_TEXT = `---
name: expense-report
description: 整理报销单时使用
---

# 整理报销单

先看发票，再填表。
`;
const sha256 = (content: Uint8Array) => createHash("sha256").update(content).digest("hex");
const TRIAL: StartTrialInput = {
  key: "v2-1",
  kind: "skill",
  subject: { ref: "skill:expense-report", version: "2" },
  title: "整理十二月的报销单",
  brief: {
    objective: "把三张发票整理成一张报销表",
    background: "发票在工作区 receipts 目录",
    doneWhen: "表里三行，金额合计对得上",
    avoid: "不替主人提交报销",
    deliver: "一张 expenses.csv",
    ownerWords: "- 帮我整理报销",
  },
  budgetMicros: 200_000,
};

describe("[ADR-0369] 试跑", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close();
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function fixture() {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-trials-"));
    directories.push(stateRoot);
    await mkdir(path.join(stateRoot, "data"));
    const file = path.join(stateRoot, "data", "product.sqlite");
    await copyMigratedDatabase(file);
    const database = openQualifiedDatabase(file);
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database
      .prepare(
        `INSERT INTO deployments
        (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token)
        VALUES (?, ?, ?, 0, 'active', 1, 1)`,
      )
      .run(DEPLOYMENT_ID, OWNER_ID, AGENT_ID);
    database
      .prepare(
        `INSERT INTO authority_leases
        (id, owner_id, agent_id, deployment_id, holder_id, authority_epoch, fencing_token,
          acquired_at, expires_at)
        VALUES (?, ?, ?, ?, 'holder-trials', 1, 1, ?, '2027-12-22T00:00:00.000Z')`,
      )
      .run(LEASE_ID, OWNER_ID, AGENT_ID, DEPLOYMENT_ID, START);
    database.close();
    let current = START;
    const now = () => current;
    const clock = { now };
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath: file,
      minimumFreeBytes: 0,
      now,
    });
    closers.push(() => repository.close());
    const query = <T>(sql: string, ...parameters: unknown[]) => {
      const handle = openQualifiedDatabase(file);
      try {
        return handle.prepare(sql).all(...parameters) as T[];
      } finally {
        handle.close();
      }
    };
    const change = (sql: string, ...parameters: unknown[]) => {
      const handle = openQualifiedDatabase(file);
      try {
        handle.prepare(sql).run(...parameters);
      } finally {
        handle.close();
      }
    };
    const protector = createReferenceAdapterSet().payloadProtector;
    const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
    const threads = repository.threadRepository();
    const commands = new ThreadCommandService({
      repository: threads,
      clock,
      authority: () => authority,
    });
    const mainThread = new ProductionMainThread({
      ...scope,
      threads,
      commands,
      payloads,
      protector,
      clock,
    });
    const runSources = repository.runExecutionSource(OWNER_ID, AGENT_ID);
    const externalContent = new ContextExternalContent({
      configuration: scope,
      state: repository,
      source: runSources,
      authority: () => ({ leaseId: LEASE_ID, fencingToken: 1 }),
      clock,
    });
    const store = repository.subthreads();
    const threadOf = async (runId: string) => (await runSources.read(createRunId(runId)))?.threadId;
    const tasks: ProductionThreadTasks = new ProductionThreadTasks({
      ...scope,
      store,
      payloads,
      protector,
      clock,
      conversation: (runId) => subthreads.conversation(runId),
    });
    const subthreads: ProductionSubthreads = new ProductionSubthreads({
      ...scope,
      timeZone: fixedTimeZone("Asia/Tokyo"),
      mainThread,
      threads,
      commands,
      store,
      tasks,
      externalContent,
      threadOf,
      payloads,
      protector,
      clock,
      approvals: repository.authorizationStore(),
      traces: repository.traceStore(),
      ledger: repository.actionLedger(),
      toolActions: productionToolActionRegistry(),
    });
    const inboxStore = repository.inbox();
    const inbox = new ProductionInbox({ scope, store: inboxStore, payloads, protector, clock });
    subthreads.registerSources(inbox.sources);
    const cancelled: string[] = [];
    subthreads.attach({
      inbox,
      cancelThreadRuns: async (threadId) => {
        cancelled.push(threadId);
      },
    });
    const worker = new ProductionInboxWorker({
      scope,
      inbox,
      store: inboxStore,
      payloads,
      protector,
      clock,
      delivery: new ProductionInboxDelivery({
        changes: repository.storedChanges(),
        ...scope,
        mainThread,
        threads,
        commands,
        runs: repository.runLifecycle(OWNER_ID, AGENT_ID, authority),
        ledger: repository.decisionLedger(),
        externalContent,
        registry: new InboxRunRegistry(),
        payloads,
        protector,
        clock,
        lookAnywayMs: 5,
        subthreads,
        searchTexts: new Map(),
        wakeRuns: () => undefined,
        checkpoints: repository.runCheckpointStore(OWNER_ID, AGENT_ID, authority),
      }),
    });
    const draftFiles = new Map<string, Uint8Array | null>();
    const put = vi.fn<ProductionTrialFiles["put"]>(async ({ path: name, bytes: content }) => {
      draftFiles.set(name, content);
    });
    const dropped: string[] = [];
    const files: ProductionTrialFiles = {
      inspect: async () => ({
        changes: [...draftFiles].map(([name, content]) => ({
          path: name,
          kind: content === null ? "deleted" : "created",
          sha256: content instanceof Uint8Array ? sha256(content) : null,
          sizeBytes: content?.byteLength ?? 0,
        })),
        truncated: false,
      }),
      read: async ({ path: name, maxBytes }) => {
        const content = draftFiles.get(name);
        return content && content.byteLength <= maxBytes ? content : null;
      },
      put,
      drop: vi.fn(async ({ draft }) => {
        dropped.push(draft);
      }),
    };
    const failures: string[] = [];
    let registered = false;
    const service = (options: { readonly files?: ProductionTrialFiles } = {}) => {
      const trials = new ProductionTrials({
        ...scope,
        store: repository.trials(),
        subthreads,
        subthreadStore: store,
        commands,
        threadOf,
        externalOrigins: async (threadId) =>
          (await externalContent.readThread(threadId)).map(({ origin }) => origin),
        payloads,
        protector,
        clock,
        files: options.files ?? files,
        sweepMs: 5,
        onFailure: (step, error) =>
          failures.push(`${step}:${error instanceof Error ? error.message : "unknown"}`),
      });
      if (!registered) trials.registerSource(inbox.sources);
      registered = true;
      trials.attach(inbox);
      closers.push(() => trials.close());
      return trials;
    };
    const write = async (ref: string, content: string) => {
      await payloads.put(
        await protector.protect({
          ...scope,
          ref,
          contentType: "text/plain",
          dataClassification: "private",
          plaintext: bytes(content),
          createdAt: now(),
        }),
      );
    };
    const text = async (ref: string) => {
      const payload = await payloads.get(ref as never);
      return payload
        ? new TextDecoder().decode(await protector.unprotect({ ...scope, payload }))
        : undefined;
    };
    const queued = () =>
      query<{ source_kind: string; thread_id: string | null }>(
        "SELECT source_kind, thread_id FROM inbox_events WHERE status = 'queued' ORDER BY created_at, id",
      );
    const deliver = async (threadId: string) => {
      await vi.waitFor(() => expect(queued().map((event) => event.thread_id)).toContain(threadId));
      const claim = await worker.claim();
      if (!claim) throw new Error("nothing queued");
      const handled = worker.handle(claim);
      const run = await vi.waitFor(() => {
        const found = query<{ id: string }>(
          "SELECT id FROM runs WHERE thread_id = ? AND status = 'accepted'",
          threadId,
        )[0];
        if (!found) throw new Error("no run");
        return found.id;
      });
      return { runId: createRunId(run), handled };
    };
    const finish = async (threadId: string, runId: string) => {
      const thread = await threads.read(OWNER_ID, AGENT_ID, threadId as never);
      const turn = query<{ id: string }>("SELECT id FROM turns WHERE run_id = ?", runId)[0];
      await write(`answer:${runId}`, "好");
      await commands.commitAssistantMessage({
        ...scope,
        threadId: threadId as never,
        expectedThreadRevision: thread?.revision ?? 0,
        turnId: turn?.id as never,
        runId: createRunId(runId),
        idempotencyKey: `final:${runId}`,
        contentRef: `answer:${runId}` as never,
        dataClassification: "private",
        resultRef: `answer:${runId}` as never,
      });
    };
    const call = (runId: string, capabilityRef: string, args: Record<string, unknown>) =>
      ({
        runId: createRunId(runId),
        toolCallId: `call:${capabilityRef}`,
        capabilityRef,
        arguments: args,
        dataClassification: "private",
      }) as never;
    const handBack = (runId: string, conclusion: string) =>
      subthreads.run(
        call(runId, "owner.subthread.subthread_return", {
          conclusion,
          criteria: ["金额合计对得上"],
        }),
      );
    return {
      handBack,
      repository,
      subthreads,
      store,
      externalContent,
      mainThread,
      threads,
      payloads,
      protector,
      query,
      change,
      text,
      queued,
      deliver,
      finish,
      call,
      service,
      draftFiles,
      put,
      dropped,
      failures,
      cancelled,
      worker,
      setNow: (value: string) => {
        current = value;
      },
    };
  }

  const settled = async (trials: ProductionTrials, trial: string) =>
    vi.waitFor(async () => {
      const report = await trials.read(trial);
      if (!report?.settledAt) throw new Error("not settled");
      return report;
    });

  it("做完一遍：任务说明带“这是一次试跑”，交回结论、产出文件、打算做没真做的动作、花费和有没有读技能", async () => {
    const f = await fixture();
    const trials = f.service();
    const heard: string[] = [];
    trials.onSettled("skill", (trial) => heard.push(trial));
    const trial = await trials.start({
      ...TRIAL,
      skill: { name: "expense-report", files: [{ path: "SKILL.md", bytes: bytes(SKILL_TEXT) }] },
    });
    expect(await trials.start(TRIAL)).toBe(trial);
    const { runId, handled } = await f.deliver(trial);
    const said = f.query<{ role: string; content_ref: string }>(
      "SELECT role, content_ref FROM thread_messages WHERE run_id = ?",
      runId,
    )[0];
    const brief = (await f.text(said?.content_ref ?? "")) ?? "";
    expect(brief.startsWith("【任务说明】")).toBe(true);
    expect(brief).toContain("把三张发票整理成一张报销表");
    expect(brief).toContain("【这是一次试跑】");
    expect(await trials.of(runId)).toEqual({ threadId: trial, draft: `trial:${trial}` });
    expect(await f.subthreads.canOpenSubthreads(runId)).toBe(false);

    const registry = productionToolActionRegistry();
    const mail = registry.forTool("mail_send");
    const recorded = await trials.recordAction(
      { threadId: trial, draft: `trial:${trial}` },
      f.call(runId, "owner.mail.send", { to: ["finance@example.com"], subject: "报销" }),
      mail,
      {
        display: async () => ({
          displayTitle: "发邮件给 finance@example.com",
          bodyPreview: "见附件",
          origin: null,
        }),
      },
    );
    expect(recorded).toMatchObject({ outcome: "succeeded", errorCode: null });
    expect(JSON.parse(recorded.modelContent)).toMatchObject({ done: false, recorded: true });
    expect(recorded.modelContent).toContain("发邮件给 finance@example.com");
    await trials.noteSkillRead(runId);
    await f.externalContent.mark(runId, "web_fetch");
    f.draftFiles.set("expenses.csv", bytes("a,1\nb,2\nc,3\n"));
    f.change(
      `INSERT INTO model_budget_accounts (owner_id, agent_id, account_id, parent_kind, run_id,
        data_classification, reserved_cost_micros, spent_cost_micros, status, revision)
       VALUES (?, ?, ?, 'run', ?, 'private', 0, 1234, 'active', 0)`,
      OWNER_ID,
      AGENT_ID,
      `run:${runId}`,
      runId,
    );
    await f.handBack(runId, "三张发票合计 6 元，表在 expenses.csv");
    expect((await trials.read(trial))?.settledAt).toBeNull();
    await f.finish(trial, runId);
    await handled;
    const report = await settled(trials, trial);
    expect(report).toMatchObject({
      trial,
      runIds: [runId],
      kind: "skill",
      subject: { ref: "skill:expense-report", version: "2" },
      skill: { name: "expense-report", given: true, read: true },
      ending: "returned",
      spentMicros: 1234,
      externalOrigins: ["web_fetch"],
      filesTruncated: false,
      files: [{ path: "expenses.csv", kind: "created", sizeBytes: 12, saved: true }],
      actions: [
        {
          runId,
          tool: "mail_send",
          title: "发邮件给 finance@example.com",
          preview: "见附件",
          arguments: { to: ["finance@example.com"], subject: "报销" },
        },
      ],
    });
    expect(JSON.stringify(report.returned)).toContain("三张发票合计 6 元");
    expect(new TextDecoder().decode(await trials.fileContent(trial, "expenses.csv"))).toBe(
      "a,1\nb,2\nc,3\n",
    );
    expect(await trials.fileContent(trial, "none.csv")).toBeUndefined();
    await vi.waitFor(() => expect(f.dropped).toEqual([`trial:${trial}`]));
    expect(heard).toEqual([trial]);
    expect(f.failures).toEqual([]);
    expect(
      (await trials.listBySubject("skill", "skill:expense-report")).map((one) => one.trial),
    ).toEqual([trial]);
  });

  it("主对话看不到试跑：线程不进列表，交回和花费不惊动主对话", async () => {
    const f = await fixture();
    const main = await f.mainThread.ensure();
    const trials = f.service();
    const trial = await trials.start(TRIAL);
    const { runId, handled } = await f.deliver(trial);
    await f.handBack(runId, "做完了");
    await f.finish(trial, runId);
    await handled;
    await settled(trials, trial);
    for (;;) {
      const claim = await f.worker.claim();
      if (!claim) break;
      await f.worker.handle(claim);
    }
    expect(f.query("SELECT id FROM runs WHERE thread_id = ?", main)).toEqual([]);
    expect(f.query("SELECT id FROM runs WHERE thread_id <> ?", trial)).toEqual([]);
    const visible = await f.threads.list({
      ...scope,
      statuses: ["active"],
      pinnedOnly: false,
      afterThreadId: null,
      limit: 20,
    });
    expect(visible.map((thread) => thread.id)).toEqual([main]);
    expect(await f.subthreads.statusBoard(main, "private")).toBeUndefined();
    expect(await f.store.listOrphans(scope)).toEqual([]);
  });

  it("同时只跑一遍：第二遍等第一遍结束才排进去", async () => {
    const f = await fixture();
    const trials = f.service();
    const first = await trials.start(TRIAL);
    f.setNow("2026-12-22T00:00:01.000Z");
    const second = await trials.start({ ...TRIAL, key: "v2-2" });
    const { runId, handled } = await f.deliver(first);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(f.queued()).toEqual([]);
    await f.handBack(runId, "做完了");
    await f.finish(first, runId);
    await handled;
    await settled(trials, first);
    await vi.waitFor(() => expect(f.queued().map((event) => event.thread_id)).toContain(second));
  });

  it("叫停：没真跑起来的也结算成停下，草稿一样丢掉；编号不存在就报错", async () => {
    const f = await fixture();
    const trials = f.service();
    const trial = await trials.start(TRIAL);
    await vi.waitFor(() => expect(f.queued()).toHaveLength(1));
    await trials.stop(trial);
    expect(f.cancelled).toEqual([trial]);
    for (;;) {
      const claim = await f.worker.claim();
      if (!claim) break;
      await f.worker.handle(claim);
    }
    expect(await settled(trials, trial)).toMatchObject({ ending: "stopped", runIds: [] });
    await vi.waitFor(() => expect(f.dropped).toEqual([`trial:${trial}`]));
    expect(f.query("SELECT id FROM runs")).toEqual([]);
    await expect(trials.stop("thread:trial:none")).rejects.toMatchObject({
      code: "TRIAL_NOT_FOUND",
    });
  });

  it("没交回就停下的，结算成“没交回”，线程一起关掉；花到上限的写明是花到上限", async () => {
    const f = await fixture();
    const trials = f.service();
    const silent = await trials.start(TRIAL);
    const first = await f.deliver(silent);
    await f.finish(silent, first.runId);
    await first.handled;
    const report = await settled(trials, silent);
    expect(report).toMatchObject({ ending: "unreturned", returned: null, skill: null });
    await vi.waitFor(async () =>
      expect((await f.store.read({ ...scope, threadId: silent }))?.status).toBe("stopped"),
    );
    const dear = await trials.start({ ...TRIAL, key: "v2-dear", budgetMicros: 1_000 });
    const second = await f.deliver(dear);
    f.change(
      `INSERT INTO model_budget_accounts (owner_id, agent_id, account_id, parent_kind, run_id,
        data_classification, reserved_cost_micros, spent_cost_micros, status, revision)
       VALUES (?, ?, ?, 'run', ?, 'private', 0, 5000, 'active', 0)`,
      OWNER_ID,
      AGENT_ID,
      `run:${second.runId}`,
      second.runId,
    );
    await f.finish(dear, second.runId);
    await second.handled;
    expect(await settled(trials, dear)).toMatchObject({
      ending: "over_budget",
      spentMicros: 5_000,
    });
    expect(f.failures).toEqual([]);
  });

  it("服务重启后新的一份接着管：排队的照样跑完；丢草稿失败下次再丢", async () => {
    const f = await fixture();
    const broken = f.service();
    const trial = await broken.start(TRIAL);
    const { runId, handled } = await f.deliver(trial);
    await broken.close();
    await f.handBack(runId, "做完了");
    await f.finish(trial, runId);
    await handled;
    const failing = f.service({
      files: {
        inspect: async () => ({ changes: [], truncated: false }),
        read: async () => null,
        put: async () => undefined,
        drop: async () => {
          throw new Error("COMPUTER_UNAVAILABLE");
        },
      },
    });
    failing.wake();
    expect((await settled(failing, trial)).ending).toBe("returned");
    await vi.waitFor(() => expect(f.failures).toEqual(["settle:COMPUTER_UNAVAILABLE"]));
    await failing.close();
    f.service().wake();
    await vi.waitFor(() => expect(f.dropped).toEqual([`trial:${trial}`]));
  });

  it("产出太大只记大小不存内容；过了保存期整份清掉", async () => {
    const f = await fixture();
    const trials = f.service();
    const trial = await trials.start(TRIAL);
    const { runId, handled } = await f.deliver(trial);
    f.draftFiles.set("video.bin", { byteLength: 33 * 1024 * 1024 } as Uint8Array);
    f.draftFiles.set("note.txt", bytes("ok"));
    await f.handBack(runId, "做完了");
    await f.finish(trial, runId);
    await handled;
    const report = await settled(trials, trial);
    expect(report.files.map(({ path: name, saved }) => [name, saved])).toEqual(
      expect.arrayContaining([
        ["note.txt", true],
        ["video.bin", false],
      ]),
    );
    expect(await trials.fileContent(trial, "video.bin")).toBeUndefined();
    await vi.waitFor(() => expect(f.dropped).toHaveLength(1));
    expect(await trials.expire(START)).toBe(0);
    expect(await trials.expire("2026-12-23T00:00:00.000Z")).toBe(1);
    expect(await trials.read(trial)).toBeUndefined();
  });

  it("试跑里读得到还没启用的技能，同名的旧版被它替换；反向：普通运行读不到，也不记成读过", async () => {
    const f = await fixture();
    const trials = f.service();
    const recordRead = vi.fn(async () => undefined);
    const book = new ProductionSkillBook({
      scope,
      store: { ...f.repository.ownerSkills(), list: async () => [], recordRead } as never,
      payloads: f.payloads,
      protector: f.protector,
      bundled: loadSkillCatalog(),
      indexWindowShare: 0.02,
    });
    const placed = vi.fn(async () => "/workspace/.skills/expense-report");
    const skills = new ProductionSkillTools({
      book,
      commandPath: async (directory) => directory,
      place: placed,
      now: () => START,
      trials,
    });
    const trial = await trials.start({
      ...TRIAL,
      skill: {
        name: "expense-report",
        files: [
          { path: "SKILL.md", bytes: bytes(SKILL_TEXT) },
          { path: "fill.py", bytes: bytes("print(1)\n") },
        ],
      },
    });
    const { runId } = await f.deliver(trial);
    expect(await book.indexText(undefined, await trials.skillIn(runId))).toContain(
      "expense-report：整理报销单时使用",
    );
    expect(await book.indexText(undefined)).not.toContain("expense-report");
    const described = (await skills.run(f.call(runId, "skill.read", { action: "describe" }))) as {
      skills: { name: string }[];
    };
    expect(described.skills.map(({ name }) => name)).toContain("expense-report");
    const read = await skills.run(
      f.call(runId, "skill.read", { action: "read", name: "expense-report" }),
    );
    expect(read).toMatchObject({
      name: "expense-report",
      directory: "/workspace/.skills/expense-report",
      files: ["fill.py"],
    });
    expect((read as { content: string }).content).toContain("先看发票，再填表");
    expect((await trials.read(trial))?.skill).toEqual({
      name: "expense-report",
      given: true,
      read: true,
    });
    await skills.run(f.call(runId, "skill.read", { action: "read", name: "documents" }));
    expect(recordRead).not.toHaveBeenCalled();
    const ordinary = f.call("run:ordinary", "skill.read", {
      action: "read",
      name: "expense-report",
    });
    await expect(skills.run(ordinary)).rejects.toMatchObject({ code: "SKILL_UNKNOWN" });
    await skills.run(f.call("run:ordinary", "skill.read", { action: "read", name: "documents" }));
    expect(recordRead).toHaveBeenCalledTimes(1);
  });

  it("对照那一遍看不到指明的技能，哪怕它已经启用；反向：别的技能照样能读，普通运行照样看得到它", async () => {
    const f = await fixture();
    const trials = f.service();
    const book = new ProductionSkillBook({
      scope,
      store: { list: async () => [], recordRead: async () => undefined } as never,
      payloads: f.payloads,
      protector: f.protector,
      bundled: loadSkillCatalog(),
      indexWindowShare: 0.02,
    });
    const skills = new ProductionSkillTools({
      book,
      commandPath: async (directory) => directory,
      place: async () => null,
      now: () => START,
      trials,
    });
    const [hidden, ...others] = loadSkillCatalog().map(({ name }) => name);
    if (!hidden) throw new Error("no bundled skill");
    const trial = await trials.start({ ...TRIAL, skill: { name: hidden, files: null } });
    const { runId } = await f.deliver(trial);
    expect((await book.indexText(undefined, await trials.skillIn(runId))) ?? "").not.toContain(
      `- ${hidden}：`,
    );
    expect(await book.indexText(undefined)).toContain(`- ${hidden}：`);
    const listed = async (run: string) =>
      (
        (await skills.run(f.call(run, "skill.read", { action: "describe" }))) as {
          skills: { name: string }[];
        }
      ).skills.map(({ name }) => name);
    expect(await listed(runId)).toEqual(others);
    expect(await listed("run:ordinary")).toEqual([hidden, ...others]);
    const read = (run: string) =>
      skills.run(f.call(run, "skill.read", { action: "read", name: hidden }));
    await expect(read(runId)).rejects.toMatchObject({ code: "SKILL_UNKNOWN" });
    expect(await read("run:ordinary")).toMatchObject({ name: hidden });
    expect((await trials.read(trial))?.skill).toEqual({ name: hidden, given: false, read: false });
  });

  it("开跑前先放进给定的文件、删掉指明的文件，这些不算这一遍自己的改动；它再改过的才算", async () => {
    const f = await fixture();
    const trials = f.service();
    const trial = await trials.start({
      ...TRIAL,
      files: [
        { path: "expenses.csv", bytes: bytes("a,1\n") },
        { path: "out/note.md", bytes: bytes("草稿") },
        { path: "receipts/old.txt", bytes: null },
      ],
    });
    const { runId, handled } = await f.deliver(trial);
    const draft = { ownerId: OWNER_ID, draft: `trial:${trial}` };
    expect(
      f.put.mock.calls.map(([{ bytes: content, ...where }]) => [
        where,
        content && new TextDecoder().decode(content),
      ]),
    ).toEqual([
      [{ ...draft, path: "expenses.csv" }, "a,1\n"],
      [{ ...draft, path: "out/note.md" }, "草稿"],
      [{ ...draft, path: "receipts/old.txt" }, null],
    ]);
    f.draftFiles.set("out/note.md", bytes("改过"));
    f.draftFiles.set("check.txt", bytes("对"));
    await f.handBack(runId, "核对完了");
    await f.finish(trial, runId);
    await handled;
    const report = await settled(trials, trial);
    expect(report.files.map(({ path: name }) => name).sort()).toEqual(["check.txt", "out/note.md"]);
    await vi.waitFor(() => expect(f.dropped).toHaveLength(1));
    const kept = () => f.query("SELECT ref FROM payloads WHERE ref LIKE 'trial-given:%'").length;
    expect(kept()).toBe(2);
    expect(await trials.expire("2026-12-23T00:00:00.000Z")).toBe(1);
    expect(kept()).toBe(0);
  });

  it("给定的文件放不进去：再试两次，还不行就结算成“没准备好”，不少几个文件照跑；路径跑出工作区、重复、太大的不收", async () => {
    const f = await fixture();
    const trials = f.service();
    for (const files of [
      [{ path: "../out.txt", bytes: bytes("x") }],
      [{ path: "/etc/passwd", bytes: bytes("x") }],
      [
        { path: "a.txt", bytes: bytes("x") },
        { path: "a.txt", bytes: null },
      ],
      [{ path: "big.bin", bytes: new Uint8Array(33 * 1024 * 1024) }],
    ])
      await expect(trials.start({ ...TRIAL, files })).rejects.toMatchObject({
        code: "TRIAL_INPUT_INVALID",
      });
    f.put.mockRejectedValue(new Error("COMPUTER_UNAVAILABLE"));
    const trial = await trials.start({
      ...TRIAL,
      files: [{ path: "expenses.csv", bytes: bytes("a,1\n") }],
    });
    for (const tries of [1, 2, 3]) {
      await vi.waitFor(() => expect(f.put).toHaveBeenCalledTimes(tries));
      trials.wake();
    }
    expect(await settled(trials, trial)).toMatchObject({
      ending: "unprepared",
      runIds: [],
      files: [],
    });
    await vi.waitFor(() => expect(f.dropped).toEqual([`trial:${trial}`]));
    expect(f.queued()).toEqual([]);
    expect(f.failures).toContain("prepare:COMPUTER_UNAVAILABLE");
  });

  it("任务说明可以给写好的整段文字，后面照样带“这是一次试跑”；空的、太长的不收", async () => {
    const f = await fixture();
    const trials = f.service();
    await expect(trials.start({ ...TRIAL, brief: { text: " \n" } })).rejects.toMatchObject({
      code: "TRIAL_INPUT_INVALID",
    });
    await expect(
      trials.start({ ...TRIAL, brief: { text: "长".repeat(100_000) } }),
    ).rejects.toMatchObject({ code: "TRIAL_INPUT_INVALID" });
    const requirements = Array.from({ length: 200 }, (_, index) => `- 第 ${index + 1} 条要求`);
    const text = ["逐条核对下面的要求。", ...requirements].join("\n");
    const trial = await trials.start({ ...TRIAL, brief: { text } });
    const { runId } = await f.deliver(trial);
    const said = f.query<{ content_ref: string }>(
      "SELECT content_ref FROM thread_messages WHERE run_id = ?",
      runId,
    )[0];
    const brief = (await f.text(said?.content_ref ?? "")) ?? "";
    expect(brief.startsWith(`${text}\n\n【这是一次试跑】`)).toBe(true);
    expect((await trials.read(trial))?.runIds).toEqual([runId]);
  });

  it("不收没有预算的试跑和写坏的技能；试跑线程缺了登记就报错，不当普通运行", async () => {
    const f = await fixture();
    const trials = f.service();
    await expect(trials.start({ ...TRIAL, budgetMicros: 0 })).rejects.toMatchObject({
      code: "TRIAL_INPUT_INVALID",
    });
    await expect(
      trials.start({
        ...TRIAL,
        skill: { name: "x", files: [{ path: "SKILL.md", bytes: bytes("没有开头") }] },
      }),
    ).rejects.toThrow();
    expect(f.query("SELECT thread_id FROM trials")).toEqual([]);
    const trial = await trials.start(TRIAL);
    const { runId } = await f.deliver(trial);
    await trials.close();
    f.change("DELETE FROM trials WHERE thread_id = ?", trial);
    await expect(f.service().of(runId)).rejects.toMatchObject({ code: "TRIAL_RECORD_MISSING" });
    expect(await f.service().of("run:none")).toBeUndefined();
  });
});
