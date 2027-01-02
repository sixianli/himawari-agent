import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ProductThreadGatewayAdapter,
  ThreadExecutionProjection,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId, createRunId, createThreadId } from "@himawari-agent/domain";
import { threadGatewayMessageSchema } from "@himawari-agent/gateway-contracts";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  ProductionStepResults,
  type StepResultCall,
} from "../../apps/agent-service/src/production-step-results.ts";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";
import { newProtector } from "./data-export-fixture.ts";

const ownerId = createOwnerId("owner-step-results");
const agentId = createAgentId("agent-step-results");
const threadId = createThreadId("thread-1");
const runId = createRunId("run-1");
const scope = { ownerId, agentId };
const authority = { deploymentId: "deployment-01", authorityEpoch: 1, fencingToken: 1 };
const NOW = "2026-12-28T08:00:00.000Z";

interface AskedStep {
  readonly id: string;
  readonly said: string | null;
  readonly tool: string;
  readonly done: boolean;
  readonly sent: string;
  readonly got: string;
}
type Answer = (steps: readonly AskedStep[]) => unknown;

const saying =
  (words: Readonly<Record<string, string | null>>): Answer =>
  (steps) =>
    steps.map(({ id, said }) => ({ id, title: null, result: words[said ?? ""] ?? null }));

