import { rm } from "node:fs/promises";
import { DurableMemoryService, ThreadCommandService } from "@himawari-agent/application";
import { HybridMemoryProvider } from "@himawari-agent/memory-engine";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { ProductionChatDeletion } from "../../apps/agent-service/src/production-chat-deletion.ts";
import { encodeSkillFiles, skillDigest } from "../../apps/agent-service/src/skill-package.ts";
import { readSkillTrialPlan } from "../../apps/agent-service/src/skill-trial-plan.ts";
import {
  SKILL_PLANNING_KIND,
  SKILL_TRIAL_PLAN_CAPABILITY_REF,
} from "../../apps/agent-service/src/skill-trial-planner.ts";
import { PLAN, type Play, SKILL, skillTrialBench } from "./skill-trial-bench.fixture.ts";
import { player } from "./skill-trial-play.fixture.ts";

const directories: string[] = [];
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const AUTHORITY = {
  leaseId: "lease-skill-trials" as never,
  deploymentId: "deployment-skill-trials" as never,
  authorityEpoch: 1,
  fencingToken: 1,
};
const MATERIALS = "发票：12 月 1 日 10 元";
const TRIAL_TABLES = [
  "skill_trials",
  "skill_trial_grades",
  "trials",
  "trial_files",
  "trial_given_files",
  "trial_actions",
  "acceptance_checks",
  "acceptance_evidence",
  "subthreads",
  "thread_messages",
  "owner_skill_versions",
] as const;

