import { rm } from "node:fs/promises";
import path from "node:path";
import {
  DurableMemoryService,
  fixedTimeZone,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import { gatewayV2MessageSchema } from "@himawari-agent/gateway-contracts";
import { type Embedder, HybridMemoryProvider } from "@himawari-agent/memory-engine";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { expect, it } from "vitest";
import {
  ActionEntryDescriber,
  runAskReader,
} from "../../apps/agent-service/src/action-entry-details.js";
import { actionThingReaders } from "../../apps/agent-service/src/action-things.js";
import { ActionUndoService, actionUndoHandlers } from "../../apps/agent-service/src/action-undo.js";
import { undoEntryId } from "../../apps/agent-service/src/action-undo-id.js";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.js";
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.js";
import {
  ownerActionHold,
  ProductionActionControl,
  ProductionActionTryUndo,
} from "../../apps/agent-service/src/production-action-control.js";
import { ProductionInbox } from "../../apps/agent-service/src/production-inbox.js";
import {
  ProductionMemoryWriter,
  ProductionMemoryWriteTools,
} from "../../apps/agent-service/src/production-memory-write.js";
import {
  ProductionOwnerRuleTools,
  ProductionOwnerRuleWriter,
} from "../../apps/agent-service/src/production-owner-rules.js";
import {
  ProductionReminderTools,
  ProductionReminderWriter,
} from "../../apps/agent-service/src/production-reminder-writer.js";
import {
  ProductionRuntimeTools,
  recordedToolOutput,
} from "../../apps/agent-service/src/production-runtime-tools.js";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.js";
import { runtimeToolFixture } from "../../apps/agent-service/test/runtime-tools.fixture.js";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_AUTHORITY,
  T1,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

const THREAD_ID = "thread-capability-invocation";
const TRIGGER_PAYLOAD = "payload-capability-invocation-trigger";
const OWNER_SAID = "我下个月搬到东京，记一下。扣款邮件以后必须通知我";
const DEADLINE = new Date(Date.parse(T1) + 600_000).toISOString();
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };

const embedder: Embedder = {
  model: "fixture-embedding",
  dimensions: 2,
  embedQuery: async () => new Float32Array([1, 0]),
  embedDocument: async () => new Float32Array([1, 0]),
};

