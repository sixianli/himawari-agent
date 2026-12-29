import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fixedTimeZone } from "@himawari-agent/application";
import {
  type DeveloperBlock,
  type DeveloperScreen,
  type DeveloperScreenName,
  gatewayV2MessageSchema,
} from "@himawari-agent/gateway-contracts";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { afterEach, describe, expect, it } from "vitest";
import {
  contextLimitsOf,
  evalRoundsReader,
  ProductionDeveloperControl,
  releaseHistoryReader,
} from "../src/production-developer-control.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const NOW = "2026-12-14T03:00:00.000Z";
const OLD = "a".repeat(40);
const LIVE = "b".repeat(40);
const WAITING = "c".repeat(40);
const OLD_RELEASE = `2026-12-13-c${OLD.slice(0, 12)}`;
const LIVE_RELEASE = `2026-12-14-c${LIVE.slice(0, 12)}`;
const OLD_START = "2026-12-13T00:30:00.000Z";
const LIVE_START = "2026-12-14T00:30:00.000Z";
const QUESTIONS = "d".repeat(64);

function seed(database: ReturnType<typeof openQualifiedDatabase>): void {
  const run = (id: string, thread: string, status: string, createdAt: string) => {
    database
      .prepare(
        `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
           source_id, payload_ref, source_proof_ref, occurred_at)
         VALUES (?, 'o', 'a', ?, ?, 'user_message', ?, 'payload', 'proof', ?)`,
      )
      .run(`t-${id}`, thread, `k-${id}`, `s-${id}`, createdAt);
    database
      .prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
           status, created_at, updated_at)
         VALUES (?, 'o', 'a', ?, 'session', ?, 0, ?, ?, ?)`,
      )
      .run(id, thread, `t-${id}`, status, createdAt, createdAt);
  };
  run("run:asked", "th", "completed", "2026-12-14T01:00:00.000Z");
  run("run:split", "th", "failed", "2026-12-14T02:00:00.000Z");
  run("run:child", "sub", "failed", "2026-12-14T02:05:00.000Z");
  database
    .prepare(
      `INSERT INTO approval_requests (id, owner_id, agent_id, run_id, revision, status, risk,
         intent_ref, semantic_snapshot_hash, requested_at, decided_at)
       VALUES ('ap', 'o', 'a', 'run:asked', 0, 'denied', 'low', 'intent', 'hash', ?, ?)`,
    )
    .run("2026-12-14T01:01:00.000Z", "2026-12-14T01:02:00.000Z");
  database
    .prepare(
      `INSERT INTO subthreads (thread_id, owner_id, agent_id, parent_thread_id, matter, open_key,
         opened_by_run_id, brief_ref, classification, status, created_at, updated_at, stuck_at)
       VALUES ('sub', 'o', 'a', 'th', 'weather', 'open-sub', 'run:split', 'brief', 'private',
         'open', ?, ?, ?)`,
    )
    .run("2026-12-14T02:01:00.000Z", "2026-12-14T02:01:00.000Z", "2026-12-14T02:30:00.000Z");
  const proposal = (key: string, createdAt: string, outcome: string | null) =>
    database
      .prepare(
        `INSERT INTO product_state_records (key, owner_id, agent_id, revision, value_json, updated_at)
         VALUES (?, 'o', 'a', 1, ?, ?)`,
      )
      .run(
        `proposal:${key}`,
        JSON.stringify({
          id: key,
          runId: "run:asked",
          createdAt,
          superseded: false,
          outcome: outcome === null ? null : { kind: outcome, by: "button", at: createdAt },
        }),
        createdAt,
      );
  proposal("p-0000000001", "2026-12-13T01:00:00.000Z", null);
  proposal("p-0000000002", "2026-12-13T02:00:00.000Z", "rejected");
  for (const [id, source, state, at] of [
    ["kept", "self_proposed", "better", "2026-12-14T00:10:00.000Z"],
    ["dropped", "owner_asked", "not_better", "2026-12-14T01:10:00.000Z"],
    ["halted", "imported", "stopped", "2026-12-14T02:10:00.000Z"],
  ] as const)
    database
      .prepare(
        `INSERT INTO skill_trials (id, owner_id, agent_id, name, source, content_ref, digest, plan_ref,
           evidence_ref, run_id, tool_call_id, state, result_ref, created_at, settled_at)
         VALUES (?, 'o', 'a', ?, ?, 'p', ?, 'p', 'p', 'run:split', ?, ?, 'p', ?, ?)`,
      )
      .run(id, id, source, "0".repeat(64), id, state, at, at);
  database
    .prepare(
      `INSERT INTO app_connections (owner_id, agent_id, name, tokens_ref, status, connected_at,
         updated_at)
       VALUES ('o', 'a', 'gmail', 'tokens', 'needs_reconnect', ?, ?)`,
    )
    .run("2026-12-01T00:00:00.000Z", "2026-12-12T00:00:00.000Z");
}

const VOIDED_EXAM = (commit: string, recordedAt: string) =>
  JSON.stringify({
    schema: "himawari-eval-void.v1",
    suite: "recall-pick",
    commit,
    recordedAt,
    reason: "quota",
  });

async function developer(laterLines: readonly string[] = []) {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-developer-server-"));
  directories.push(stateRoot);
  await copyMigratedDatabase(path.join(stateRoot, "product.sqlite"));
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
  const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  database.pragma("foreign_keys = OFF");
  try {
    database.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
    database.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
    seed(database);
  } finally {
    database.close();
  }
  const metrics = repository.developerMetrics();
  await metrics.recordReleaseStart({
    ownerId: "o",
    agentId: "a",
    release: OLD_RELEASE,
    startedAt: OLD_START,
  });
  await metrics.recordReleaseStart({
    ownerId: "o",
    agentId: "a",
    release: LIVE_RELEASE,
    startedAt: LIVE_START,
  });
  for (let minute = 0; minute < 10; minute += 1)
    await metrics.recordMachineSample({
      ownerId: "o",
      agentId: "a",
      minute: new Date(Date.parse("2026-12-14T02:00:00.000Z") + minute * 60_000).toISOString(),
      processStartedAt: LIVE_START,
      release: LIVE_RELEASE,
      cpuPermille: minute === 4 ? 900 : 100,
      memoryUsedBytes: 4 * 1024 ** 3,
      memoryTotalBytes: 24 * 1024 ** 3,
      serviceMemoryBytes: 512 * 1024 ** 2,
      diskFreeBytes: 100 * 1024 ** 3,
      diskTotalBytes: 200 * 1024 ** 3,
      databaseBytes: 600 * 1024 ** 2,
      networkReceivedBytes: minute * 60 * 1024,
      networkSentBytes: minute * 60 * 1024,
    });
  const releases = path.join(stateRoot, "releases");
  await mkdir(releases);
  await writeFile(
    path.join(releases, "main.json"),
    JSON.stringify({
      schema: "himawari-main-history.v1",
      since: "2026-12-10T00:00:00.000Z",
      commits: [
        { sha: OLD, at: "2026-12-13T00:10:00.000Z", pr: 10, title: "旧的改动", deployable: true },
        { sha: LIVE, at: "2026-12-14T00:10:00.000Z", pr: 11, title: "新的改动", deployable: true },
        { sha: WAITING, at: "2026-12-14T00:20:00.000Z", pr: 12, title: "还没上", deployable: true },
      ],
      releases: { [OLD_RELEASE]: OLD, [LIVE_RELEASE]: LIVE },
    }),
  );
  await writeFile(
    path.join(releases, "deploys.jsonl"),
    `${JSON.stringify({
      schema: "himawari-deploy-attempt.v1",
      run: "900",
      attempt: 1,
      trigger: "merge",
      startedAt: "2026-12-13T11:50:00.000Z",
      finishedAt: "2026-12-13T12:00:00.000Z",
      commit: OLD,
      outcome: "failed",
      reason: "出包被拒",
      production: "unchanged",
    })}\n`,
  );
  const round = (
    suite: string,
    title: string,
    features: string[],
    commit: string,
    recordedAt: string,
    marks: [string, boolean, string?][],
  ) =>
    JSON.stringify({
      schema: "himawari-eval-round.v3",
      suite,
      title,
      features,
      commit,
      recordedAt,
      questionsSha256: QUESTIONS,
      passed: marks.every(([, ok]) => ok),
      score: null,
      questions: marks.map(([id, ok, reason]) => ({
        id,
        ok,
        sha256: "e".repeat(64),
        ...(id === "q2" ? { title: "那家拉面店叫什么" } : {}),
        ...(reason ? { reason } : {}),
      })),
    });
  await mkdir(path.join(stateRoot, "evals"));
  await writeFile(
    path.join(stateRoot, "evals", "rounds.jsonl"),
    [
      round("recall-pick", "记忆检索", ["memory"], OLD, "2026-12-13T01:00:00.000Z", [
        ["q1", true],
        ["q2", true],
        ["q3", false],
      ]),
      round("recall-pick", "记忆检索", ["memory"], LIVE, "2026-12-14T01:00:00.000Z", [
        ["q1", true],
        ["q2", false, "找回了别的店"],
        ["q3", false, "该找回 ramen-shop，实际什么都没找回"],
      ]),
      round("owner-rule", "主人规则", ["proactive"], LIVE, "2026-12-14T01:10:00.000Z", [
        ["r1", true],
        ["r2", true],
      ]),
      ...laterLines,
    ].join("\n"),
  );
  const control = new ProductionDeveloperControl({
    ownerId: "o",
    agentId: "a",
    timeZone: fixedTimeZone("Asia/Tokyo"),
    metrics,
    releaseHistory: releaseHistoryReader(releases, fixedTimeZone("Asia/Tokyo")),
    evalRounds: evalRoundsReader(path.join(stateRoot, "evals", "rounds.jsonl")),
    clock: { now: () => NOW },
    models: [],
    contextLimits: contextLimitsOf([]),
  });
  const read = async (screen: DeveloperScreenName, target: string | null = null) => {
    const snapshot = await control.query(
      gatewayV2MessageSchema.parse({
        schemaVersion: "gateway.v2",
        kind: "query",
        type: "developer.screen.read",
        messageId: "message-developer",
        correlationId: "correlation-developer",
        causationId: null,
        dataClassification: "private",
        risk: "low",
        authorizationRef: null,
        scope: { ownerId: "o", agentId: "a" },
        authority: { deploymentId: "deployment", authorityEpoch: 1, fencingToken: 1 },
        actor: { actorType: "owner", actorId: "o" },
        payload: { screen, target, from: null, to: null },
      }) as never,
    );
    expect(gatewayV2MessageSchema.parse(snapshot)).toEqual(snapshot);
    return (snapshot as { payload: DeveloperScreen }).payload;
  };
  return { read, close: () => repository.close() };
}

function blocks<K extends DeveloperBlock["kind"]>(
  screen: DeveloperScreen,
  kind: K,
): Extract<DeveloperBlock, { kind: K }>[] {
  return screen.blocks.filter(
    (entry): entry is Extract<DeveloperBlock, { kind: K }> => entry.kind === kind,
  );
}

const rows = (screen: DeveloperScreen) =>
  blocks(screen, "card").flatMap((card) =>
    card.rows.map((entry) => [entry.title, entry.detail, entry.value, entry.valueTone]),
  );

describe("I-261215-8jxi: server, model, recall and version pages show recorded facts", () => {
  it("shows what runs, what failed to ship, how long the machine was up and how it was loaded", async () => {
    const { read, close } = await developer();
    try {
      const server = await read("server");
      expect(rows(server)).toEqual([
        ["在跑", null, "2026.1214.1", "ink"],
        ["已合并没上线", null, "1 次", "ink"],
        ["可用时间", null, "16.39%", "ink"],
        ["意外重启", null, "0", "ink"],
        ["2026.1214.1", "12-14 09:30 · #11 新的改动", "评测 1 套退步、失败 2 轮", "red"],
        ["12-13 21:00 上线失败", "出包被拒 · 生产没动", "失败", "red"],
        ["2026.1213.1", "12-13 09:30 · #10 旧的改动", null, "red"],
        ["gmail 要重新授权", "从 12-12 09:00 起", "坏了", "red"],
      ]);
      const version = blocks(server, "card")
        .flatMap((card) => card.rows)
        .find((entry) => entry.title === "2026.1214.1");
      expect(version?.open).toEqual({ screen: "version", target: `${LIVE_START}|${LIVE_RELEASE}` });
      const charts = blocks(server, "timeline");
      expect(charts.map((chart) => [chart.title, chart.header, chart.format])).toEqual([
        ["CPU", "现在 90% · 最高 90%", "permille"],
        ["内存（服务进程）", "现在 512 MB · 最高 512 MB", "bytes"],
        ["磁盘剩余", "现在 100 GB · 最高 100 GB", "bytes"],
        ["数据库大小", "现在 600 MB · 最高 600 MB", "bytes"],
        ["网络", "现在 2.0 KB/s · 最高 2.0 KB/s", "bytesPerSecond"],
      ]);
      expect(charts[0]).toMatchObject({ target: 800, redAbove: 800, maximum: 1000 });

      const model = await read("model");
      expect(blocks(model, "timeline").map((chart) => chart.title)).toEqual([
        "调用出错率",
        "服务商回第一个字（P50）",
      ]);
      expect(blocks(model, "timeline")[0]).toMatchObject({
        header: "这段时间没有调用",
        redAbove: 0.05,
      });
    } finally {
      await close();
    }
  });

  it("names the suites that went backwards, the questions newly wrong and how each wrong one fails", async () => {
    const { read, close } = await developer();
    try {
      const recall = await read("recall");
      expect(recall.blocks[0]).toEqual({
        kind: "verdict",
        judgement: "bad",
        title: "记忆检索：1 道题新答错了",
        detail: "3 道题答对 1 道",
      });
      expect(rows(recall)).toEqual([
        ["没答对的", null, "2 / 3", "ink"],
        ["1 / 3", "12-14，1 次", null, "ink"],
        ["2 / 3", "12-13，1 次", null, "ink"],
        ["主人规则", null, "2 / 2", "ink"],
      ]);

      const suite = await read("suite", "recall-pick");
      expect(suite.title).toBe("记忆检索");
      expect(blocks(suite, "headline")[0]?.items[0]).toMatchObject({
        value: "1 / 3",
        sub: "比上一版少对 1 题",
        subTone: "red",
      });
      expect(
        blocks(suite, "card").flatMap((card) =>
          card.rows.map((entry) => [entry.title, entry.detail, entry.detailTone, entry.value]),
        ),
      ).toEqual([
        ["那家拉面店叫什么", "这一版新错\n找回了别的店", "red", null],
        ["这道题没写标题", "一直错", "sub", null],
        ["其余 1 题", null, "sub", "最近 2 版都对"],
      ]);

      const fresh = await read("suite", "owner-rule");
      expect(blocks(fresh, "headline")[0]?.items[0]).toMatchObject({
        value: "2 / 2",
        sub: "还没有上一版可比",
        valueTone: "ink",
      });
      const unknown = await read("suite", "no-such-suite");
      expect(rows(unknown)).toEqual([["找不到这套评测的成绩", null, null, "ink"]]);
    } finally {
      await close();
    }
  });

  it("[I-261229-2yxe] 额度用完没考成的那场不当成绩：好坏、逐题、上一版都看前后考成的，记录还在并写明没考成", async () => {
    const { read, close } = await developer([VOIDED_EXAM(LIVE, "2026-12-14T01:00:00.000Z")]);
    try {
      const recall = await read("recall");
      expect(recall.blocks[0]).toMatchObject({
        judgement: "good",
        title: "3 道题答对 2 道，过线",
        detail: "12-13 考的",
      });
      expect(rows(recall).slice(0, 3)).toEqual([
        ["没答对的", null, "1 / 3", "ink"],
        ["没考成", "12-14，1 次，套餐额度用完，题没答完，不算成绩", null, "ink"],
        ["2 / 3", "12-13，1 次", null, "ink"],
      ]);
      const suite = JSON.stringify(await read("suite", "recall-pick"));
      expect(suite).toContain("2 / 3");
      expect(suite).toContain("还没有上一版可比");
      expect(suite).not.toContain("这一版新错");
      expect(suite).not.toContain("少对");
      expect(JSON.stringify(await read("home"))).not.toContain("新答错了");
      const version = await read("version", `${LIVE_START}|${LIVE_RELEASE}`);
      expect(rows(version)[0]).toEqual(["评测", null, "没有退步", "ink"]);
    } finally {
      await close();
    }
  });

  it("[I-261229-2yxe] REVERSE: 别的提交没考成、或者没考成之后同一个提交重考过，成绩照算", async () => {
    for (const line of [
      VOIDED_EXAM(WAITING, "2026-12-15T01:00:00.000Z"),
      VOIDED_EXAM(LIVE, "2026-12-14T00:59:59.000Z"),
    ]) {
      const { read, close } = await developer([line]);
      try {
        expect((await read("recall")).blocks[0]).toMatchObject({
          judgement: "bad",
          detail: "3 道题答对 1 道",
        });
      } finally {
        await close();
      }
    }
  });

  it("puts a broken app, a stuck job and a newly wrong question on home, each opening its own page", async () => {
    const { read, close } = await developer();
    try {
      const home = await read("home");
      expect(home.blocks[0]).toMatchObject({
        kind: "verdict",
        judgement: "bad",
        title: "5 件要看",
      });
      expect(
        blocks(home, "card")[0]?.rows.map((entry) => [
          entry.title,
          entry.value,
          entry.valueTone,
          entry.open?.screen,
        ]),
      ).toEqual([
        ["服务器：最近一次上线失败", null, "red", "server"],
        ["有轮次失败", "2 轮", "red", "failed"],
        ["记忆检索：1 道题新答错了", "1 题", "red", "suite"],
        ["接应用办事：gmail 要重新授权", "断了", "red", "errands"],
        ["后台的活：停在半路", "1 件", "red", "jobs"],
      ]);
    } finally {
      await close();
    }
  });

  it("shows one release: when it shipped, what changed, whether evals went back and its runs", async () => {
    const { read, close } = await developer();
    try {
      const version = await read("version", `${LIVE_START}|${LIVE_RELEASE}`);
      expect(version.range).toBeNull();
      expect(blocks(version, "pairs")[0]?.pairs).toEqual([
        { key: "上线", value: "12-14 09:30:00", valueTone: "ink" },
        { key: "提交", value: LIVE.slice(0, 12), valueTone: "ink" },
      ]);
      expect(blocks(version, "text")[0]?.body).toBe("#11 新的改动");
      expect(rows(version).slice(0, 2)).toEqual([
        ["评测", null, "1 套退步", "red"],
        ["失败", null, "2 / 3 轮", "red"],
      ]);
      expect(
        blocks(version, "card")
          .flatMap((card) => card.rows)
          .slice(2)
          .map((entry) => entry.open?.target),
      ).toEqual(["run:child", "run:split", "run:asked"]);

      const older = await read("version", `${OLD_START}|${OLD_RELEASE}`);
      expect(rows(older).slice(0, 2)).toEqual([
        ["评测", null, "没有退步", "ink"],
        ["失败", null, "0 / 0 轮", "ink"],
      ]);
      const missing = await read("version", `${OLD_START}|2026-12-13-cffffffffffff`);
      expect(rows(missing)).toEqual([["找不到这一版的上线记录", null, null, "ink"]]);
    } finally {
      await close();
    }
  });
});