async function deletingBench(options: { readonly listedLateMs?: number } = {}) {
  const play = player({});
  const planning: Play = async (turn) => {
    if (turn.report.kind !== SKILL_PLANNING_KIND) return play(turn);
    await turn.use(SKILL_TRIAL_PLAN_CAPABILITY_REF, { trial: PLAN });
    return "出好了";
  };
  const f = await skillTrialBench({ play: planning, directories, closers, ...options });
  const { repository, clock, payloads, protector, skillTrials } = f;
  const scope = f.book.scope as { readonly ownerId: never; readonly agentId: never };
  const letGo: string[][] = [];
  const deletion = new ProductionChatDeletion({
    configuration: scope,
    store: repository.chatDeletions(),
    payloads,
    protector,
    memory: new DurableMemoryService({
      state: repository.productMemoryState(),
      jobs: repository.memoryProjectionJobs(),
      provider: new HybridMemoryProvider({
        index: repository.memoryIndex(),
        embedder: {
          model: "fixture-embedding",
          dimensions: 2,
          embedQuery: async () => new Float32Array([1, 0]),
          embedDocument: async () => new Float32Array([1, 0]),
        },
        embeddableClassifications: ["private"],
        minimumSimilarity: 0.3,
        now: clock.now,
      }),
      content: { readText: async (ref) => (await f.text(ref)) ?? "" },
      workerId: "skill-trial-deletion",
      now: clock.now,
    }),
    state: repository.productMemoryState(),
    book: repository.memoryBook(),
    uploads: { stored: async () => [], forget: async () => undefined },
    authority: () => AUTHORITY,
    stops: {
      pause: () => ({ stillWriting: () => false, end: () => undefined }),
      run: async (runId) => f.change("UPDATE runs SET status = 'cancelled' WHERE id = ?", runId),
      tasks: async () => undefined,
    },
    skillTrials: {
      holding: (deleted) => skillTrials.holding(deleted),
      letGo: async (ids) => {
        letGo.push([...ids]);
        await skillTrials.letGo(ids);
      },
    },
    clock,
  });
  const messageOf = (runId: string) =>
    f.query<{ id: string }>(
      "SELECT id FROM thread_messages WHERE run_id = ? AND role = 'owner'",
      runId,
    )[0]?.id ?? "";
  const remove = (deletionId: string, runId: string) =>
    deletion.delete({
      deletionId,
      messageIds: [messageOf(runId)],
      forgetMemories: true,
      deleteFiles: true,
    });
  const holding = async (words: string) => {
    const refs = f.query<{ ref: string }>(
      "SELECT ref FROM payloads WHERE lifecycle_state = 'active' ORDER BY ref",
    );
    const found: string[] = [];
    for (const { ref } of refs)
      if (!ref.startsWith("chat-deletion:") && (await f.text(ref))?.includes(words))
        found.push(ref);
    return found;
  };
  const rows = () =>
    Object.fromEntries(
      TRIAL_TABLES.map((table) => [
        table,
        f
          .query(`SELECT * FROM ${table}`)
          .map((row) => JSON.stringify(row))
          .sort(),
      ]),
    );
  const count = (table: (typeof TRIAL_TABLES)[number]) => rows()[table]?.length;
  const settled = (id: string) => f.playUntil(async () => (await f.stateOf(id)) !== "running");
  const drafted = () =>
    f.playUntil(
      async () =>
        f.query("SELECT thread_id FROM trials WHERE draft_dropped_at IS NULL").length === 0,
    );
  const quoting = async (key: string, quoted: string) => {
    const runId = await f.ownerRun(`另一件事 ${key}`);
    const listing = await f.book.find(SKILL);
    const files = [
      {
        path: "SKILL.md",
        bytes: new TextEncoder().encode(
          `---\nname: ${SKILL}\ndescription: 把发票整理成报销表时用\nmetadata:\n  title: 做报销表\n---\n日期写成 2026/12/22。第 ${key} 版。\n`,
        ),
      },
    ];
    await f.write(`skill-content:${key}`, encodeSkillFiles(files), "application/json");
    await f.write(
      `skill-evidence:${key}`,
      JSON.stringify({
        reason: "每月都做",
        quotes: [
          {
            text: "把三张发票整理成报销表",
            messageId: messageOf(quoted),
            runId: quoted,
            saidAt: f.clock.now(),
          },
        ],
        externalOrigins: [],
        before: listing ? { version: listing.version, enabled: listing.enabled } : null,
      }),
      "application/json",
    );
    return skillTrials.open({
      key,
      name: SKILL,
      title: "做报销表",
      source: "self_proposed",
      plan: readSkillTrialPlan(PLAN),
      base: null,
      baseVersion: listing?.version ?? null,
      contentRef: `skill-content:${key}`,
      digest: skillDigest(files),
      evidenceRef: `skill-evidence:${key}`,
      runId,
      toolCallId: `propose-${key}`,
    });
  };
  const heard = async (key: string, words: string) => {
    const threads = repository.threadRepository();
    const threadId = f.query<{ id: string }>("SELECT thread_id AS id FROM main_threads")[0]?.id;
    const thread = await threads.read(scope.ownerId, scope.agentId, threadId as never);
    const contentRef = `inbox-message:${key}`;
    await f.write(contentRef, words);
    const { message } = await new ThreadCommandService({
      repository: threads,
      clock,
    }).admitOwnerMessage({
      ...scope,
      threadId: threadId as never,
      expectedThreadRevision: thread?.revision ?? 0,
      sessionId: `session:inbox:${key}` as never,
      idempotencyKey: `inbox-run:${key}` as never,
      contentRef: contentRef as never,
      sourceProofRef: `inbox:${key}`,
      dataClassification: "private",
      resultRef: contentRef as never,
    });
    const runId = message.runId as never;
    const runs = repository.runLifecycle(scope.ownerId, scope.agentId);
    await runs.cancelRun({
      ...scope,
      runId,
      expectedRevision: (await runs.readRun(runId))?.revision ?? 0,
      idempotencyKey: `stop:${key}` as never,
      commandFingerprint: `stop:${key}`,
      payloadRef: contentRef as never,
    });
    await f.write(`decision-reason:${key}`, `没有开口，因为${words}`);
    await repository.decisionLedger().recordSpoken({
      ...scope,
      id: `spoken:${key}`,
      scenario: "mail",
      decidedAt: clock.now(),
      verdict: "silent",
      reasonCode: "kept_silent",
      subjectRef: `inbox:${key}`,
      runId,
      messageId: null,
      reasonRef: `decision-reason:${key}`,
      pushSourceKey: null,
      sourceIds: [],
      durationMs: 1,
    });
    return runId as string;
  };
  return { ...f, heard, deletion, remove, holding, rows, count, settled, drafted, quoting, letGo };
}