async function setup() {
  const resource = await openRepository();
  const { repository } = resource;
  const protector = createReferenceAdapterSet().payloadProtector;
  const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
  const said = await protector.protect({
    ...scope,
    ref: TRIGGER_PAYLOAD as never,
    contentType: "text/plain",
    dataClassification: "private",
    plaintext: new TextEncoder().encode(OWNER_SAID),
    createdAt: T1,
  });
  const database = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
  database
    .prepare(
      `UPDATE payloads SET ciphertext = ?, encryption_algorithm = ?, key_ref = ?,
        content_digest = ?, content_type = 'text/plain' WHERE ref = ?`,
    )
    .run(
      Buffer.from(said.ciphertext),
      said.encryption.algorithm,
      said.encryption.keyRef,
      said.contentDigest,
      TRIGGER_PAYLOAD,
    );
  database
    .prepare(
      `INSERT INTO thread_messages (
        id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
        classification, committed_at, run_id, message_status
      ) VALUES ('fixture-source', ?, ?, ?, 0, 1, 'owner', ?, 'private', ?, ?, 'committed')`,
    )
    .run(OWNER_ID, AGENT_ID, THREAD_ID, TRIGGER_PAYLOAD, T1, RUN_ID);
  database.prepare("UPDATE threads SET message_watermark = 1 WHERE id = ?").run(THREAD_ID);
  database.close();

  let now = T1;
  const clock = { now: () => now };
  const advance = (milliseconds: number) => {
    now = new Date(Date.parse(now) + milliseconds).toISOString();
  };
  const read = async (ref: string) => {
    const payload = await payloads.get(ref as never);
    return payload
      ? new TextDecoder().decode(await protector.unprotect({ ...scope, payload }))
      : "";
  };
  const memory = new DurableMemoryService({
    state: repository.productMemoryState(),
    jobs: repository.memoryProjectionJobs(),
    provider: new HybridMemoryProvider({
      index: repository.memoryIndex(),
      embedder,
      embeddableClassifications: ["public", "private", "sensitive"],
      minimumSimilarity: 0.3,
      now: clock.now,
    }),
    content: { readText: read },
    workerId: "action-undo-worker",
    now: clock.now,
  });
  const limits = { maximumCharacters: 300, maximumWritesPerRun: 20 };
  const memoryWriter = new ProductionMemoryWriter({
    configuration: scope,
    memory,
    state: repository.productMemoryState(),
    book: repository.memoryBook(),
    threads: repository.threadRepository(),
    payloads,
    protector,
    clock,
    limits,
  });
  const reminderWriter = new ProductionReminderWriter({
    configuration: scope,
    memory,
    state: repository.productMemoryState(),
    book: repository.memoryBook(),
    reminders: repository.memoryReminders(),
    payloads,
    protector,
    clock,
    timeZone: fixedTimeZone("Asia/Tokyo"),
  });
  const ruleWriter = new ProductionOwnerRuleWriter({
    configuration: scope,
    rules: repository.ownerRules(),
    reviews: repository.ruleReviews(),
    memory,
    memories: repository.productMemoryState(),
    book: repository.memoryBook(),
    threads: repository.threadRepository(),
    payloads,
    protector,
    clock,
  });
  const f = runtimeToolFixture();
  const registry = productionToolActionRegistry();
  const source = repository.runExecutionSource(OWNER_ID, AGENT_ID);
  const externalContent = new ContextExternalContent({
    configuration: scope,
    state: repository,
    source,
    authority: () => SERVICE_AUTHORITY.lease,
    clock,
  });
  let sequence = 0;
  const ownerScope = new OwnerScopeAuthorization({
    externalContent,
    configuration: scope,
    store: repository.authorizationStore(),
    audit: repository.auditLedger(),
    state: repository,
    authority: () => SERVICE_AUTHORITY.lease,
    source,
    installedCapabilities: { inspect: async () => undefined },
    registry,
    ledger: repository.actionLedger(),
    clock,
    ids: { next: (prefix: string) => `${prefix}:undo:${++sequence}` },
    intentLifetimeMs: 600_000,
  });
  const tools = new ProductionRuntimeTools({
    ...f.options,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    assertRunActive: async () => undefined,
    reminders: new ProductionReminderTools({
      writer: reminderWriter,
      timeZone: fixedTimeZone("Asia/Tokyo"),
      runSources: repository.runExecutionSource(OWNER_ID, AGENT_ID),
    }),
    memoryWrite: { tools: new ProductionMemoryWriteTools({ writer: memoryWriter }), limits },
    ownerRules: new ProductionOwnerRuleTools(ruleWriter),
    ownerScope,
    ledger: repository.actionLedger(),
    externalContent,
    toolActions: registry,
    clock,
  });
  await tools.listAuthorized(RUN_ID);
  const ledger = repository.actionLedger();
  const recordedOutput = (runId: string, toolCallId: string) =>
    recordedToolOutput({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      artifacts: f.options.artifacts,
      payloads: f.options.payloads,
      protector: f.options.protector,
    })(runId as RuntimeToolInvocation["runId"], toolCallId);
  const undo = new ActionUndoService({
    scope,
    ledger,
    handlers: actionUndoHandlers({
      memory: memoryWriter,
      reminders: reminderWriter,
      rules: ruleWriter,
    }),
    output: recordedOutput,
    clock,
  });
  const run = async (capabilityRef: string, toolCallId: string, args: Record<string, unknown>) => {
    const result = await tools.execute({
      runId: RUN_ID,
      toolCallId,
      capabilityRef,
      capabilityHandleRef: null,
      arguments: args as RuntimeToolInvocation["arguments"],
      dataClassification: "private",
      executionDeadlineAt: DEADLINE,
      context: {
        threadId: THREAD_ID,
        executionLease: {
          deploymentId: "deployment-capability-invocation",
          authorityEpoch: 1,
          fencingToken: 1,
        },
      },
    } as unknown as RuntimeToolInvocation);
    expect(result, result.modelContent).toMatchObject({ outcome: "succeeded" });
    const entry = (await ledger.list({ ...scope, limit: 50 })).find(
      (item) => item.toolCallId === toolCallId,
    );
    if (!entry) throw new Error(`no ledger entry for ${toolCallId}`);
    return { result: JSON.parse(result.modelContent) as Record<string, unknown>, entry };
  };
  const state = repository.productMemoryState();
  const textOf = async (number: number) => {
    const id = await state.byNumber({ ...scope, number });
    const record = id ? await state.read(id) : undefined;
    return record ? read(record.contentRef) : undefined;
  };
  const inbox = new ProductionInbox({
    scope,
    store: repository.inbox(),
    payloads,
    protector,
    clock,
  });
  const tryUndo = new ProductionActionTryUndo();
  tryUndo.registerSource(inbox.sources);
  tryUndo.attach(inbox);
  const control = new ProductionActionControl({
    scope,
    ledger,
    undo,
    tryUndo,
    hold: ownerActionHold({
      state: repository,
      configuration: scope,
      authority: () => SERVICE_AUTHORITY.lease,
      clock,
    }),
    threadTitle: async (threadId) => (threadId === THREAD_ID ? "搬家的事" : null),
    describer: () =>
      new ActionEntryDescriber({
        things: actionThingReaders({
          memory: memoryWriter,
          reminders: reminderWriter,
          rules: ruleWriter,
        }),
        output: recordedOutput,
        ask: runAskReader({ scope, sources: source, payloads, protector }),
        source: (runId) => source.read(runId as never),
        sourceLabel: (kind) => inbox.sources.get(kind)?.label,
        ruleSummary: async (ruleId) =>
          (await ruleWriter.list()).find((rule) => rule.ruleId === ruleId)?.summary ?? null,
      }),
    clock,
  });
  return {
    run,
    tools,
    textOf,
    undo,
    control,
    inbox: repository.inbox(),
    read,
    ledger,
    state,
    reminders: repository.memoryReminders(),
    reminderWriter,
    rules: repository.ownerRules(),
    ruleWriter,
    advance,
    clock,
    close: async () => {
      await repository.close();
      await rm(resource.stateRoot, { recursive: true, force: true });
    },
  };
}

