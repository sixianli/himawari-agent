import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { InboxReread } from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createOwnerId,
} from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqlitePersistenceError,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProductionInbox } from "../../apps/agent-service/src/production-inbox.ts";
import { productionInbox } from "../../apps/agent-service/src/production-inbox-composition.ts";
import {
  type InboxDelivery,
  type InboxDeliveryResult,
  InboxLoop,
  ProductionInboxWorker,
} from "../../apps/agent-service/src/production-inbox-worker.ts";
import { SqliteInboxOperations } from "../../packages/persistence-sqlite/src/sqlite-inbox-operations.ts";
import { callByName } from "../../packages/persistence-sqlite/test/support/call-by-name.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-inbox");
const AGENT_ID = createAgentId("agent-inbox");
const DEPLOYMENT_ID = createDeploymentId("deployment-inbox");
const START = "2026-11-24T00:00:00.000Z";
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };

interface Delivered {
  readonly threadId: string | null;
  readonly fromOwner: boolean;
  readonly refs: readonly string[];
  readonly summaries: readonly string[];
  readonly external: readonly boolean[];
}

describe("inbox", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function fixture() {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-inbox-"));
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
        VALUES (?, ?, ?, ?, 'holder-inbox', 1, 1, ?, '2026-11-25T00:00:00.000Z')`,
      )
      .run(createAuthorityLeaseId("lease-inbox"), OWNER_ID, AGENT_ID, DEPLOYMENT_ID, START);
    for (const thread of ["thread-a", "thread-b"])
      database
        .prepare(
          `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
           VALUES (?, ?, ?, 0, 'open', ?, ?)`,
        )
        .run(thread, OWNER_ID, AGENT_ID, START, START);
    database.close();
    const clock = { value: START };
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      databasePath: file,
      minimumFreeBytes: 0,
      now: () => clock.value,
    });
    closers.push(() => repository.close());
    const adapters = createReferenceAdapterSet();
    const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
    const store = repository.inbox();
    const register = (inbox: ProductionInbox) => {
      inbox.sources.register({
        kind: "email",
        describe: "新邮件",
        externalContent: true,
        fromOwner: false,
        priority: 5,
      });
      inbox.sources.register({
        kind: "owner_message",
        describe: "主人发来的消息",
        externalContent: false,
        fromOwner: true,
        priority: 1,
      });
      return inbox;
    };
    const make = (wrap?: (base: typeof store) => typeof store) =>
      register(
        new ProductionInbox({
          scope,
          store: wrap ? wrap(store) : store,
          payloads,
          protector: adapters.payloadProtector,
          clock: { now: () => clock.value },
        }),
      );
    const worker = (
      inbox: ProductionInbox,
      delivery: InboxDelivery,
      extra: Partial<ConstructorParameters<typeof ProductionInboxWorker>[0]> = {},
    ) =>
      new ProductionInboxWorker({
        scope,
        inbox,
        store,
        payloads,
        protector: adapters.payloadProtector,
        clock: { now: () => clock.value },
        delivery,
        ...extra,
      });
    const rows = () => {
      const handle = openQualifiedDatabase(file);
      try {
        return handle
          .prepare(
            `SELECT source_ref AS ref, status, outcome, attempts, failures,
               not_before AS notBefore, run_id AS runId, reason_code AS reasonCode
             FROM inbox_events ORDER BY created_at, rowid`,
          )
          .all() as {
          ref: string;
          status: string;
          outcome: string | null;
          attempts: number;
          failures: number;
          notBefore: string | null;
          runId: string | null;
          reasonCode: string | null;
        }[];
      } finally {
        handle.close();
      }
    };
    const tables = () => {
      const handle = openQualifiedDatabase(file);
      try {
        return (
          handle
            .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'index')")
            .all() as {
            name: string;
          }[]
        ).map((row) => row.name);
      } finally {
        handle.close();
      }
    };
    return {
      clock,
      store,
      payloads,
      protector: adapters.payloadProtector,
      register,
      make,
      worker,
      rows,
      tables,
      file,
    };
  }

  const mail = (ref: string, extra: Record<string, unknown> = {}) => ({
    sourceKind: "email",
    sourceRef: ref,
    sourceVersion: "1",
    summary: `邮件 ${ref} 的简要`,
    ...extra,
  });
  const said = (ref: string) => ({
    sourceKind: "owner_message",
    sourceRef: ref,
    sourceVersion: "1",
    summary: `主人说 ${ref}`,
  });

  function recorder(answer: (call: number) => InboxDeliveryResult = () => handled) {
    const calls: Delivered[] = [];
    const delivery: InboxDelivery = {
      deliver: async ({ threadId, fromOwner, events }) => {
        calls.push({
          threadId,
          fromOwner,
          refs: events.map((event) => event.entry.sourceRef),
          summaries: events.map((event) => event.summary),
          external: events.map((event) => event.entry.externalContent),
        });
        return answer(calls.length);
      },
    };
    return { calls, delivery };
  }
  const handled: InboxDeliveryResult = {
    status: "handled",
    outcome: "silent",
    reasonCode: "nothing_new",
    runId: "run-1",
  };

  it("renames the old table, drops the daily counter, its declined table and the settings table", async () => {
    const { tables } = await fixture();
    const names = tables();
    expect(names).toEqual(expect.arrayContaining(["inbox_events", "inbox_events_queue"]));
    for (const gone of [
      "think_inbox",
      "think_inbox_declined",
      "think_inbox_queue",
      "think_inbox_day",
      "think_settings",
      "inbox_settings",
    ])
      expect(names).not.toContain(gone);
  });

  it("no longer reads or changes stored inbox settings, which now live in the instance configuration", async () => {
    const { make, file } = await fixture();
    await make().submit(mail("waiting"));
    const handle = openQualifiedDatabase(file);
    try {
      const operations = callByName(
        new SqliteInboxOperations(
          handle,
          (code: string, message: string): never => {
            throw Object.assign(new Error(message), { code });
          },
          () => undefined,
        ),
      );
      expect(operations.execute("inbox.usage", scope)).toMatchObject({ queued: 1 });
      expect(() => operations.execute("inbox.readSettings", scope)).toThrow(
        expect.objectContaining({ code: "PORT_INVALID_OPERATION" }),
      );
      expect(() =>
        operations.execute("inbox.changeSettings", {
          ...scope,
          expectedRevision: 0,
          overrides: { eventsPerRun: 3 },
          now: START,
        }),
      ).toThrow(expect.objectContaining({ code: "PORT_INVALID_OPERATION" }));
    } finally {
      handle.close();
    }
  });

  it("keeps one row when the same email is read twice and never turns anything away", async () => {
    const { make, rows } = await fixture();
    const inbox = make();
    const first = await inbox.submit(mail("mail-1"));
    const again = await inbox.submit(mail("mail-1"));
    expect(first).toMatchObject({ accepted: true, duplicate: false });
    expect(again).toMatchObject({ accepted: true, duplicate: true });
    for (let index = 0; index < 120; index += 1) await inbox.submit(mail(`bulk-${index}`));
    expect(rows()).toHaveLength(121);
    expect(rows().every((row) => row.status === "queued")).toBe(true);
  });

  it("refuses an owner source marked as outside content and unregistered sources", async () => {
    const { make } = await fixture();
    const inbox = make();
    expect(await inbox.submit({ ...said("m"), externalContent: true })).toEqual({
      accepted: false,
      reason: "INBOX_OWNER_SOURCE_CANNOT_BE_OUTSIDE",
    });
    expect(await inbox.submit({ ...mail("m"), sourceKind: "calendar" })).toEqual({
      accepted: false,
      reason: "INBOX_SOURCE_UNREGISTERED",
    });
    expect(() =>
      inbox.sources.register({
        kind: "weird",
        describe: "x",
        externalContent: true,
        fromOwner: true,
        priority: 1,
      }),
    ).toThrow("cannot be both");
  });

  it("takes 20 of 25 waiting emails in one run and the other 5 in the next, none lost or repeated", async () => {
    const { make, worker, clock, rows } = await fixture();
    const inbox = make();
    for (let index = 0; index < 25; index += 1) {
      clock.value = new Date(Date.parse(START) + index * 1000).toISOString();
      await inbox.submit(mail(`m-${String(index).padStart(2, "0")}`));
    }
    const { calls, delivery } = recorder();
    const work = worker(inbox, delivery);
    const first = await work.claim();
    expect(first?.entries).toHaveLength(20);
    await work.handle(first as never);
    const second = await work.claim();
    expect(second?.entries).toHaveLength(5);
    await work.handle(second as never);
    expect(await work.claim()).toBeUndefined();
    const delivered = calls.flatMap((call) => call.refs);
    expect(delivered).toEqual(rows().map((row) => row.ref));
    expect(new Set(delivered).size).toBe(25);
    expect(calls[0]?.summaries[0]).toBe("邮件 m-00 的简要");
    expect(calls[0]?.external.every(Boolean)).toBe(true);
    expect(rows().every((row) => row.status === "done" && row.runId === "run-1")).toBe(true);
  });

  it("hands over only as many events per run as the instance configuration allows", async () => {
    const { store, payloads, protector, register, clock } = await fixture();
    const wired = productionInbox({
      configuration: {
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runPolicy: { inbox: { eventsPerRun: 3 } },
      } as never,
      repository: { inbox: () => store },
      payloads,
      protector,
      clock: () => clock.value,
      delivery: recorder().delivery,
    });
    register(wired.inbox);
    for (let index = 0; index < 4; index += 1) await wired.inbox.submit(mail(`m-${index}`));
    const claim = await wired.worker?.claim();
    expect(claim?.entries).toHaveLength(3);
  });

  it("[I-261224-2kai] writes which database error stopped a look, not only that one did", async () => {
    const { store, payloads, protector, clock } = await fixture();
    const events: Record<string, string>[] = [];
    const wired = productionInbox({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID } as never,
      repository: {
        inbox: () =>
          ({
            ...store,
            claimBatch: async () => {
              throw new SqlitePersistenceError(
                "SQLITE_WORKER_OPERATION_FAILED",
                "database is locked",
                { workerCode: "SQLITE_BUSY_SNAPSHOT", operation: "inbox.claimBatch" },
              );
            },
          }) as never,
      },
      payloads,
      protector,
      clock: () => clock.value,
      delivery: recorder().delivery,
      onDiagnostic: (event) => events.push(event),
    });
    wired.loop?.start();
    await expect.poll(() => events).not.toHaveLength(0);
    await wired.loop?.stop();
    expect(events[0]).toEqual({
      event: "inbox.loop_failed",
      error: "SqlitePersistenceError",
      code: "SQLITE_BUSY_SNAPSHOT",
      operation: "inbox.claimBatch",
    });
  });

  it("never mixes the owner's messages with outside events, and takes the owner's first", async () => {
    const { make, worker, clock } = await fixture();
    const inbox = make();
    await inbox.submit(mail("mail-early"));
    clock.value = "2026-11-24T00:00:05.000Z";
    await inbox.submit(said("hello"));
    await inbox.submit(said("again"));
    const { calls, delivery } = recorder();
    const work = worker(inbox, delivery);
    await work.handle((await work.claim()) as never);
    await work.handle((await work.claim()) as never);
    expect(calls).toEqual([
      expect.objectContaining({ fromOwner: true, refs: ["hello", "again"] }),
      expect.objectContaining({ fromOwner: false, refs: ["mail-early"] }),
    ]);
  });

  it("runs one batch per conversation at a time but lets another conversation go ahead", async () => {
    const { make, worker } = await fixture();
    const inbox = make();
    await inbox.submit(mail("a-1", { threadId: "thread-a" }));
    await inbox.submit(mail("b-1", { threadId: "thread-b" }));
    const work = worker(inbox, recorder().delivery);
    const first = await work.claim();
    await inbox.submit(mail("a-2", { threadId: "thread-a" }));
    const second = await work.claim();
    expect(first?.threadId).toBe("thread-a");
    expect(second?.threadId).toBe("thread-b");
    expect(await work.claim()).toBeUndefined();
    await work.handle(first as never);
    const third = await work.claim();
    expect(third?.entries.map((entry) => entry.sourceRef)).toEqual(["a-2"]);
  });

  it("puts events back on a failed run after a wait, gives up after the attempts run out, and yields without spending one", async () => {
    const { make, worker, rows, clock } = await fixture();
    const inbox = make();
    await inbox.submit(mail("a"));
    const retry = recorder(() => ({ status: "retry", reasonCode: "run_failed" }));
    const failing = worker(inbox, retry.delivery, { maxAttempts: 2 });
    await failing.handle((await failing.claim()) as never);
    expect(rows()[0]).toMatchObject({ status: "queued", attempts: 1, failures: 1 });
    const retryAt = Date.parse(rows()[0]?.notBefore ?? "");
    expect(retryAt - Date.parse(clock.value)).toBeGreaterThanOrEqual(60_000);
    expect(retryAt - Date.parse(clock.value)).toBeLessThanOrEqual(72_000);
    expect(await failing.claim()).toBeUndefined();
    clock.value = new Date(retryAt).toISOString();
    await failing.handle((await failing.claim()) as never);
    expect(rows()[0]).toMatchObject({ status: "failed", attempts: 2, failures: 2 });

    await inbox.submit(mail("b"));
    const yielding = worker(inbox, recorder(() => ({ status: "yield" })).delivery);
    await yielding.handle((await yielding.claim()) as never);
    await yielding.handle((await yielding.claim()) as never);
    expect(rows()[1]).toMatchObject({ ref: "b", status: "queued", attempts: 2, failures: 0 });
  });

  it("treats a throwing delivery as a failed run and an unregistered source as failed", async () => {
    const { make, worker, rows, store, payloads, protector, clock } = await fixture();
    const inbox = make();
    await inbox.submit(mail("a"));
    const work = worker(
      inbox,
      {
        deliver: async () => {
          throw new Error("model down");
        },
      },
      { maxAttempts: 3 },
    );
    expect(await work.handle((await work.claim()) as never)).toMatchObject({ result: "retry" });
    expect(rows()[0]).toMatchObject({ status: "queued", attempts: 1, failures: 1 });
    clock.value = rows()[0]?.notBefore ?? clock.value;
    const ownerOnly = new ProductionInbox({
      scope,
      store,
      payloads,
      protector,
      clock: { now: () => clock.value },
    });
    const { calls, delivery } = recorder();
    const lonely = worker(ownerOnly, delivery);
    expect(await lonely.handle((await lonely.claim()) as never)).toMatchObject({
      result: "failed",
    });
    expect(calls).toHaveLength(0);
    expect(rows()[0]).toMatchObject({ status: "failed" });
  });

  it("[I-261212-hijf] an event whose stored words are gone is read from its source again, one the source no longer has is closed, and one that cannot be read now is tried again", async () => {
    const { make, worker, rows, file } = await fixture();
    const inbox = make();
    const reread: Record<string, InboxReread> = {
      still: { kind: "found", summary: "重新取来的信" },
      deleted: { kind: "gone" },
      offline: { kind: "unreadable" },
    };
    const asked: string[] = [];
    inbox.sources.register({
      kind: "mail",
      describe: "新邮件",
      externalContent: true,
      fromOwner: false,
      priority: 5,
      reread: async (sourceRef) => {
        asked.push(sourceRef);
        return reread[sourceRef] ?? { kind: "gone" };
      },
    });
    for (const ref of ["still", "deleted", "offline", "kept"])
      await inbox.submit(mail(ref, { sourceKind: "mail" }));
    await inbox.submit(mail("no-source"));
    const handle = openQualifiedDatabase(file);
    handle.exec("UPDATE inbox_events SET summary_ref = NULL WHERE source_ref <> 'kept'");
    handle.close();
    const { calls, delivery } = recorder();
    const work = worker(inbox, delivery);
    await work.handle((await work.claim()) as never);
    expect(asked.sort()).toEqual(["deleted", "offline", "still"]);
    expect(calls.map(({ summaries }) => [...summaries].sort())).toEqual([
      ["重新取来的信", "邮件 kept 的简要"].sort(),
    ]);
    expect(
      Object.fromEntries(rows().map((row) => [row.ref, [row.status, row.reasonCode]])),
    ).toEqual({
      still: ["done", "nothing_new"],
      kept: ["done", "nothing_new"],
      deleted: ["done", "source_gone"],
      offline: ["queued", null],
      "no-source": ["failed", "summary_missing"],
    });
    expect(rows().find(({ ref }) => ref === "offline")).toMatchObject({ failures: 1 });
  });

  it("[ADR-0369] keeps an event this process is still working on, however long it takes, and still takes back one whose process died", async () => {
    const { register, store, payloads, protector, worker, clock, rows } = await fixture();
    const inbox = register(
      new ProductionInbox({
        scope,
        store,
        payloads,
        protector,
        clock: { now: () => clock.value },
        limits: { stalledAfterMinutes: 1 },
      }),
    );
    await inbox.submit(mail("slow", { threadId: "thread-a" }));
    await inbox.submit(mail("lost", { threadId: "thread-b" }));
    let finish = () => {};
    const working = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const work = worker(inbox, {
      deliver: async () => {
        await working;
        return { status: "handled", outcome: "silent", reasonCode: "kept_silent", runId: null };
      },
    });
    const slow = await work.claim();
    expect(slow?.entries.map((entry) => entry.sourceRef)).toEqual(["slow"]);
    const handled = work.handle(slow as never);
    expect((await work.claim())?.entries.map((entry) => entry.sourceRef)).toEqual(["lost"]);
    clock.value = "2026-11-24T05:00:00.000Z";
    expect((await work.claim())?.entries.map((entry) => entry.sourceRef)).toEqual(["lost"]);
    expect(rows()).toMatchObject([
      { ref: "slow", status: "running", attempts: 1, failures: 0 },
      { ref: "lost", status: "running", attempts: 2, failures: 1 },
    ]);
    finish();
    expect(await handled).toMatchObject({ status: "done", result: "handled" });
    expect(rows()[0]).toMatchObject({ status: "done", attempts: 1, failures: 0 });
  });

  it("[ADR-0369] hands an interrupted run's events back together, first and without newer ones, so they stay with that run", async () => {
    const { make, worker, clock, rows } = await fixture();
    const inbox = make();
    await inbox.submit(mail("one", { threadId: "thread-a" }));
    await inbox.submit(mail("two", { threadId: "thread-a" }));
    const service = new AbortController();
    const stuck: InboxDelivery = {
      deliver: async ({ noteRun, signal }) => {
        await noteRun("run:inbox:first");
        await new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        );
        throw new Error("unreachable");
      },
    };
    const old = worker(inbox, stuck);
    const handled = old.handle((await old.claim()) as never, service.signal);
    await expect
      .poll(() => rows().map((row) => row.runId))
      .toEqual(["run:inbox:first", "run:inbox:first"]);
    service.abort();
    expect(await handled).toMatchObject({ status: "aborted" });
    clock.value = "2026-11-24T00:00:01.000Z";
    await inbox.submit(mail("three", { threadId: "thread-a" }));
    const next = worker(inbox, recorder().delivery);
    const claim = await next.claim();
    expect(claim?.entries.map((entry) => [entry.sourceRef, entry.runId])).toEqual([
      ["one", "run:inbox:first"],
      ["two", "run:inbox:first"],
    ]);
    expect(rows().map((row) => row.failures)).toEqual([0, 0, 0]);
  });

  it("[ADR-0369] stays with the run it started when something else goes wrong while waiting for it", async () => {
    const { make, worker, rows } = await fixture();
    const inbox = make();
    await inbox.submit(mail("hiccup"));
    const work = worker(inbox, {
      deliver: async ({ noteRun }) => {
        await noteRun("run:inbox:first");
        throw new Error("the store hiccuped");
      },
    });
    expect(await work.handle((await work.claim()) as never)).toMatchObject({ result: "retry" });
    expect(rows()[0]).toMatchObject({ status: "queued", runId: "run:inbox:first", failures: 1 });
  });

  it("REVERSE: an event whose run failed forgets that run, so its next try starts a new one", async () => {
    const { make, worker, rows } = await fixture();
    const inbox = make();
    await inbox.submit(mail("again"));
    const work = worker(inbox, {
      deliver: async ({ noteRun }) => {
        await noteRun("run:inbox:first");
        return { status: "retry", reasonCode: "run_failed" };
      },
    });
    expect(await work.handle((await work.claim()) as never)).toMatchObject({ result: "retry" });
    expect(rows()[0]).toMatchObject({ status: "queued", runId: null, failures: 1 });
  });

  it("records a handled run whose result the store refuses as done, and never delivers it again", async () => {
    const { make, worker, rows } = await fixture();
    const inbox = make();
    await inbox.submit(mail("odd"));
    const { calls, delivery } = recorder(() => ({
      status: "handled",
      outcome: "Not A Code",
      reasonCode: "",
      runId: "",
    }));
    const work = worker(inbox, delivery);
    expect(await work.handle((await work.claim()) as never)).toMatchObject({
      status: "done",
      result: "handled",
    });
    expect(rows()[0]).toMatchObject({
      status: "done",
      outcome: null,
      reasonCode: "result_invalid",
      runId: null,
    });
    expect(await work.claim()).toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it("keeps the delivered outcome when recording it fails once, and never delivers it again", async () => {
    const { make, worker, rows, store } = await fixture();
    const inbox = make();
    await inbox.submit(mail("busy"));
    const handled = { outcome: "replied", reasonCode: "answered", runId: "run-busy" };
    const { calls, delivery } = recorder(() => ({ status: "handled", ...handled }));
    let locked = true;
    const finish: typeof store.finish = async (input) => {
      if (!locked) return store.finish(input);
      locked = false;
      throw new Error("database is locked");
    };
    const failures: unknown[] = [];
    const onFailure = (_entryId: string, error: unknown) => failures.push(error);
    const work = worker(inbox, delivery, { store: { ...store, finish }, onFailure });
    expect(await work.handle((await work.claim()) as never)).toMatchObject({ result: "handled" });
    expect(rows()[0]).toMatchObject({ status: "done", ...handled });
    expect(failures).toHaveLength(1);
    expect(await work.claim()).toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it("wakes the worker as soon as something is written, without waiting for the idle check", async () => {
    const { store, payloads, protector, register, clock } = await fixture();
    let resolveDelivered: (refs: readonly string[]) => void = () => undefined;
    const delivered = new Promise<readonly string[]>((resolve) => {
      resolveDelivered = resolve;
    });
    const wired = productionInbox({
      configuration: {
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runPolicy: { inbox: { idleSeconds: 86_400 } },
      } as never,
      repository: { inbox: () => store },
      payloads,
      protector,
      clock: () => clock.value,
      delivery: {
        deliver: async ({ events }) => {
          resolveDelivered(events.map((event) => event.entry.sourceRef));
          return handled;
        },
      },
    });
    register(wired.inbox);
    wired.loop?.start();
    try {
      await wired.inbox.submit(mail("woken"));
      expect(await delivered).toEqual(["woken"]);
    } finally {
      await wired.loop?.stop();
    }
  });

  it("hands each conversation over once per check and still reaches the one behind a yielded batch", async () => {
    const handled: (string | null)[] = [];
    const queue = [
      { threadId: "busy", fromOwner: false, entries: [] },
      { threadId: "behind", fromOwner: false, entries: [] },
    ];
    const loop = new InboxLoop({
      worker: {
        claim: async (skip = []) =>
          queue.find(
            (batch) =>
              handled.length < 10 &&
              !skip.some(
                (seen) => seen.threadId === batch.threadId && seen.fromOwner === batch.fromOwner,
              ),
          ),
        handle: async (claim) => {
          handled.push(claim.threadId);
          return { status: "done", entryIds: [], result: "yield" };
        },
      },
      intervalMs: 86_400_000,
      onFailure: () => undefined,
    });
    loop.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await loop.stop();
    expect(handled).toEqual(["busy", "behind"]);
  });

  it("[ADR-0395] looks again as soon as something may make way, not at the next regular check", async () => {
    let looked = 0;
    let lookAgainInMs: number | null = null;
    let done: () => void = () => undefined;
    const third = new Promise<void>((resolve) => {
      done = resolve;
    });
    const loop = new InboxLoop({
      worker: {
        get lookAgainInMs() {
          return lookAgainInMs;
        },
        lookAgain: async () => undefined,
        claim: async () => {
          looked += 1;
          lookAgainInMs = looked < 3 ? 5 : null;
          if (looked === 3) done();
          return undefined;
        },
        handle: async () => ({ status: "done", entryIds: [], result: "handled" }),
      },
      intervalMs: 86_400_000,
      onFailure: () => undefined,
    });
    loop.start();
    await third;
    await new Promise((resolve) => setTimeout(resolve, 50));
    await loop.stop();
    expect(looked).toBe(3);
  });

  it("hands messages over while a finished project is still being settled, and settles once more if asked meanwhile", async () => {
    const { make, worker } = await fixture();
    const inbox = make();
    let settled = 0;
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const work = worker(inbox, {
      deliver: async () => ({ status: "handled", outcome: "ok", reasonCode: "ok", runId: null }),
      settleProjects: async () => {
        settled += 1;
        if (settled === 1) await slow;
      },
    });
    await inbox.submit(mail("while-settling", { threadId: "thread-a" }));
    expect((await work.claim())?.entries.map((entry) => entry.sourceRef)).toEqual([
      "while-settling",
    ]);
    expect(await work.claim()).toBeUndefined();
    expect(settled).toBe(1);
    release();
    await vi.waitFor(() => expect(settled).toBe(2));
    await work.finishSettling();
    expect(settled).toBe(2);
  });

  it("REVERSE: stopping waits for the project being settled, and a failed settling is reported", async () => {
    const { make, worker } = await fixture();
    const failures: unknown[] = [];
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const loop = new InboxLoop({
      worker: worker(
        make(),
        {
          deliver: async () => ({
            status: "handled",
            outcome: "ok",
            reasonCode: "ok",
            runId: null,
          }),
          settleProjects: async () => {
            await slow;
            throw new Error("computer away");
          },
        },
        { onFailure: (_entryId, error) => failures.push(error) },
      ),
      intervalMs: 86_400_000,
      onFailure: () => undefined,
    });
    loop.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    let stopped = false;
    const stopping = loop.stop().then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(failures).toEqual([new Error("computer away")]);
  });

  it("skips the conversations it is told to when taking the next batch", async () => {
    const { make, worker } = await fixture();
    const inbox = make();
    await inbox.submit(mail("first", { threadId: "thread-a" }));
    await inbox.submit(mail("second", { threadId: "thread-b" }));
    const work = worker(inbox, recorder().delivery);
    const claim = await work.claim([{ threadId: "thread-a", fromOwner: false }]);
    expect(claim?.entries.map((entry) => entry.sourceRef)).toEqual(["second"]);
    expect(await work.claim([{ threadId: "thread-a", fromOwner: false }])).toBeUndefined();
    expect((await work.claim())?.entries.map((entry) => entry.sourceRef)).toEqual(["first"]);
  });

  it("keeps the loop alive when a claim throws and reports it", async () => {
    const failures: unknown[] = [];
    let calls = 0;
    let resolveSecond: () => void = () => undefined;
    const second = new Promise<void>((resolve) => {
      resolveSecond = resolve;
    });
    const loop = new InboxLoop({
      worker: {
        claim: async () => {
          calls += 1;
          if (calls === 1) throw new Error("boom");
          resolveSecond();
          return undefined;
        },
        handle: async () => ({ status: "done", entryIds: [], result: "handled" }),
      },
      intervalMs: 1,
      onFailure: (error) => {
        failures.push(error);
        throw new Error("diagnostic output closed");
      },
    });
    loop.start();
    await second;
    await loop.stop();
    expect(failures).toHaveLength(1);
  });

  it("[I-261224-2kai] looks again within seconds after a failed look, not at the next regular check, and waits longer each time it keeps failing", async () => {
    vi.useFakeTimers();
    try {
      const failing = [true, true, false, true, false];
      const looked: number[] = [];
      const loop = new InboxLoop({
        worker: {
          claim: async () => {
            looked.push(Date.now());
            if (failing[looked.length - 1]) throw new Error("database is locked");
            return undefined;
          },
          handle: async () => ({ status: "done", entryIds: [], result: "handled" }),
        },
        intervalMs: 60_000,
        onFailure: () => undefined,
      });
      loop.start();
      await vi.advanceTimersByTimeAsync(120_000);
      await loop.stop();
      const waited = looked.slice(1, 5).map((at, index) => at - (looked[index] ?? 0));
      expect(waited).toHaveLength(4);
      expect(waited[0]).toBeLessThanOrEqual(1_200);
      expect(waited[1]).toBeGreaterThanOrEqual(2_000);
      expect(waited[1]).toBeLessThanOrEqual(2_400);
      expect(waited[2]).toBe(60_000);
      expect(waited[3]).toBeLessThanOrEqual(1_200);
    } finally {
      vi.useRealTimers();
    }
  });
});
