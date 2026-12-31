import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  FILE_DIFF_CONFIGURATION_DEFAULTS,
  fixedTimeZone,
  type OwnerSkillSource,
  SKILLS_CONFIGURATION_DEFAULTS,
  ThreadCommandService,
} from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createOwnerId,
  createRunId,
  createSessionId,
  createThreadId,
  type ProductAuthorityFence,
} from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { vi } from "vitest";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.ts";
import { ProductionAcceptance } from "../../apps/agent-service/src/production-acceptance.ts";
import { COMPUTER_CHECK_SCRIPTS_SCRIPT } from "../../apps/agent-service/src/production-computer-skill-script.ts";
import type { ProductionTrialFiles } from "../../apps/agent-service/src/production-computer-tools.ts";
import { ProductionInbox } from "../../apps/agent-service/src/production-inbox.ts";
import {
  InboxRunRegistry,
  ProductionInboxDelivery,
} from "../../apps/agent-service/src/production-inbox-delivery.ts";
import { ProductionInboxWorker } from "../../apps/agent-service/src/production-inbox-worker.ts";
import { ProductionMainThread } from "../../apps/agent-service/src/production-main-thread.ts";
import { ProductionSkillBook } from "../../apps/agent-service/src/production-skill-book.ts";
import { ProductionSkillImports } from "../../apps/agent-service/src/production-skill-imports.ts";
import {
  ProductionSkillTrials,
  SKILL_TRIAL_KIND,
  type SkillTrialAsk,
  type SkillTrialOutcome,
  type SkillTrialResult,
} from "../../apps/agent-service/src/production-skill-trials.ts";
import {
  ProductionSkillWriter,
  SKILL_WRITE_CAPABILITY_REF,
  type SkillWriteApproval,
} from "../../apps/agent-service/src/production-skill-writer.ts";
import { ProductionSubthreads } from "../../apps/agent-service/src/production-subthreads.ts";
import { ProductionThreadTasks } from "../../apps/agent-service/src/production-thread-tasks.ts";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.ts";
import {
  ProductionTrialChecks,
  TRIAL_CHECK_KIND,
} from "../../apps/agent-service/src/production-trial-checks.ts";
import {
  ProductionTrials,
  type TrialReport,
} from "../../apps/agent-service/src/production-trials.ts";
import {
  encodeSkillFiles,
  type SkillFile,
  skillDigest,
  writeSkillText,
} from "../../apps/agent-service/src/skill-package.ts";
import {
  SKILL_READING_KIND,
  SkillReadingTest,
} from "../../apps/agent-service/src/skill-reading-test.ts";
import { readSkillTrialPlan } from "../../apps/agent-service/src/skill-trial-plan.ts";
import {
  SKILL_PLANNING_KIND,
  SKILL_TRIAL_PLAN_CAPABILITY_REF,
  SkillTrialPlanner,
} from "../../apps/agent-service/src/skill-trial-planner.ts";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";

const OWNER_ID = createOwnerId("owner-skill-trials");
const AGENT_ID = createAgentId("agent-skill-trials");
const DEPLOYMENT_ID = createDeploymentId("deployment-skill-trials");
const LEASE_ID = createAuthorityLeaseId("lease-skill-trials");
const START = "2026-12-22T00:00:00.000Z";
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const authority: ProductAuthorityFence = {
  deploymentId: DEPLOYMENT_ID,
  authorityEpoch: 1,
  fencingToken: 1,
};
const bytes = (value: string) => new TextEncoder().encode(value);
const sha256 = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");

export const SKILL = "expense-report";
export const DATES = "日期写成 2026/12/22 这种格式";
export const TOTAL = "最后一行是合计";
export const PLAN = {
  tasks: [
    { objective: "把三张发票整理成报销表", materials: "发票：12 月 1 日 10 元", deliver: "表" },
    { objective: "把两张车票整理成报销表", materials: "车票：12 月 3 日 20 元", deliver: "表" },
  ],
  checks: [
    { text: DATES, quote: "日期要写成 2026/12/22" },
    { text: TOTAL, quote: "最后要有合计" },
  ],
  readFor: ["帮我报销", "整理这几张发票"],
  notFor: ["发票是什么", "帮我订票"],
};

export interface Turn {
  readonly report: TrialReport;
  readonly brief: string;
  readonly runId: string;
  readonly skill: readonly SkillFile[] | null;
  readonly write: (path: string, content: string) => void;
  readonly read: (path: string) => string;
  readonly see: (tool: string, text: string) => Promise<void>;
  readonly use: (capabilityRef: string, args: Record<string, unknown>) => Promise<unknown>;
}
export type Play = (turn: Turn) => Promise<string>;