it("[ADR-0322] undoing a saved memory puts it in the trash, writes the undo as its own entry pointing back, and a second tap does nothing more", async () => {
  const s = await setup();
  try {
    const { result, entry } = await s.run("memory.save", "call:save", {
      text: "2026年12月搬到东京",
      quote: "我下个月搬到东京",
      source: "owner_said",
    });
    expect(entry).toMatchObject({ tool: "memory_create", undo: "program", state: "done" });
    const memoryId = await s.state.byNumber({ ...scope, number: result["number"] as number });
    expect((await s.state.read(memoryId as never))?.status).toBe("active");
    s.advance(60_000);

    const first = await s.undo.undo(entry.id);
    expect(first).toMatchObject({
      kind: "settled",
      entry: {
        id: undoEntryId(entry.id),
        undoOf: entry.id,
        state: "done",
        errorCode: null,
        basis: "approved",
        tool: "memory_create",
        undo: "none",
      },
    });
    expect((await s.state.read(memoryId as never))?.status).toBe("trashed");
    expect(await s.ledger.get({ ...scope, id: entry.id })).toMatchObject({ state: "done" });

    const second = await s.undo.undo(entry.id);
    expect(second).toEqual(first);
    expect(
      (await s.ledger.list({ ...scope, limit: 50 })).filter(({ undoOf }) => undoOf === entry.id),
    ).toHaveLength(1);
  } finally {
    await s.close();
  }
});

it("[ADR-0322] undoing an updated memory puts the earlier wording back, unless it was changed again since", async () => {
  const s = await setup();
  try {
    const saved = await s.run("memory.save", "call:first", {
      text: "2026年12月搬到东京",
      quote: "我下个月搬到东京",
      source: "owner_said",
    });
    const number = saved.result["number"] as number;
    const update = await s.run("memory.update", "call:update", {
      number,
      text: "2027年1月搬到东京",
      quote: "我下个月搬到东京",
      source: "owner_said",
    });
    expect(await s.textOf(number)).toBe("2027年1月搬到东京");
    s.advance(1_000);
    expect(await s.undo.undo(update.entry.id)).toMatchObject({ entry: { state: "done" } });
    expect(await s.textOf(number)).toBe("2026年12月搬到东京");

    const again = await s.run("memory.update", "call:update-2", {
      number,
      text: "2027年2月搬到东京",
      quote: "我下个月搬到东京",
      source: "owner_said",
    });
    await s.run("memory.update", "call:update-3", {
      number,
      text: "2027年3月搬到东京",
      quote: "我下个月搬到东京",
      source: "owner_said",
    });
    expect(await s.undo.undo(again.entry.id)).toMatchObject({
      entry: { state: "not_done", errorCode: "UNDO_TARGET_CHANGED" },
    });
    expect(await s.textOf(number)).toBe("2027年3月搬到东京");
  } finally {
    await s.close();
  }
});

it("[ADR-0322] undoing a forgotten memory brings it back", async () => {
  const s = await setup();
  try {
    const saved = await s.run("memory.save", "call:keep", {
      text: "2026年12月搬到东京",
      quote: "我下个月搬到东京",
      source: "owner_said",
    });
    const number = saved.result["number"] as number;
    const { entry } = await s.run("memory.forget", "call:forget", { number });
    const memoryId = await s.state.byNumber({ ...scope, number });
    expect((await s.state.read(memoryId as never))?.status).toBe("trashed");

    expect(await s.undo.undo(entry.id)).toMatchObject({ entry: { state: "done" } });
    expect((await s.state.read(memoryId as never))?.status).toBe("active");
  } finally {
    await s.close();
  }
});

it("[ADR-0322] undoing a reminder takes it off, and undoing a cancelled reminder puts it back on the same time", async () => {
  const s = await setup();
  try {
    const set = await s.run("reminder.set", "call:remind", {
      text: "交周报",
      due: "2026-09-10T15:00",
    });
    const reminderId = set.result["reminderId"] as string;
    expect((await s.reminders.read(reminderId))?.status).toBe("scheduled");
    s.advance(1_000);
    expect(await s.undo.undo(set.entry.id)).toMatchObject({ entry: { state: "done" } });
    expect((await s.reminders.read(reminderId))?.status).toBe("cancelled");

    const other = await s.run("reminder.set", "call:remind-2", {
      text: "交月报",
      due: "2026-09-11T15:00",
    });
    const otherId = other.result["reminderId"] as string;
    const before = await s.reminders.read(otherId);
    s.advance(1_000);
    const cancel = await s.run("reminder.cancel", "call:cancel", { reminderId: otherId });
    expect((await s.reminders.read(otherId))?.status).toBe("cancelled");
    s.advance(1_000);
    expect(await s.undo.undo(cancel.entry.id)).toMatchObject({ entry: { state: "done" } });
    expect(await s.reminders.read(otherId)).toMatchObject({
      status: "scheduled",
      dueAt: before?.dueAt,
      remindAt: before?.remindAt,
    });
  } finally {
    await s.close();
  }
});

it("[ADR-0322] undo stops when the target was changed after Himawari did it, and leaves the owner's change alone", async () => {
  const s = await setup();
  try {
    const set = await s.run("reminder.set", "call:moved", {
      text: "交周报",
      due: "2026-09-10T15:00",
    });
    const reminderId = set.result["reminderId"] as string;
    s.advance(60_000);
    const current = await s.reminders.read(reminderId);
    const moved = await s.reminderWriter.moveSchedule({
      reminderId,
      expectedUpdatedAt: current?.updatedAt ?? "",
      dueAt: "2026-09-12T06:00:00.000Z",
      remindAt: "2026-09-12T06:00:00.000Z",
    });
    s.advance(1_000);

    expect(await s.undo.undo(set.entry.id)).toMatchObject({
      entry: { undoOf: set.entry.id, state: "not_done", errorCode: "UNDO_TARGET_CHANGED" },
    });
    expect(await s.reminders.read(reminderId)).toMatchObject({
      status: "scheduled",
      dueAt: moved.dueAt,
    });
  } finally {
    await s.close();
  }
});