describe("[ADR-0375] 真的发一句话、真的跑一轮，再删掉", () => {
  it("事件、回执和没开口的理由都不再留着这句话，手机要读的新进展没有断；放回来原样接上，彻底删掉就没了", async () => {
    const f = await deletingBench();
    const said = "周五去大阪见老朋友";
    await f.ownerRun("你好");
    await f.heard("kept", "明天会下雨吗");
    const runId = await f.heard("gone", said);
    const pointing = () => ({
      events: f.query("SELECT id, payload_ref FROM reliable_events ORDER BY id"),
      receipts: f.query("SELECT command_id, result_ref FROM thread_command_receipts ORDER BY 1"),
      stream: f.query(
        "SELECT cursor, payload_ref FROM thread_gateway_events WHERE event_type <> 'thread.rounds_deleted' AND event_type <> 'thread.rounds_restored' ORDER BY cursor_sequence",
      ),
      decisions: f.query("SELECT id, reason_ref FROM decision_ledger ORDER BY id"),
    });
    const before = pointing();
    expect((await f.holding(said)).sort()).toEqual(["decision-reason:gone", "inbox-message:gone"]);

    await f.remove("first", runId);
    expect(await f.holding(said)).toEqual([]);
    expect(JSON.stringify(pointing())).not.toContain("inbox-message:gone");
    expect(JSON.stringify(pointing())).not.toContain("decision-reason:gone");
    expect((await f.holding("明天会下雨吗")).length).toBe(2);
    for (const [name, rows] of Object.entries(pointing()))
      expect([name, rows.length]).toEqual([name, before[name as keyof typeof before].length]);

    await f.deletion.restore("first");
    expect(pointing()).toEqual(before);
    expect((await f.holding(said)).length).toBe(2);

    await f.remove("second", runId);
    await f.deletion.purge("second");
    expect(f.query("SELECT ref FROM payloads WHERE ref LIKE '%:gone'")).toEqual([]);
    expect(f.query("PRAGMA foreign_key_check")).toEqual([]);
  });

  it("删掉让它写技能的那一轮：试跑的任务书、判分和试跑的线程都没了，技能留着；放回来一样不少", async () => {
    const f = await deletingBench();
    const trial = await f.propose();
    await f.settled(trial.id);
    await f.drafted();
    expect(await f.stateOf(trial.id)).toBe("better");
    expect((await f.holding(MATERIALS)).length).toBeGreaterThan(3);
    const before = f.rows();
    expect(await f.trials.expire("2099-01-01T00:00:00.000Z")).toBeGreaterThan(0);
    const expired = f.rows();
    expect(expired["trials"]?.length).toBeLessThan(before["trials"]?.length ?? 0);

    await f.remove("first", trial.runId);
    expect(await f.holding(MATERIALS)).toEqual([]);
    expect(await f.holding("整理这几张发票")).toEqual([]);
    for (const table of ["skill_trials", "skill_trial_grades", "trials", "subthreads"] as const)
      expect([table, f.count(table)]).toEqual([table, 0]);
    expect(f.query("SELECT id FROM threads WHERE id LIKE 'thread:trial%'")).toEqual([]);
    expect(
      f.query("SELECT ref FROM payloads WHERE lifecycle_state = 'active' AND ref LIKE 'trial-%'"),
    ).toEqual([]);
    expect(await f.book.find(SKILL)).toMatchObject({ version: 1, enabled: true });
    expect(f.letGo).toEqual([[trial.id]]);

    await f.deletion.restore("first");
    expect(f.rows()).toEqual(expired);
    expect((await f.holding(MATERIALS)).length).toBeGreaterThan(3);
    const [version] = await f.book.savedInRuns([trial.runId]);
    expect(await f.skillTrials.shown({ ...version, name: SKILL } as never)).toMatchObject({
      state: "better",
    });

    await f.remove("second", trial.runId);
    await f.deletion.purge("second");
    expect(
      f.query(`SELECT ref FROM payloads WHERE ref LIKE 'trial-%' OR ref LIKE 'skill-trial-%'`),
    ).toEqual([]);
    const [skill] = await f.book.savedInRuns([trial.runId]);
    if (!skill) throw new Error("the skill is gone");
    expect((await f.book.content(skill)).files).toHaveLength(1);
    expect(f.failures).toEqual([]);
  });

  it.each([0, 150])(
    "还在试就删：先停下来、草稿收拾完再删，之后不会接着试（查一遍在试的要 %i 毫秒）",
    async (listedLateMs) => {
      const f = await deletingBench({ listedLateMs });
      const trial = await f.propose();
      await f.playUntil(async () => f.count("skill_trial_grades") !== 0);
      expect(await f.stateOf(trial.id)).toBe("running");
      let removed = false;
      const removal = f.remove("running", trial.runId).finally(() => {
        removed = true;
      });
      await f.playUntil(async () => removed);
      await removal;
      expect(f.count("skill_trials")).toBe(0);
      expect(f.count("trials")).toBe(0);
      expect(f.drafts.size).toBe(0);
      for (let round = 0; round < 6; round += 1) await f.step();
      expect(f.query("SELECT id FROM threads WHERE id LIKE 'thread:trial%'")).toEqual([]);
      expect(await f.holding(MATERIALS)).toEqual([]);
      expect(f.failures).toEqual([]);
      await f.deletion.restore("running");
      expect(await f.stateOf(trial.id)).toBe("stopped");
    },
  );

  it("装来的同名技能重做了被删的题：它的试跑连同出题那一轮一起删，装好的技能留着", async () => {
    const f = await deletingBench();
    const trial = await f.propose();
    await f.settled(trial.id);
    const archive = zipSync({
      [`skills/${SKILL}/SKILL.md`]: strToU8(
        `---\nname: ${SKILL}\ndescription: 要做报销表时用\n---\n\n日期要写成 2026/12/22。最后要有合计。\n`,
      ),
    });
    const { digest } = await f.imports.preview(archive);
    f.setNow("2026-12-22T00:01:00.000Z");
    await f.imports.install({ archive, digest, key: "tap" });
    await f.playUntil(
      async () => f.query("SELECT id FROM skill_trials WHERE state = 'running'").length === 0,
    );
    await f.drafted();
    expect(f.count("skill_trials")).toBe(2);
    const planned = () => f.query("SELECT 1 FROM trials WHERE kind = ?", SKILL_PLANNING_KIND);
    expect(planned()).toHaveLength(1);

    await f.remove("first", trial.runId);
    expect(planned()).toEqual([]);
    for (const table of ["skill_trials", "skill_trial_grades", "trials", "subthreads"] as const)
      expect([table, f.count(table)]).toEqual([table, 0]);
    expect(f.query("SELECT id FROM threads WHERE id LIKE 'thread:trial%'")).toEqual([]);
    expect(await f.book.find(SKILL)).toMatchObject({ version: 2, enabled: true });
    expect(f.failures).toEqual([]);
  });

  it("别的轮写的技能引用了这句话：那次试跑和重做它的题的后一次试跑一起删；没引用的试跑不动", async () => {
    const f = await deletingBench();
    const said = await f.ownerRun("把三张发票整理成报销表");
    const first = await f.quoting("one", said);
    await f.settled(first.id);
    const unrelated = await f.ownerRun("明天会下雨吗");
    const again = await f.quoting("two", unrelated);
    await f.settled(again.id);
    await f.drafted();
    expect(f.count("skill_trials")).toBe(2);

    await f.remove("unrelated-first", await f.ownerRun("随便说一句"));
    expect(f.count("skill_trials")).toBe(2);

    await f.remove("quoted", said);
    expect(f.count("skill_trials")).toBe(0);
    expect(await f.holding(MATERIALS)).toEqual([]);
    expect(await f.book.find(SKILL)).toMatchObject({ enabled: true });
    await f.deletion.restore("quoted");
    expect(f.count("skill_trials")).toBe(2);
    expect(await f.stateOf(first.id)).toBe("better");

    await f.remove("unrelated", unrelated);
    expect(f.query("SELECT id FROM skill_trials")).toEqual([{ id: first.id }]);
    expect(f.failures).toEqual([]);
  });
});