export async function skillTrialBench(input: {
  readonly play: Play;
  readonly dailyMicros?: number;
  readonly directories: string[];
  readonly closers: (() => Promise<void>)[];
}) {
  const { play, directories, closers } = input;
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
      searchTexts: new Map<string, string>(),
      wakeRuns: () => undefined,
      lookAnywayMs: 5,
      subthreads,
      checkpoints: repository.runCheckpointStore(OWNER_ID, AGENT_ID, authority),
    }),
  });

  const drafts = new Map<string, Map<string, Uint8Array | null>>();
  const draftOf = (draft: string) => {
    const known = drafts.get(draft) ?? new Map<string, Uint8Array | null>();
    drafts.set(draft, known);
    return known;
  };
  const files: ProductionTrialFiles = {
    inspect: async ({ draft }) => ({
      changes: [...draftOf(draft)].map(([name, content]) => ({
        path: name,
        kind: content === null ? "deleted" : "created",
        sha256: content === null ? null : sha256(content),
        sizeBytes: content?.byteLength ?? 0,
      })),
      truncated: false,
    }),
    read: async ({ draft, path: name, maxBytes }) => {
      const content = draftOf(draft).get(name);
      return content && content.byteLength <= maxBytes ? content : null;
    },
    put: async ({ draft, path: name, bytes: content }) => {
      draftOf(draft).set(name, content);
    },
    drop: async ({ draft }) => {
      drafts.delete(draft);
    },
  };
  const failures: string[] = [];
  const failed = (step: string, error: unknown) =>
    failures.push(`${step}:${error instanceof Error ? error.message : String(error)}`);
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
    files,
    sweepMs: 5,
    onFailure: failed,
  });
  trials.registerSource(inbox.sources);
  trials.attach(inbox);

  const write = async (ref: string, content: string, contentType = "text/plain") => {
    await payloads.put(
      await protector.protect({
        ...scope,
        ref,
        contentType,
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

  const book = new ProductionSkillBook({
    scope,
    store: repository.ownerSkills(),
    payloads,
    protector,
    bundled: [],
    indexWindowShare: 0.02,
  });
  const checks = new ProductionTrialChecks({
    ...scope,
    trials,
    acceptance: new ProductionAcceptance({
      ...scope,
      store: repository.acceptance(),
      payloads,
      protector,
      clock,
    }),
    traces: repository.traceStore(),
    payloads,
    protector,
  });
  const reading = new SkillReadingTest({ ...scope, trials, payloads, protector, clock });
  const planner = new SkillTrialPlanner({
    ...scope,
    trials,
    payloads,
    protector,
    clock,
    skillOf: (id) => skillTrials.files(id),
  });
  const reports: (readonly SkillTrialOutcome[])[] = [];
  const asked: SkillTrialAsk[] = [];
  const noticed: string[] = [];
  const skillTrials: ProductionSkillTrials = new ProductionSkillTrials({
    ...scope,
    store: repository.skillTrials(),
    trials,
    checks,
    reading,
    planner,
    book,
    ledger: repository.actionLedger(),
    threadOf,
    onKept: (threadId) => noticed.push(threadId),
    ledgerRow: {
      tool: "skill_write",
      capabilityRef: "owner.skill.write",
      detail: (title) => ({ zh: title, en: title, ja: title }),
    },
    payloads,
    protector,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    clock,
    limits: { attemptMicros: 1_000_000, dailyMicros: input.dailyMicros ?? 100_000_000 },
    report: async (outcomes) => {
      reports.push(outcomes);
    },
    ask: async (request) => {
      asked.push(request);
    },
    onFailure: (error) => failed("skill-trials", error),
  });
  for (const kind of [SKILL_TRIAL_KIND, TRIAL_CHECK_KIND, SKILL_READING_KIND, SKILL_PLANNING_KIND])
    trials.onSettled(kind, () => skillTrials.wake());
  closers.push(async () => {
    await skillTrials.close();
    await trials.close();
  });

  const call = (runId: string, capabilityRef: string, args: Record<string, unknown>, id: string) =>
    ({
      runId: createRunId(runId),
      toolCallId: id,
      capabilityRef,
      arguments: args,
      dataClassification: "private",
    }) as never;
  let serial = 0;
  const next = () => {
    serial += 1;
    return serial;
  };
  const see = async (runId: string, threadId: string, tool: string, seen: string) => {
    const id = `seen-${next()}`;
    await write(
      `history:${id}`,
      JSON.stringify({
        role: "toolResult",
        toolCallId: id,
        toolName: tool,
        content: [{ type: "text", text: seen }],
      }),
      "application/json",
    );
    await write(
      `event:${id}`,
      JSON.stringify({ role: "toolResult", payloadRef: `history:${id}` }),
      "application/json",
    );
    const session = query<{ session_id: string }>(
      "SELECT session_id FROM runs WHERE id = ?",
      runId,
    )[0];
    await repository.traceStore().appendNext({
      ...scope,
      id: `trace-${id}` as never,
      schemaVersion: "trace.v1",
      sessionId: session?.session_id as never,
      threadId: threadId as never,
      runId: createRunId(runId),
      turnId: null,
      parentEventId: null,
      causationId: null,
      correlationId: `correlation-${id}` as never,
      occurredAt: now(),
      recordedAt: now(),
      actorId: "agent",
      dataClassification: "private",
      eventType: "runtime.message",
      payloadRef: `event:${id}` as never,
    });
    await repository.runObservations().recordToolCall({
      ...scope,
      runId: createRunId(runId),
      toolCallId: id,
      tool,
      outcome: "succeeded",
      errorCode: null,
      durationMs: 1,
      occurredAt: now(),
    });
  };

  const step = async (): Promise<boolean> => {
    const claim = await worker.claim();
    if (!claim) return false;
    const handled = worker.handle(claim);
    if (claim.entries.every(({ sourceKind }) => sourceKind !== "trial")) {
      await handled;
      return true;
    }
    let closed = false;
    const run = await Promise.race([
      handled.then(() => {
        closed = true;
        return undefined;
      }),
      vi.waitFor(() => {
        const found = query<{ id: string; thread_id: string }>(
          "SELECT id, thread_id FROM runs WHERE status = 'accepted' AND thread_id IN (SELECT thread_id FROM trials)",
        )[0];
        if (!found && !closed) throw new Error("no run");
        return found;
      }),
    ]);
    if (!run) return true;
    const report = await trials.read(run.thread_id);
    if (!report) throw new Error("not a trial");
    const said = query<{ content_ref: string }>(
      "SELECT content_ref FROM thread_messages WHERE run_id = ? ORDER BY sequence",
      run.id,
    )[0];
    const conclusion = await play({
      report,
      brief: (await text(said?.content_ref ?? "")) ?? "",
      runId: run.id,
      skill: (await trials.skillIn(run.id))?.skill?.files ?? null,
      write: (name, content) => draftOf(`trial:${run.thread_id}`).set(name, bytes(content)),
      read: (name) =>
        new TextDecoder().decode(draftOf(`trial:${run.thread_id}`).get(name) ?? new Uint8Array()),
      see: (tool, seen) => see(run.id, run.thread_id, tool, seen),
      use: (capabilityRef, args) =>
        (capabilityRef === SKILL_TRIAL_PLAN_CAPABILITY_REF
          ? planner
          : capabilityRef.startsWith("trial.skill.")
            ? reading
            : checks
        ).run(call(run.id, capabilityRef, args, `call-${next()}`)),
    });
    change(
      `INSERT INTO model_budget_accounts (owner_id, agent_id, account_id, parent_kind, run_id,
        data_classification, reserved_cost_micros, spent_cost_micros, status, revision)
       VALUES (?, ?, ?, 'run', ?, 'private', 0, 1000, 'active', 0)`,
      OWNER_ID,
      AGENT_ID,
      `run:${run.id}`,
      run.id,
    );
    const returned = await subthreads
      .run(
        call(
          run.id,
          "owner.subthread.subthread_return",
          { conclusion, criteria: ["照要求做完"] },
          `return-${next()}`,
        ),
      )
      .then(() => true)
      .catch((error: unknown) => {
        if (error instanceof Error && error.message === "SUBTHREAD_CLOSED") return false;
        throw error;
      });
    if (!returned) {
      await handled;
      return true;
    }
    const thread = await threads.read(OWNER_ID, AGENT_ID, run.thread_id as never);
    const turn = query<{ id: string }>("SELECT id FROM turns WHERE run_id = ?", run.id)[0];
    await write(`answer:${run.id}`, "好");
    await commands.commitAssistantMessage({
      ...scope,
      threadId: run.thread_id as never,
      expectedThreadRevision: thread?.revision ?? 0,
      turnId: turn?.id as never,
      runId: createRunId(run.id),
      idempotencyKey: `final:${run.id}`,
      contentRef: `answer:${run.id}` as never,
      dataClassification: "private",
      resultRef: `answer:${run.id}` as never,
    });
    await handled;
    return true;
  };
  const playUntil = async (reached: () => Promise<boolean>) => {
    const until = Date.now() + 20_000;
    while (!(await reached())) {
      if (Date.now() > until) throw new Error(`not reached: ${failures.join(", ")}`);
      if (!(await step())) await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  const ownerRun = async (words: string) => {
    const main = createThreadId(await mainThread.ensure());
    const thread = await threads.read(OWNER_ID, AGENT_ID, main);
    const id = `owner-${next()}`;
    await write(`said:${id}`, words);
    await write(`result:${id}`, "{}", "application/json");
    const admitted = await commands.admitOwnerMessage({
      ...scope,
      threadId: main,
      expectedThreadRevision: thread?.revision ?? 0,
      sessionId: createSessionId(`session-${id}`),
      idempotencyKey: id,
      contentRef: `said:${id}` as never,
      sourceProofRef: `proof:${id}`,
      dataClassification: "private",
      resultRef: `result:${id}` as never,
    });
    const runId = admitted.message.runId;
    if (!runId) throw new Error("no owner run");
    change("UPDATE runs SET status = 'completed' WHERE id = ?", runId);
    return runId as string;
  };

  const plan = readSkillTrialPlan(PLAN);
  const skillFiles = (description: string, body: string): readonly SkillFile[] => [
    {
      path: "SKILL.md",
      bytes: bytes(writeSkillText({ name: SKILL, title: "做报销表", description, body })),
    },
  ];
  const propose = async (
    options: {
      readonly key?: string;
      readonly source?: OwnerSkillSource;
      readonly body?: string;
      readonly description?: string;
    } = {},
  ) => {
    const key = options.key ?? "first";
    const source = options.source ?? "self_proposed";
    const runId = await ownerRun("把三张发票整理成报销表");
    const made = skillFiles(
      options.description ?? "把发票整理成报销表时用",
      options.body ?? "日期写成 2026/12/22。",
    );
    const listing = await book.find(SKILL);
    const current = listing?.skill?.currentVersion
      ? await book.version(listing.skill.id, listing.skill.currentVersion)
      : undefined;
    const digest = skillDigest(made);
    const contentRef = `skill-content:${key}`;
    await write(contentRef, encodeSkillFiles(made), "application/json");
    await write(
      `skill-evidence:${key}`,
      JSON.stringify({
        reason: "每月都做",
        quotes: [],
        externalOrigins: [],
        before: listing ? { version: listing.version, enabled: listing.enabled } : null,
      }),
      "application/json",
    );
    const toolCallId = `propose-${key}`;
    if (source !== "self_proposed")
      await book.save({
        id: listing?.skill?.id ?? `skill:${key}`,
        name: SKILL,
        expectedRevision: listing?.skill?.revision ?? null,
        contentRef,
        digest,
        source,
        evidenceRef: `skill-evidence:${key}`,
        runId,
        toolCallId,
        now: now(),
      });
    return skillTrials.open({
      key,
      name: SKILL,
      title: "做报销表",
      source,
      plan,
      base: current ? (await book.content(current)).files : null,
      baseVersion: listing?.version ?? null,
      contentRef,
      digest,
      evidenceRef: `skill-evidence:${key}`,
      runId,
      toolCallId,
    });
  };
  const resultOf = async (id: string) => {
    const trial = await repository.skillTrials().read({ ...scope, id });
    return JSON.parse((await text(trial?.resultRef ?? "")) ?? "null") as SkillTrialResult | null;
  };
  const writer = new ProductionSkillWriter({
    book,
    threads,
    payloads,
    protector,
    clock,
    limits: SKILLS_CONFIGURATION_DEFAULTS,
    trials: skillTrials,
    checkScripts: async (files) =>
      JSON.parse(
        execFileSync("python3", ["-I", "-c", COMPUTER_CHECK_SCRIPTS_SCRIPT], {
          input: JSON.stringify({
            files: files.map(({ path, bytes }) => ({
              path,
              base64: Buffer.from(bytes).toString("base64"),
            })),
          }),
          encoding: "utf8",
        }),
      ),
  });
  const imports = new ProductionSkillImports({
    book,
    payloads,
    protector,
    clock,
    limits: SKILLS_CONFIGURATION_DEFAULTS,
    fileDiff: FILE_DIFF_CONFIGURATION_DEFAULTS,
    trials: skillTrials,
  });
  const cards: SkillWriteApproval[] = [];
  const skillWrite = async (runId: string, toolCallId: string, args: Record<string, unknown>) =>
    (await writer.run(call(runId, SKILL_WRITE_CAPABILITY_REF, args, toolCallId), {
      externalOrigins: async (runIds, main) =>
        externalContent.originsOfRuns(runIds as never, main as never),
      authorize: async (approval) => {
        cards.push(approval);
      },
    })) as Record<string, unknown>;
  const stateOf = async (id: string) =>
    (await repository.skillTrials().read({ ...scope, id }))?.state;

  return {
    scope,
    stateRoot,
    repository,
    trials,
    checks,
    reading,
    skillTrials,
    noticed,
    book,
    imports,
    planner,
    reports,
    failures,
    payloads,
    protector,
    clock,
    query,
    change,
    text,
    write,
    step,
    playUntil,
    ownerRun,
    propose,
    stateOf,
    resultOf,
    writer,
    skillWrite,
    cards,
    externalContent,
    asked,
    drafts,
    setNow: (value: string) => {
      current = value;
    },
  };
}