it("[ADR-0322] only finished one-tap entries can be undone: unknown ids, undo entries and app actions are refused", async () => {
  const s = await setup();
  try {
    expect(await s.undo.undo("owner-scope:missing")).toEqual({ kind: "not_found" });
    const { entry } = await s.run("memory.save", "call:once", {
      text: "2026年12月搬到东京",
      quote: "我下个月搬到东京",
      source: "owner_said",
    });
    const undone = await s.undo.undo(entry.id);
    expect(undone.kind).toBe("settled");
    expect(await s.undo.undo(undoEntryId(entry.id))).toEqual({ kind: "not_found" });
    const app = await s.ledger.record({
      ...scope,
      id: "owner-scope:app",
      runId: RUN_ID,
      toolCallId: "call:app",
      step: null,
      threadId: THREAD_ID,
      tool: "app_action",
      capabilityRef: "app.action",
      detail: { zh: "用连接的应用做事", en: "Use a connected app", ja: "連携したアプリを使う" },
      title: null,
      preview: null,
      undo: "assisted",
      createdAt: T1,
      state: "started",
      basis: "approved",
      basisRef: null,
      holdUntil: null,
    });
    expect(await s.undo.undo(app.id)).toEqual({ kind: "not_undoable" });
    await s.ledger.settle({
      ...scope,
      runId: RUN_ID,
      toolCallId: "call:app",
      state: "done",
      errorCode: null,
      at: T1,
    });
    expect(await s.undo.undo(app.id)).toEqual({ kind: "not_undoable" });
  } finally {
    await s.close();
  }
});

const RULE = {
  quote: "扣款邮件以后必须通知我",
  inferred: false,
  standing: true,
  type: "mail_must_notify",
  summary: "扣款邮件一律提醒",
  params: { phrases: ["扣款"] },
};

it("[ADR-0322] undoing a new rule retires it, and undoing the revoke of a rule turns it back on", async () => {
  const s = await setup();
  try {
    const created = await s.run("rule.set", "call:rule", RULE);
    expect(created.result).toMatchObject({ status: "active" });
    expect(created.entry).toMatchObject({ tool: "rule_create", undo: "program", state: "done" });
    const ruleId = created.result["ruleId"] as string;
    s.advance(1_000);
    expect(await s.undo.undo(created.entry.id)).toMatchObject({
      entry: { undoOf: created.entry.id, state: "done", errorCode: null },
    });
    expect((await s.rules.read({ ...scope, ruleId }))?.status).toBe("retired");
    expect(await s.ruleWriter.list()).toEqual([]);

    const again = await s.run("rule.set", "call:rule-2", RULE);
    const second = again.result["ruleId"] as string;
    s.advance(1_000);
    const revoked = await s.run("rule.undo", "call:revoke", { ruleId: second });
    expect(revoked.entry).toMatchObject({ tool: "rule_revoke", undo: "program", state: "done" });
    expect(await s.ruleWriter.list()).toEqual([]);
    s.advance(1_000);
    expect(await s.undo.undo(revoked.entry.id)).toMatchObject({ entry: { state: "done" } });
    expect(await s.ruleWriter.list()).toMatchObject([
      { ruleId: second, status: "active", enforced: true },
    ]);
  } finally {
    await s.close();
  }
});

it("[ADR-0322] undoing a new rule stops when the owner changed the rule since, and reports a rule they already turned off as gone", async () => {
  const s = await setup();
  try {
    const created = await s.run("rule.set", "call:rule-changed", RULE);
    const ruleId = created.result["ruleId"] as string;
    s.advance(60_000);
    await s.ruleWriter.undo(ruleId);
    s.advance(1_000);
    expect(await s.undo.undo(created.entry.id)).toMatchObject({
      entry: { state: "not_done", errorCode: "UNDO_TARGET_GONE" },
    });

    const other = await s.run("rule.set", "call:rule-other", RULE);
    const otherId = other.result["ruleId"] as string;
    s.advance(60_000);
    await s.ruleWriter.undo(otherId);
    const retired = await s.rules.read({ ...scope, ruleId: otherId });
    s.advance(1_000);
    await s.rules.setStatus({
      ...scope,
      ruleId: otherId,
      status: "active",
      expectedRevision: retired?.revision ?? 0,
      reason: "owner_confirmed",
      now: new Date(Date.parse(T1) + 600_000).toISOString(),
    });
    const current = await s.rules.read({ ...scope, ruleId: otherId });
    expect(current?.status).toBe("active");
    expect(await s.undo.undo(other.entry.id)).toMatchObject({
      entry: { state: "not_done", errorCode: "UNDO_TARGET_CHANGED" },
    });
    expect(await s.rules.read({ ...scope, ruleId: otherId })).toEqual(current);
  } finally {
    await s.close();
  }
});

const ENVELOPE = {
  schemaVersion: "gateway.v2",
  correlationId: "correlation-actions",
  causationId: null,
  dataClassification: "private",
  risk: "low",
  authorizationRef: null,
  scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
  authority: {
    deploymentId: "deployment-capability-invocation",
    authorityEpoch: 1,
    fencingToken: 1,
  },
  actor: { actorType: "owner", actorId: OWNER_ID },
} as const;

const OWNER_COMMAND = {
  ...ENVELOPE,
  kind: "command",
  messageId: "message-actions",
  idempotencyKey: "device-actions",
} as const;

function actionsRead(threadId: string | null = null) {
  return {
    ...ENVELOPE,
    kind: "query",
    type: "actions.read",
    messageId: "message-actions-read",
    payload: { threadId, before: null },
  } as never;
}