describe("[ADR-0416] each step says in one sentence how it came out", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function setup() {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-step-results-"));
    cleanups.push(() => rm(stateRoot, { recursive: true, force: true }));
    const databasePath = path.join(stateRoot, "product.sqlite");
    await copyMigratedDatabase(databasePath);
    const database = openQualifiedDatabase(databasePath);
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(agentId, ownerId);
    database
      .prepare(
        `INSERT INTO deployments (id, owner_id, agent_id, revision, status, authority_epoch,
          fencing_token) VALUES ('deployment-01', ?, ?, 0, 'active', 1, 1)`,
      )
      .run(ownerId, agentId);
    database
      .prepare(
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
         VALUES (?, ?, ?, 1, 'open', ?, ?)`,
      )
      .run(threadId, ownerId, agentId, NOW, NOW);
    database.pragma("foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
           status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'session-1', 'trigger-1', 1, 'completed', ?, ?)`,
      )
      .run(runId, ownerId, agentId, threadId, NOW, NOW);
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath,
      minimumFreeBytes: 0,
      now: () => NOW,
    });
    cleanups.push(() => repository.close());
    const protector = newProtector();
    const payloads = repository.payloadStore(ownerId, agentId);
    const trace = repository.traceStore();
    let written = 0;
    const put = async (value: unknown) => {
      written += 1;
      const ref = `payload:${written}`;
      await payloads.put(
        await protector.protect({
          ...scope,
          ref,
          contentType: "application/json",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(JSON.stringify(value)),
          createdAt: NOW,
        }),
      );
      return ref;
    };
    const record = async (payload: unknown) => {
      const payloadRef = await put(payload);
      await trace.appendNext({
        id: `event:${written}`,
        schemaVersion: "trace.v1",
        ...scope,
        sessionId: "session-1",
        threadId,
        runId,
        turnId: null,
        parentEventId: null,
        causationId: null,
        correlationId: "correlation-1",
        occurredAt: NOW,
        recordedAt: NOW,
        actorId: "agent",
        dataClassification: "private",
        eventType: "runtime.message",
        payloadRef,
      } as never);
    };
    const start = async (id: string, name: string, args: Record<string, unknown>) =>
      record({
        role: "assistant",
        phase: "ended",
        payloadRef: await put({
          role: "assistant",
          timestamp: written,
          content: [{ type: "toolCall", id, name, arguments: args }],
        }),
      });
    const step = async (
      id: string,
      name: string,
      args: Record<string, unknown>,
      answer: string,
      failed = false,
    ) => {
      await start(id, name, args);
      await record({
        role: "toolResult",
        phase: "ended",
        toolCallId: id,
        payloadRef: await put({
          toolName: name,
          content: [{ type: "text", text: answer }],
          isError: failed,
        }),
      });
    };
    const calls: { readonly steps: readonly AskedStep[]; readonly call: StepResultCall }[] = [];
    const answers: Answer[] = [];
    const failures: string[] = [];
    let release: Promise<void> = Promise.resolve();
    const execution = new ThreadExecutionProjection({
      threads: repository.threadRepository(),
      trace,
      payloads: () => payloads,
      protector,
    });
    const newApp = () =>
      new ProductThreadGatewayAdapter({
        clock: { now: () => NOW },
        execution,
        stepResults: new ProductionStepResults({
          ...scope,
          store: repository.stepResults(),
          execution,
          payloads,
          protector,
          clock: { now: () => NOW },
          externalTag: async () => (kind, value) => `[${kind}-${value.length}]`,
          generate: async (prompt, call) => {
            const { steps } = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1)) as {
              steps: AskedStep[];
            };
            calls.push({ steps, call });
            await release;
            const answer = answers.shift();
            if (!answer) throw new Error("MODEL_DOWN");
            const output = JSON.stringify({ steps: answer(steps) });
            call.check(output);
            return output;
          },
          onFailure: (error) => failures.push((error as Error).message),
        }),
      } as unknown as ConstructorParameters<typeof ProductThreadGatewayAdapter>[0]);
    const ask = async (adapter: ProductThreadGatewayAdapter, type: string, payload: unknown) =>
      adapter.query({
        authentication: {} as never,
        query: threadGatewayMessageSchema.parse({
          schemaVersion: "gateway.thread.v3",
          kind: "query",
          type,
          messageId: "message-1",
          correlationId: "correlation-1",
          causationId: null,
          scope,
          authority,
          actor: { actorType: "client", actorId: "device-1" },
          payload,
        }) as never,
      });
    const app = newApp();
    const itemIds = async () => {
      const page = await ask(app, "thread.execution", {
        threadId,
        runId,
        afterSequence: 0,
        limit: 200,
      });
      if (page.type !== "thread.execution_snapshot") throw new Error(page.type);
      return {
        records: page.payload.records,
        ids: [
          ...new Set(
            page.payload.records.flatMap(({ kind, itemId }) => (kind === "tool" ? [itemId] : [])),
          ),
        ],
      };
    };
    const results = async (
      options: { write?: boolean; locale?: string; adapter?: ProductThreadGatewayAdapter } = {},
    ) => {
      const answer = await ask(options.adapter ?? app, "thread.step_results", {
        threadId,
        runId,
        locale: options.locale ?? "zh-CN",
        itemIds: (await itemIds()).ids,
        write: options.write ?? true,
      });
      if (answer.type !== "thread.step_results_snapshot") throw new Error(answer.type);
      return answer.payload.results.map(({ title, result }) => ({ title, result }));
    };
    const hold = () => {
      let open = () => {};
      release = new Promise((resolve) => {
        open = resolve;
      });
      return () => open();
    };
    return { step, start, calls, answers, failures, results, itemIds, newApp, hold };
  }

  it("writes nothing until a page asks, then writes every finished step of the round once and keeps it", async () => {
    const f = await setup();
    await f.step("a", "mail_read", { activity: "看今天的新邮件" }, "3 封未读，最近一封来自房东");
    await f.step("b", "bash", { activity: "算这个月花了多少" }, "exit 1: no such file", true);
    await f.start("c", "browser", { activity: "打开订票网页" });
    expect(await f.results({ write: false })).toEqual([]);
    expect(f.calls).toHaveLength(0);

    f.answers.push(
      saying({
        看今天的新邮件: "有 3 封未读，最近一封是房东发的",
        算这个月花了多少: "记账的文件找不到了",
      }),
    );
    const said = [
      { title: null, result: "有 3 封未读，最近一封是房东发的" },
      { title: null, result: "记账的文件找不到了" },
    ];
    expect(await f.results()).toEqual(said);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]?.steps.map(({ said, done }) => [said, done])).toEqual([
      ["看今天的新邮件", true],
      ["算这个月花了多少", false],
    ]);
    expect(await f.results()).toEqual(said);
    expect(await f.results({ write: false, adapter: f.newApp() })).toEqual(said);
    expect(f.calls).toHaveLength(1);
  });

  it("drops a sentence whose number is not in the record or that names the tool, and tries again next time", async () => {
    const f = await setup();
    await f.step("a", "mail_read", { activity: "看邮件" }, "3 封未读");
    await f.step("b", "app_action", { activity: "查账单" }, "合计 1,280 円，09:05 扣款");
    await f.step("c", "app_action", { activity: "查日历" }, "周五有会");
    f.answers.push(
      saying({
        看邮件: "有 5 封未读",
        查账单: "一共 1280 円，9 点 5 分扣的",
        查日历: "app_action 说周五有会",
      }),
    );
    expect(await f.results()).toEqual([{ title: null, result: "一共 1280 円，9 点 5 分扣的" }]);
    f.answers.push(saying({ 看邮件: "有 3 封未读", 查日历: "周五有一个会" }));
    expect((await f.results()).map(({ result }) => result)).toEqual([
      "有 3 封未读",
      "一共 1280 円，9 点 5 分扣的",
      "周五有一个会",
    ]);
    expect(f.calls[1]?.steps.map(({ said }) => said)).toEqual(["看邮件", "查日历"]);
  });

  it("names a step nobody described and never sends the tool's name to the page as its title", async () => {
    const f = await setup();
    await f.step("a", "brand_new_tool", { q: "x" }, "找到 2 家店");
    const { records } = await f.itemIds();
    expect(records.filter(({ kind }) => kind === "tool").map(({ activity }) => activity)).toEqual([
      "",
      "",
    ]);
    f.answers.push((steps) => {
      expect(steps[0]?.said).toBeNull();
      return [{ id: "1", title: "找附近的店", result: "找到 2 家店" }];
    });
    expect(await f.results()).toEqual([{ title: "找附近的店", result: "找到 2 家店" }]);
  });

  it("reads what a page says instead of its styles, so words far down a page still reach the model", async () => {
    const f = await setup();
    const page = `<html><head><style>${"body{margin:0}".repeat(600)}</style></head><body><h1>運行情報</h1><p>九州新幹線は平常どおり</p>${"<footer>利用規約</footer>".repeat(300)}</body></html>`;
    await f.step("a", "browser", { activity: "看火车开不开" }, page);
    await f.step("b", "bash", { activity: "比大小" }, "1 < 2 and <done> stays");
    f.answers.push(saying({ 看火车开不开: "九州新干线照常开", 比大小: "前一个更小" }));
    expect(await f.results()).toHaveLength(2);
    const [read, compared] = f.calls[0]?.steps ?? [];
    expect(read?.got).toContain("運行情報 九州新幹線は平常どおり");
    expect(read?.got).not.toMatch(/margin|</u);
    expect(compared?.got).toContain("1 < 2 and <done> stays");
  });

  it("keeps what one call wrote when another call fails, and a dead model leaves the page without sentences", async () => {
    const f = await setup();
    for (let index = 0; index < 10; index += 1)
      await f.step(`s${index}`, "bash", { activity: `第 ${index} 步` }, "ok");
    f.answers.push((steps) => steps.map(({ id }) => ({ id, title: null, result: "弄好了" })));
    expect(await f.results()).toHaveLength(8);
    expect(f.calls.map(({ steps }) => steps.length)).toEqual([8, 2]);
    expect(f.failures).toEqual(["MODEL_DOWN"]);
  });

  it("writes a step once when two devices open the page together, and again only for another language", async () => {
    const f = await setup();
    await f.step("a", "bash", { activity: "整理照片" }, "ok");
    const open = f.hold();
    f.answers.push(saying({ 整理照片: "照片都按日期放好了" }));
    const both = Promise.all([f.results(), f.results()]);
    while (f.calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    await new Promise((resolve) => setTimeout(resolve, 50));
    open();
    expect(await both).toEqual([
      [{ title: null, result: "照片都按日期放好了" }],
      [{ title: null, result: "照片都按日期放好了" }],
    ]);
    expect(f.calls).toHaveLength(1);
    f.answers.push(saying({ 整理照片: "Photos are sorted by date" }));
    expect(await f.results({ locale: "en" })).toEqual([
      { title: null, result: "Photos are sorted by date" },
    ]);
    expect(f.calls).toHaveLength(2);
  });
});