it("[ADR-0398] the payments list holds what was paid and what may have been paid, and nothing else", async () => {
  const s = await setup();
  try {
    const { entry } = await s.run("memory.save", "call:payments-other", {
      text: "周日要买玩具",
      quote: "我下个月搬到东京",
      source: "owner_said",
    });
    const pay = async (name: string, state?: "done" | "unknown" | "not_done") => {
      const step = `browser:payment:${name}`;
      await s.ledger.record({
        ...scope,
        id: `action:${name}`,
        runId: entry.runId,
        toolCallId: `call:${name}`,
        step,
        threadId: entry.threadId,
        tool: "browser",
        capabilityRef: "browser",
        detail: entry.detail,
        title: `付给 豆の店 ${name}`,
        preview: null,
        undo: "none",
        createdAt: s.clock.now(),
        state: "started",
        basis: "approved",
        basisRef: null,
        holdUntil: null,
      });
      s.advance(1_000);
      if (state)
        await s.ledger.settle({
          ...scope,
          runId: entry.runId,
          toolCallId: `call:${name}`,
          step,
          state,
          errorCode: state === "done" ? null : "BROWSER_PAYMENT_UNCONFIRMED",
          at: s.clock.now(),
        });
    };
    await pay("first", "done");
    await pay("refused", "not_done");
    await pay("silent", "unknown");
    await pay("underway");
    const read = async (payload: { readonly only?: "payments" }) => {
      const query = {
        ...(actionsRead(null) as object),
        payload: { threadId: null, before: null, ...payload },
      };
      expect(() => gatewayV2MessageSchema.parse(query)).not.toThrow();
      const { payload: found } = (await s.control.query(query as never)) as unknown as {
        payload: {
          entries: {
            title: string | null;
            state: string;
            thing: { text: { zh: string } } | null;
          }[];
        };
      };
      return found.entries;
    };
    const titles = async (payload: { readonly only?: "payments" }) =>
      (await read(payload)).map(({ title }) => title);
    expect(await titles({ only: "payments" })).toEqual(["付给 豆の店 silent", "付给 豆の店 first"]);
    expect(await titles({})).toContain(entry.title);
    await s.ledger.confirm({
      ...scope,
      runId: entry.runId,
      toolCallId: "call:silent",
      step: "browser:payment:silent",
      state: "done",
      title: "付好了：豆の店 ¥3,480",
      preview: "订单号：M-20261201\n取消：发货前能取消",
      at: s.clock.now(),
    });
    const [confirmed] = await read({ only: "payments" });
    expect(confirmed?.state).toBe("done");
    expect(confirmed?.thing?.text.zh.split("\n")).toEqual([
      "付好了：豆の店 ¥3,480",
      "订单号：M-20261201",
      "取消：发货前能取消",
    ]);
  } finally {
    await s.close();
  }
});

async function entriesOf(s: Awaited<ReturnType<typeof setup>>, threadId: string | null = null) {
  const snapshot = (await s.control.query(actionsRead(threadId))) as unknown as {
    payload: {
      entries: {
        entryId: string;
        undo: string;
        state: string;
        title: string | null;
        runId: string;
      }[];
      holdSeconds: number;
    };
  };
  expect(() => gatewayV2MessageSchema.parse(snapshot)).not.toThrow();
  return snapshot.payload;
}

it("[ADR-0322] the list of what Himawari did shows each entry once with whether it can be undone, and a tap undoes it", async () => {
  const s = await setup();
  try {
    const { result, entry } = await s.run("memory.save", "call:list", {
      text: "2026年12月搬到东京",
      quote: "我下个月搬到东京",
      source: "owner_said",
    });
    const before = await entriesOf(s);
    expect(before).toMatchObject({ holdSeconds: 10, holdChoices: [0, 5, 10, 20, 30], more: false });
    expect(before.entries).toMatchObject([
      { entryId: entry.id, state: "done", undo: "available", threadTitle: "搬家的事" },
    ]);
    s.advance(1_000);
    await s.control.execute({
      ...OWNER_COMMAND,
      type: "actions.change",
      payload: { entryIds: [entry.id], action: "undo" },
    } as never);
    const after = await entriesOf(s);
    expect(after.entries).toHaveLength(1);
    expect(after.entries[0]).toMatchObject({ entryId: entry.id, undo: "undone" });
    const memoryId = await s.state.byNumber({ ...scope, number: result["number"] as number });
    expect((await s.state.read(memoryId as never))?.status).toBe("trashed");
    await expect(
      s.control.execute({
        ...OWNER_COMMAND,
        type: "actions.change",
        payload: { entryIds: ["owner-scope:missing"], action: "undo" },
      } as never),
    ).rejects.toThrow("ACTION_NOT_FOUND");
    await expect(
      s.control.execute({
        ...OWNER_COMMAND,
        actor: { actorType: "system", actorId: "agent-service" },
        type: "actions.change",
        payload: { entryIds: [entry.id], action: "undo" },
      } as never),
    ).rejects.toThrow("ACTION_OWNER_REQUIRED");
    expect((await entriesOf(s, "thread-other")).entries).toEqual([]);
  } finally {
    await s.close();
  }
});

it("[I-261216-fy47] each memory entry in the list says which memory it was, what it said before a change, what the owner asked, and adds no grant line when only a built-in rule let it through", async () => {
  const s = await setup();
  try {
    const saved = await s.run("memory.save", "call:describe-save", {
      text: "2026年12月搬到东京",
      quote: "我下个月搬到东京",
      source: "owner_said",
    });
    const number = saved.result["number"] as number;
    const updated = await s.run("memory.update", "call:describe-update", {
      number,
      text: "2027年1月搬到东京",
      quote: "我下个月搬到东京",
      source: "owner_said",
    });
    const forgotten = await s.run("memory.forget", "call:describe-forget", { number });
    const reminder = await s.run("reminder.set", "call:describe-reminder", {
      text: "交房租",
      due: "2026-09-10T15:00",
    });
    const { entries } = await entriesOf(s);
    const byId = new Map(
      (entries as unknown as (DetailEntry & { runId: string })[]).map((entry) => [
        entry.entryId,
        entry,
      ]),
    );
    const owner = { text: OWNER_SAID, owner: true };
    expect(byId.get(saved.entry.id)).toMatchObject({
      runId: RUN_ID,
      reason: owner,
      thing: { text: { zh: "2026年12月搬到东京" }, before: null },
    });
    expect(byId.get(updated.entry.id)).toMatchObject({
      runId: RUN_ID,
      reason: owner,
      thing: { text: { zh: "2027年1月搬到东京" }, before: { zh: "2026年12月搬到东京" } },
    });
    expect(byId.get(forgotten.entry.id)).toMatchObject({
      thing: { text: { zh: "2027年1月搬到东京" }, before: null },
    });
    expect(byId.get(reminder.entry.id)).toMatchObject({ runId: RUN_ID, reason: owner });
    for (const entry of [saved.entry, updated.entry, forgotten.entry, reminder.entry]) {
      const listed = byId.get(entry.id);
      expect(listed).not.toHaveProperty("ask");
      expect(listed).not.toHaveProperty("target");
      expect(listed).not.toHaveProperty("basisNote");
    }
    for (const entry of [saved.entry, updated.entry, forgotten.entry]) {
      expect(entry).toMatchObject({ basis: "rule" });
      expect(byId.get(entry.id)?.grant).toBeNull();
    }
  } finally {
    await s.close();
  }
});

it("[I-261222-b3b8] [I-261222-pmlu] the list only offers an undo that can go through now: an older change says it was changed since before anyone taps, and becomes undoable once the later one is taken back", async () => {
  const s = await setup();
  try {
    const saved = await s.run("memory.save", "call:chain-save", {
      text: "2026年12月搬到东京",
      quote: "我下个月搬到东京",
      source: "owner_said",
    });
    const number = saved.result["number"] as number;
    const change = (toolCallId: string, text: string) =>
      s.run("memory.update", toolCallId, {
        number,
        text,
        quote: "我下个月搬到东京",
        source: "owner_said",
      });
    const older = await change("call:chain-older", "2027年1月搬到东京");
    const newer = await change("call:chain-newer", "2027年2月搬到东京");
    const offered = async () => {
      const { entries } = await entriesOf(s);
      const byId = new Map(entries.map(({ entryId, undo }) => [entryId, undo]));
      return [saved, older, newer].map(({ entry }) => byId.get(entry.id));
    };
    expect(await offered()).toEqual(["changed", "changed", "available"]);

    s.advance(1_000);
    expect(await s.undo.undo(older.entry.id)).toMatchObject({
      entry: { state: "not_done", errorCode: "UNDO_TARGET_CHANGED" },
    });
    expect(await offered()).toEqual(["changed", "changed", "available"]);
    expect(await s.textOf(number)).toBe("2027年2月搬到东京");

    s.advance(1_000);
    expect(await s.undo.undo(newer.entry.id)).toMatchObject({ entry: { state: "done" } });
    expect(await offered()).toEqual(["changed", "available", "undone"]);

    s.advance(1_000);
    const second = await s.undo.undo(older.entry.id);
    expect(second).toMatchObject({ entry: { state: "done", errorCode: null } });
    expect(await s.textOf(number)).toBe("2026年12月搬到东京");
    expect(await offered()).toEqual(["available", "undone", "undone"]);
    expect(await s.undo.undo(older.entry.id)).toEqual(second);
    const attempts = (await s.ledger.list({ ...scope, limit: 50 })).filter(
      ({ undoOf }) => undoOf === older.entry.id,
    );
    expect(attempts.map(({ state }) => state).sort()).toEqual(["done", "not_done"]);
  } finally {
    await s.close();
  }
});

type DetailEntry = {
  entryId: string;
  undo: string;
  name: { zh: string } | null;
  thing: {
    text: { zh: string };
    before: { zh: string } | null;
    facts: { label: { zh: string }; value: { zh: string } | null; at: string | null }[];
    live: boolean;
    open: { screen: string; id: string } | null;
  } | null;
  source: { label: { zh: string }; at: string } | null;
  reason: { text: string; owner: boolean } | null;
  grant: { zh: string } | null;
  undoAction: { label: { zh: string }; destructive: boolean; done: { zh: string } } | null;
};

async function detailOf(s: Awaited<ReturnType<typeof setup>>, entryId: string) {
  const { entries } = await entriesOf(s);
  const found = (entries as unknown as DetailEntry[]).find((entry) => entry.entryId === entryId);
  if (!found) throw new Error(`no entry ${entryId}`);
  return found;
}

it("[ADR-0356] a reminder entry shows the reminder itself with its time, where it came from, and a button that says it deletes the reminder; after undo it shows the reminder struck out", async () => {
  const s = await setup();
  try {
    const { result, entry } = await s.run("reminder.set", "call:detail-reminder", {
      text: "买小玩具",
      due: "2026-09-20T09:00",
      why: "你说周日要去买玩具，怕你忘了",
    });
    expect(entry.reason).toBe("你说周日要去买玩具，怕你忘了");
    const before = await detailOf(s, entry.id);
    expect(before).toMatchObject({
      undo: "available",
      name: { zh: "提醒" },
      thing: {
        text: { zh: "买小玩具" },
        before: null,
        facts: [{ label: { zh: "提醒时间" }, value: null, at: "2026-09-20T00:00:00.000Z" }],
        live: true,
        open: { screen: "timer", id: result["reminderId"] },
      },
      source: { label: { zh: "你在对话里说" } },
      reason: { text: OWNER_SAID, owner: true },
      grant: null,
      undoAction: {
        label: { zh: "删除这个提醒" },
        destructive: true,
        done: { zh: "已删除，到时不会再提醒你" },
      },
    });
    s.advance(1_000);
    await s.control.execute({
      ...OWNER_COMMAND,
      type: "actions.change",
      payload: { entryIds: [entry.id], action: "undo" },
    } as never);
    expect(await detailOf(s, entry.id)).toMatchObject({
      undo: "undone",
      thing: { text: { zh: "买小玩具" }, live: false },
    });
  } finally {
    await s.close();
  }
});

it("[I-261222-b3b8] an undo that broke off can be tapped again, and one that went through is never carried out twice", async () => {
  const s = await setup();
  try {
    const { entry } = await s.run("memory.save", "call:broken-undo", {
      text: "2026年12月搬到东京",
      quote: "我下个月搬到东京",
      source: "owner_said",
    });
    const carriedOut: string[] = [];
    let reachable = false;
    const undo = new ActionUndoService({
      scope,
      ledger: s.ledger,
      handlers: new Map([
        [
          "memory.save",
          async () => ({
            apply: async (undoId: string) => {
              if (!reachable) throw new Error("NOT_REACHABLE");
              carriedOut.push(undoId);
              return "undone" as const;
            },
          }),
        ],
      ]),
      output: async () => undefined,
      clock: { now: () => T1 },
    });
    expect(await undo.status(entry)).toEqual({ undo: "available", undoneAt: null });
    expect(await undo.undo(entry.id)).toMatchObject({
      entry: { state: "unknown", errorCode: "UNDO_FAILED" },
    });
    expect(await undo.status(entry)).toEqual({ undo: "failed", undoneAt: null });
    reachable = true;
    const done = await undo.undo(entry.id);
    expect(done).toMatchObject({ entry: { undoOf: entry.id, state: "done" } });
    expect(await undo.undo(entry.id)).toEqual(done);
    expect(carriedOut).toHaveLength(1);
    expect(await undo.status(entry)).toEqual({ undo: "undone", undoneAt: T1 });
    await expect(
      s.ledger.record({
        ...scope,
        id: "action-undo:second-live",
        runId: entry.runId,
        toolCallId: "action-undo:second-live",
        step: null,
        threadId: entry.threadId,
        tool: entry.tool,
        capabilityRef: entry.capabilityRef,
        detail: entry.detail,
        title: null,
        preview: null,
        undo: "none",
        undoOf: entry.id,
        createdAt: T1,
        state: "started",
        basis: "approved",
        basisRef: null,
        holdUntil: null,
      }),
    ).rejects.toThrow("ACTION_LEDGER_UNDO_ALREADY_STANDS");
  } finally {
    await s.close();
  }
});

it("[ADR-0356] the why a tool call carries is kept out of the tool's own arguments and is offered only on tools that land in the list of what Himawari did", async () => {
  const s = await setup();
  try {
    const offered = await s.tools.listAuthorized(RUN_ID);
    const parameters = (name: string) =>
      (offered.find((tool) => tool.name === name) as { parameters?: { properties?: object } })
        ?.parameters?.properties ?? {};
    expect(parameters("reminder_create")).toHaveProperty("why");
    expect(parameters("memory_create")).toHaveProperty("why");
    expect(parameters("reminder_list")).not.toHaveProperty("why");
    const { entry } = await s.run("memory.save", "call:detail-memory", {
      text: "周日要买玩具",
      quote: "我下个月搬到东京",
      source: "owner_said",
      why: "  \n ",
    });
    expect(entry.reason).toBeNull();
    expect(await detailOf(s, entry.id)).toMatchObject({
      name: { zh: "新记忆" },
      thing: { text: { zh: "周日要买玩具" }, live: true },
      undoAction: { label: { zh: "删除这条记忆" }, destructive: true },
    });
  } finally {
    await s.close();
  }
});

it("[ADR-0356] an entry from a round the owner did not start shows Himawari's own reason, and one with nothing to read shows its title as the thing", async () => {
  const s = await setup();
  try {
    const recorded = await s.ledger.record({
      ...scope,
      id: "owner-scope:review-mail",
      runId: "run-review",
      toolCallId: "call-review-mail",
      step: null,
      threadId: THREAD_ID,
      tool: "mail_send",
      capabilityRef: "owner.mail.send",
      detail: { zh: "发邮件: 周日", en: "Send an email: Sunday", ja: "メールを送る: 日曜" },
      title: "周日的安排",
      preview: "周日一起去买玩具吗？",
      reason: "回顾时看到周日要买玩具，先问问对方",
      undo: "none",
      createdAt: T1,
      state: "started",
      basis: "approved",
      basisRef: null,
      holdUntil: null,
    });
    await s.ledger.settle({
      ...scope,
      runId: recorded.runId,
      toolCallId: recorded.toolCallId,
      state: "done",
      errorCode: null,
      at: T1,
    });
    expect(await detailOf(s, recorded.id)).toMatchObject({
      name: { zh: "发出的邮件" },
      thing: { text: { zh: "周日的安排\n周日一起去买玩具吗？" }, live: true, facts: [] },
      source: null,
      reason: { text: "回顾时看到周日要买玩具，先问问对方", owner: false },
      grant: { zh: "你点过同意" },
      undoAction: null,
    });
  } finally {
    await s.close();
  }
});

it("[ADR-0322] the seconds to wait before sending are saved for the owner and refused past the maximum", async () => {
  const s = await setup();
  try {
    await s.control.execute({
      ...OWNER_COMMAND,
      type: "actions.hold.set",
      payload: { seconds: 20 },
    } as never);
    expect((await entriesOf(s)).holdSeconds).toBe(20);
    await s.control.execute({
      ...OWNER_COMMAND,
      type: "actions.hold.set",
      payload: { seconds: 0 },
    } as never);
    expect((await entriesOf(s)).holdSeconds).toBe(0);
    await expect(
      s.control.execute({
        ...OWNER_COMMAND,
        type: "actions.hold.set",
        payload: { seconds: 31 },
      } as never),
    ).rejects.toThrow("ACTION_HOLD_INVALID");
    expect((await entriesOf(s)).holdSeconds).toBe(0);
  } finally {
    await s.close();
  }
});

it("[ADR-0322] taking back an entry still waiting to be sent cancels it, and one already past its wait is refused", async () => {
  const s = await setup();
  try {
    const held = async (toolCallId: string, holdUntil: string) =>
      s.ledger.record({
        ...scope,
        id: `owner-scope:${toolCallId}`,
        runId: RUN_ID,
        toolCallId,
        step: null,
        threadId: THREAD_ID,
        tool: "mail_send",
        capabilityRef: "mail.send",
        detail: { zh: "发邮件", en: "Send mail", ja: "メールを送る" },
        title: "发邮件给 田中",
        preview: null,
        undo: "none",
        createdAt: T1,
        state: "started",
        basis: "approved",
        basisRef: null,
        holdUntil,
      });
    const waiting = await held("call:wait", new Date(Date.parse(T1) + 10_000).toISOString());
    const sent = await held("call:sent", T1);
    const listed = await entriesOf(s, THREAD_ID);
    expect(listed.entries.find(({ entryId }) => entryId === waiting.id)).toMatchObject({
      state: "waiting",
      undo: "withdrawable",
    });
    expect(listed.entries.find(({ entryId }) => entryId === sent.id)).toMatchObject({
      state: "running",
      undo: "none",
    });
    await s.control.execute({
      ...OWNER_COMMAND,
      type: "actions.change",
      payload: { entryIds: [waiting.id], action: "withdraw" },
    } as never);
    expect(
      (await entriesOf(s)).entries.find(({ entryId }) => entryId === waiting.id),
    ).toMatchObject({ state: "withdrawn", undo: "none" });
    await expect(
      s.control.execute({
        ...OWNER_COMMAND,
        type: "actions.change",
        payload: { entryIds: [sent.id], action: "withdraw" },
      } as never),
    ).rejects.toThrow();
  } finally {
    await s.close();
  }
});

it("[ADR-0322] trying to undo an app action asks Himawari in the main conversation to work out a fix, and an entry with a one-tap undo is refused", async () => {
  const s = await setup();
  try {
    const app = await s.ledger.record({
      ...scope,
      id: "owner-scope:issue",
      runId: RUN_ID,
      toolCallId: "call:issue",
      step: null,
      threadId: THREAD_ID,
      tool: "app_action",
      capabilityRef: "app.action",
      detail: { zh: "用连接的应用做事", en: "Use a connected app", ja: "連携したアプリを使う" },
      title: "在 GitHub 建了 issue #214",
      preview: null,
      undo: "assisted",
      createdAt: T1,
      state: "started",
      basis: "approved",
      basisRef: null,
      holdUntil: null,
    });
    await s.ledger.settle({
      ...scope,
      runId: RUN_ID,
      toolCallId: "call:issue",
      state: "done",
      errorCode: null,
      at: T1,
    });
    expect((await entriesOf(s)).entries).toMatchObject([{ entryId: app.id, undo: "try" }]);
    await s.control.execute({
      ...OWNER_COMMAND,
      type: "actions.change",
      payload: { entryIds: [app.id], action: "try_undo" },
    } as never);
    const [event] = await s.inbox.claimBatch({ ...scope, now: T1, limit: 10 });
    expect(event).toMatchObject({
      sourceKind: "action_try_undo",
      sourceRef: app.id,
      fromOwner: true,
      externalContent: false,
      threadId: null,
    });
    const summary = await s.read(event?.summaryRef ?? "");
    expect(summary).toContain("在 GitHub 建了 issue #214");
    expect(summary).toContain("试着撤回");

    const { entry } = await s.run("memory.save", "call:try-program", {
      text: "2026年12月搬到东京",
      quote: "我下个月搬到东京",
      source: "owner_said",
    });
    await expect(
      s.control.execute({
        ...OWNER_COMMAND,
        type: "actions.change",
        payload: { entryIds: [entry.id], action: "try_undo" },
      } as never),
    ).rejects.toThrow("ACTION_NOT_UNDOABLE");
  } finally {
    await s.close();
  }
});
