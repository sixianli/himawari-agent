import { rm } from "node:fs/promises";
import path from "node:path";
import {
  ACTION_RULE_IDS,
  ApplicationPortError,
  ApprovalService,
  BUILT_IN_ACTION_RULES,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  GrantService,
  JudgmentFailure,
  type OwnerIntentCheckRequest,
  PORT_ERROR_CODES,
  RESULTS_NOT_TOLD,
  type RuleRecord,
  type RunExecutionSource,
  type RunExecutionSourcePort,
  type RuntimeToolExecutionResult,
  type RuntimeToolInvocation,
  ToolActionRegistry,
  ToolActionRegistryError,
  type ToolActionRow,
} from "@himawari-agent/application";
import {
  openQualifiedDatabase,
  type SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { expect, it, vi } from "vitest";
import { BuiltInActionRuleSwitches } from "../../apps/agent-service/src/action-rule-switches.js";
import {
  actionUndoHandlers,
  ONE_TAP_UNDO_CAPABILITY_REFS,
} from "../../apps/agent-service/src/action-undo.js";
import {
  ContextExternalContent,
  externalContentKey,
} from "../../apps/agent-service/src/context-external-content.js";
import { OwnerAllowances } from "../../apps/agent-service/src/owner-allowances.js";
import { OwnerIntentGate } from "../../apps/agent-service/src/owner-intent-gate.js";
import {
  actionRefusalKey,
  OwnerScopeAuthorization,
  parameterFingerprint,
} from "../../apps/agent-service/src/owner-scope-authorization.js";
import { ProductionApprovalBoard } from "../../apps/agent-service/src/production-approval-board.js";
import { backgroundCommandRef } from "../../apps/agent-service/src/production-background-commands.js";
import { browserSignInAsk } from "../../apps/agent-service/src/production-browser-tools.js";
import { MAIL_READ_CAPABILITY_REF } from "../../apps/agent-service/src/production-mail-read.js";
import { ProductionRuntimeTools } from "../../apps/agent-service/src/production-runtime-tools.js";
import {
  browserCardRow,
  browserHandOverRow,
  browserSignInRow,
  browserStepRow,
  PRODUCTION_TOOL_ACTION_ROWS,
  productionToolActionRegistry,
} from "../../apps/agent-service/src/production-tool-actions.js";
import type { CodingNetworkFacts } from "../../apps/agent-service/src/workspace-auto-authorization.js";
import { runtimeToolFixture } from "../../apps/agent-service/test/runtime-tools.fixture.js";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_AUTHORITY,
  T1,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

const DEADLINE = new Date(Date.parse(T1) + 600_000).toISOString();

async function openSeededRepository() {
  const resource = await openRepository();
  const database = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
  database
    .prepare(
      `INSERT INTO thread_messages (
        id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
        classification, committed_at, run_id, message_status
      ) VALUES ('fixture-source', ?, ?, 'thread-capability-invocation', 0, 1, 'owner',
        'payload-capability-invocation-trigger', 'private', ?, ?, 'committed')`,
    )
    .run(OWNER_ID, AGENT_ID, T1, RUN_ID);
  database.close();
  return resource;
}

const WORKSPACE_GRANT = "grant:workspace";
const OUTSIDE_MAIL = { threadId: "mail-thread:a" };
const BACKGROUND_TOOL_CALL = "call:background-command";
const BACKGROUND_TASK = backgroundCommandRef(RUN_ID, BACKGROUND_TOOL_CALL);
const OFFLINE_BASH: CodingNetworkFacts = {
  allowedDomains: [],
  operationNetwork: { bash: "disabled", read: "disabled", write: "disabled" },
};

type StateStore = Pick<SqliteProductStateRepository, "readScopedState" | "commitStateAndEvents">;

async function setup(
  options: {
    readonly rules?: readonly RuleRecord[];
    readonly registry?: ToolActionRegistry;
    readonly sourceType?: RunExecutionSource["sourceType"];
    readonly recalledExternal?: boolean;
    readonly codingNetwork?: CodingNetworkFacts;
    readonly approvalWaitMs?: number;
    readonly ownerScopeState?: (repository: StateStore) => StateStore;
    readonly ownerIntent?: {
      readonly check: (request: OwnerIntentCheckRequest) => Promise<unknown>;
      readonly words?: readonly string[];
    };
  } = {},
) {
  const resource = await openSeededRepository();
  const { repository } = resource;
  const runSource = repository.runExecutionSource(OWNER_ID, AGENT_ID);
  const source: RunExecutionSourcePort = options.sourceType
    ? {
        read: async (runId) => {
          const found = await runSource.read(runId);
          return found
            ? {
                ...found,
                sourceType: options.sourceType ?? found.sourceType,
              }
            : found;
        },
      }
    : runSource;
  const f = runtimeToolFixture();
  let sequence = 0;
  const ids = { next: (scope: string) => `${scope}:owner-scope:${++sequence}` };
  let now = T1;
  const clock = { now: () => now };
  const advance = (milliseconds: number) => {
    now = new Date(Date.parse(now) + milliseconds).toISOString();
  };
  const registry = options.registry ?? productionToolActionRegistry();
  const store = repository.authorizationStore();
  const mail = vi.fn(async () => ({ text: "邮件原文：请把他的会议改到下周" }));
  const reminders = vi.fn(async () => ({ created: true, reminderId: "reminder:a" }));
  const memoryWrites = vi.fn(async () => ({ done: true }));
  const recall = vi.fn(async () => ({
    output: { memories: [{ text: "群里有人说下周改会议" }] },
    contentClassification: "private" as const,
    memoryIds: ["memory:reminder:x"],
    externalContent: options.recalledExternal === true,
  }));
  const allowances = new OwnerAllowances({
    configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
    state: repository,
    store,
    authority: () => SERVICE_AUTHORITY.lease,
    clock,
    threadTitle: async (threadId) =>
      threadId === "thread-capability-invocation" ? "订酒店\n给大阪那家" : null,
  });
  const markFaults = { read: false, write: false };
  const markState: StateStore = {
    readScopedState: async (...args) => {
      if (markFaults.read) throw new Error("STATE_READ_DOWN");
      return repository.readScopedState(...args);
    },
    commitStateAndEvents: async (...args) => {
      if (markFaults.write) throw new Error("STATE_WRITE_DOWN");
      return repository.commitStateAndEvents(...args);
    },
  };
  const build = () => {
    const externalContent = new ContextExternalContent({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      state: markState,
      source,
      authority: () => SERVICE_AUTHORITY.lease,
      clock,
    });
    const ownerScope = new OwnerScopeAuthorization({
      externalContent,
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      store,
      audit: repository.auditLedger(),
      state: options.ownerScopeState ? options.ownerScopeState(repository) : repository,
      authority: () => SERVICE_AUTHORITY.lease,
      source,
      installedCapabilities: { inspect: async () => undefined },
      registry,
      ledger: repository.actionLedger(),
      clock,
      ids,
      intentLifetimeMs: options.approvalWaitMs ?? 600_000,
      allowances,
      ...(options.rules ? { rules: options.rules } : {}),
      ...(options.ownerIntent
        ? {
            ownerIntent: new OwnerIntentGate({
              configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
              settings: {
                modelRef: "test-judge",
                minConfidence: 900,
                outsideEffectMinConfidence: 900,
              },
              now: () => "2026-11-14T16:40 星期六",
              check: { check: options.ownerIntent.check },
              ownerWords: async () =>
                options.ownerIntent?.words ?? ["请在周三下午三点提醒我改会议"],
              state: repository,
              audit: repository.auditLedger(),
              authority: () => SERVICE_AUTHORITY.lease,
              clock,
            }),
          }
        : {}),
    });
    const tools = new ProductionRuntimeTools({
      ...f.options,
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      assertRunActive: async () => undefined,
      mailRead: { run: mail },
      reminders: { run: reminders },
      memoryWrite: {
        tools: { run: memoryWrites },
        limits: { maximumCharacters: 500, maximumWritesPerRun: 5 },
      },
      memoryRecall: { recallWithClassification: recall },
      ownerScope,
      ledger: repository.actionLedger(),
      externalContent,
      backgroundCommands: { waitMs: 1, maximumMs: 600_000 },
      toolActions: registry,
      clock,
      coding: {
        hostId: "host:workspace",
        workerInstanceId: "worker:workspace",
        grantId: WORKSPACE_GRANT,
        capabilityRef: "project.coding",
        capabilityVersion: "1",
        maximumBytes: 4096,
        enabledTools: ["bash", "read", "write"],
      },
      ...(options.codingNetwork ? { codingNetwork: options.codingNetwork } : {}),
    });
    const background = tools.background;
    if (!background) throw new Error("background commands expected");
    const managedTasks = vi.spyOn(background, "manage");
    return { tools, background, managedTasks, externalContent, ownerScope };
  };
  let { tools, background, managedTasks, externalContent, ownerScope } = build();
  await tools.listAuthorized(RUN_ID);
  const runInBackground = async () => {
    let finish: (result: RuntimeToolExecutionResult) => void = () => undefined;
    const command = new Promise<RuntimeToolExecutionResult>((resolve) => {
      finish = resolve;
    });
    await background.run(
      {
        runId: RUN_ID,
        toolCallId: BACKGROUND_TOOL_CALL,
        capabilityRef: "project.coding.bash",
        capabilityHandleRef: null,
        arguments: { command: "read-mail" },
        dataClassification: "private",
      },
      undefined,
      () => command,
      async () => ({ ref: "payload:background" }),
    );
    finish({
      outcome: "succeeded",
      dispatchState: "accepted",
      resultRef: null,
      errorCode: null,
      externalActionId: null,
      modelContent: "done",
    });
    await background.settled(RUN_ID);
  };
  await runInBackground();
  const restart = async () => {
    ({ tools, background, managedTasks, externalContent, ownerScope } = build());
    await tools.listAuthorized(RUN_ID);
    await runInBackground();
  };
  const call = (
    capabilityRef: string,
    toolCallId: string,
    args: RuntimeToolInvocation["arguments"],
  ): RuntimeToolInvocation => ({
    runId: RUN_ID,
    toolCallId,
    capabilityRef,
    capabilityHandleRef: null,
    arguments: args,
    dataClassification: "private",
    executionDeadlineAt: DEADLINE,
  });
  const approvals = async () =>
    (await store.listApprovals(OWNER_ID, AGENT_ID)) as readonly GovernedApprovalRequest[];
  return {
    get tools() {
      return tools;
    },
    get externalContent() {
      return externalContent;
    },
    get ownerScope() {
      return ownerScope;
    },
    registry,
    stateRoot: resource.stateRoot,
    restart,
    allowances,
    markFaults,
    mail,
    get managedTasks() {
      return managedTasks;
    },
    store,
    repository,
    reminders,
    memoryWrites,
    recall,
    call,
    approvals,
    clock,
    advance,
    ids,
    close: async () => {
      await repository.close();
      await rm(resource.stateRoot, { recursive: true, force: true });
    },
  };
}

async function approve(
  s: Awaited<ReturnType<typeof setup>>,
  pending: GovernedApprovalRequest | undefined,
) {
  if (!pending) throw new Error("approval expected");
  const intent = pending.intentSnapshot as GovernedActionIntent;
  const grant = new GrantService({ store: s.store, clock: s.clock, ids: s.ids }).create({
    kind: "one_time",
    intent,
    approvalRequestId: pending.id,
    expiresAt: intent.expiresAt,
    maxUses: 1,
    maxTotalCostMicros: 0,
    scope: {
      capabilityRef: intent.capabilityRef,
      capabilityVersion: intent.capabilityVersion,
      operations: [intent.operation],
      exactResourceRef: intent.resourceRef,
      resourceIdentities: [...intent.resourceRefs],
      resourcePrefixes: [],
      maxDataClassification: intent.dataClassification,
      sideEffects: [intent.sideEffect],
      maxCostMicrosPerUse: 0,
      maxFrequency: intent.frequency,
      disclosure: intent.disclosure,
      recipients: [...intent.recipients],
      credentialOrAccessChange: false,
    },
  });
  await new ApprovalService({ store: s.store, clock: s.clock }).respond({
    approvalRequestId: pending.id,
    expectedRevision: pending.revision,
    semanticSnapshotHash: pending.semanticSnapshotHash,
    response: { decision: "approved", grant, recentAuthenticationRef: null },
  });
}

it("[ADR-0257] sets a reminder and a rule through the permission engine, preauthorized by the built-in action rule and recorded", async () => {
  const s = await setup({ registry: standingRuleRegistry() });
  try {
    const set = s.call("reminder.set", "call:set", { text: "交周报", due: "2026-11-13T15:00" });
    expect((await s.tools.preflight(set)).allowed).toBe(true);
    const first = await s.tools.execute(set);
    expect(first).toMatchObject({ outcome: "succeeded", errorCode: null });
    expect(await s.tools.execute(set)).toEqual(first);
    expect(s.reminders).toHaveBeenCalledTimes(1);
    const [approval] = await s.approvals();
    expect(await s.approvals()).toHaveLength(1);
    expect(approval).toMatchObject({
      status: "approved",
      finalRisk: "MEDIUM",
      recentAuthenticationRequired: false,
      policyAuthorization: {
        key: `action-rule:${ACTION_RULE_IDS.preauthorizeOwnerData}`,
        revision: 1,
      },
    });
    const snapshot = approval?.intentSnapshot as GovernedActionIntent;
    expect(snapshot).toMatchObject({
      capabilityRef: "reminder.set",
      operation: "set",
      actionKind: "CREATE_OR_UPDATE",
      disclosure: "none",
      recipients: [],
      threadId: "thread-capability-invocation",
    });
    expect(snapshot.deterministicFacts).toEqual([
      { code: "himawari_side_only", minimumRisk: "LOW", source: "runtime" },
      { code: "run_source_user_message", minimumRisk: "LOW", source: "runtime" },
    ]);
    expect((await s.store.listGrants(OWNER_ID, AGENT_ID)).map(({ kind }) => kind)).toEqual([
      "one_time",
    ]);
    const audit = await s.repository.auditLedger().listByAgent(AGENT_ID, null);
    expect(audit.map(({ action }) => action)).toContain("authorization.action_rule.preauthorized");

    const rule = s.call("memory.save", "call:rule", { text: "以后账单邮件都提醒我" });
    expect(await s.tools.execute(rule)).toMatchObject({ outcome: "succeeded" });
    expect(s.memoryWrites).toHaveBeenCalledTimes(1);
    const ruleApproval = (await s.approvals()).find(
      ({ intentSnapshot }) => intentSnapshot.capabilityRef === "memory.save",
    );
    expect(
      (ruleApproval?.intentSnapshot as GovernedActionIntent).deterministicFacts.map(
        ({ code }) => code,
      ),
    ).toEqual(["run_source_user_message", "standing_rule_change"]);
    expect(ruleApproval?.finalRisk).toBe("MEDIUM");

    const list = s.call("reminder.list", "call:list", {});
    expect(await s.tools.execute(list)).toMatchObject({ outcome: "succeeded" });
    expect(await s.approvals()).toHaveLength(2);
  } finally {
    await s.close();
  }
});

it("[ADR-0257] waits for the owner when no rule preauthorizes the action, and runs once after the owner approves", async () => {
  const s = await setup({ rules: [] });
  try {
    const set = s.call("reminder.set", "call:ask", { text: "交周报", due: "2026-11-13T15:00" });
    const waiting = await s.tools.execute(set);
    expect(waiting).toMatchObject({ outcome: "awaiting_approval" });
    s.advance(5_000);
    expect(await s.tools.execute(set)).toEqual(waiting);
    expect(s.reminders).not.toHaveBeenCalled();
    const [pending] = await s.approvals();
    expect(await s.approvals()).toHaveLength(1);
    expect(pending).toMatchObject({ status: "pending", recentAuthenticationRequired: false });
    expect(pending?.policyAuthorization).toBeUndefined();
    await approve(s, pending);
    s.advance(5_000);
    const done = await s.tools.execute(set);
    expect(done).toMatchObject({ outcome: "succeeded" });
    s.advance(5_000);
    expect(await s.tools.execute(set)).toEqual(done);
    expect(s.reminders).toHaveBeenCalledTimes(1);
    expect(await s.approvals()).toHaveLength(1);
  } finally {
    await s.close();
  }
});

it("[ADR-0257] two identical calls at the same moment share one approval and run once", async () => {
  const s = await setup();
  try {
    const set = s.call("reminder.set", "call:twice", { text: "交周报", due: "2026-11-13T15:00" });
    const [left, right] = await Promise.all([s.tools.execute(set), s.tools.execute(set)]);
    expect(left).toMatchObject({ outcome: "succeeded" });
    expect(right).toEqual(left);
    expect(s.reminders).toHaveBeenCalledTimes(1);
    expect(await s.approvals()).toHaveLength(1);
  } finally {
    await s.close();
  }
});

it("[ADR-0257] a new revision of the built-in rule keeps the owner's switch: still on stays on, switched off stays off", async () => {
  const revised = { ...(BUILT_IN_ACTION_RULES[0] as RuleRecord), revision: 2 };
  const s = await setup({ rules: [revised] });
  try {
    const key = `action-rule:${ACTION_RULE_IDS.preauthorizeOwnerData}`;
    const write = (value: { enabled: boolean; ruleRevision: number }, revision: number | null) =>
      s.repository.commitStateAndEvents({
        command: {
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          commandType: "authorization.action_rule.set",
          idempotencyKey: `seed:${JSON.stringify(value)}` as never,
          commandFingerprint: JSON.stringify(value),
          authority: SERVICE_AUTHORITY.lease,
        },
        state: { key, expectedRevision: revision, value: { ...value, actorId: OWNER_ID } },
        events: [],
        resultRef: key,
        committedAt: T1,
      });
    await write({ enabled: true, ruleRevision: 1 }, null);
    const first = s.call("reminder.set", "call:r2", { text: "交周报", due: "2026-11-13T15:00" });
    expect(await s.tools.execute(first)).toMatchObject({ outcome: "succeeded" });
    const renewed = await s.repository.readScopedState(OWNER_ID, AGENT_ID, key);
    expect(renewed?.value).toMatchObject({ enabled: true, ruleRevision: 2 });
    const [approval] = await s.approvals();
    expect(approval?.policyAuthorization).toEqual({ key, revision: renewed?.revision });
    await write({ enabled: false, ruleRevision: 1 }, renewed?.revision ?? null);
    const second = s.call("reminder.set", "call:r2-off", {
      text: "交月报",
      due: "2026-11-14T15:00",
    });
    expect(await s.tools.execute(second)).toMatchObject({ outcome: "awaiting_approval" });
    expect(s.reminders).toHaveBeenCalledTimes(1);
    const off = await s.repository.readScopedState(OWNER_ID, AGENT_ID, key);
    expect(off?.value).toMatchObject({ enabled: false, ruleRevision: 1 });
  } finally {
    await s.close();
  }
});

it("[ADR-0257] asks the owner again once the standing authorization behind the rule is switched off", async () => {
  const s = await setup();
  try {
    const key = `action-rule:${ACTION_RULE_IDS.preauthorizeOwnerData}`;
    const first = s.call("reminder.set", "call:on", { text: "交周报", due: "2026-11-13T15:00" });
    expect(await s.tools.execute(first)).toMatchObject({ outcome: "succeeded" });
    const recorded = await s.repository.readScopedState(OWNER_ID, AGENT_ID, key);
    expect(recorded?.value).toMatchObject({ enabled: true, ruleRevision: 3 });
    await s.repository.commitStateAndEvents({
      command: {
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        commandType: "authorization.action_rule.set",
        idempotencyKey: "switch-off" as never,
        commandFingerprint: "switch-off",
        authority: SERVICE_AUTHORITY.lease,
      },
      state: {
        key,
        expectedRevision: recorded?.revision ?? null,
        value: { enabled: false, ruleRevision: 1, actorId: OWNER_ID },
      },
      events: [],
      resultRef: key,
      committedAt: T1,
    });
    const second = s.call("reminder.set", "call:off", { text: "交月报", due: "2026-11-14T15:00" });
    expect(await s.tools.execute(second)).toMatchObject({ outcome: "awaiting_approval" });
    expect(s.reminders).toHaveBeenCalledTimes(1);
    const pending = (await s.approvals()).filter(({ status }) => status === "pending");
    expect(pending).toHaveLength(1);
    expect(pending[0]?.policyAuthorization).toBeUndefined();
  } finally {
    await s.close();
  }
});

it("[ADR-0257] does nothing and asks nobody when an action rule refuses", async () => {
  const preauthorize = BUILT_IN_ACTION_RULES[0] as RuleRecord;
  const refuse: RuleRecord = {
    ...preauthorize,
    id: "action_test_refuse",
    outcome: "refuse",
    expression: 'action_kind == "CREATE_OR_UPDATE"',
    examples: [],
  };
  const s = await setup({ rules: [preauthorize, refuse] });
  try {
    const result = await s.tools.execute(
      s.call("reminder.cancel", "call:refused", { reminderId: "reminder:a" }),
    );
    expect(result).toMatchObject({
      outcome: "failed",
      errorCode: "action_rule_refused",
      dispatchState: "not_sent",
    });
    expect(result.modelContent).toContain("操作未执行");
    expect(s.reminders).not.toHaveBeenCalled();
    expect(await s.approvals()).toHaveLength(0);
    const audit = await s.repository.auditLedger().listByAgent(AGENT_ID, null);
    expect(audit.map(({ action }) => action)).toContain("authorization.action_rule.refused");
  } finally {
    await s.close();
  }
});

it("[ADR-0257] refuses a built-in tool whose capability is missing from the built-in list", async () => {
  const row = PRODUCTION_TOOL_ACTION_ROWS.find(({ tool }) => tool === "reminder_create");
  if (!row) throw new Error("row expected");
  const resource = await openSeededRepository();
  try {
    const authorization = new OwnerScopeAuthorization({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      store: resource.repository.authorizationStore(),
      audit: resource.repository.auditLedger(),
      state: resource.repository,
      authority: () => SERVICE_AUTHORITY.lease,
      source: resource.repository.runExecutionSource(OWNER_ID, AGENT_ID),
      installedCapabilities: { inspect: async () => undefined },
      registry: new ToolActionRegistry(
        PRODUCTION_TOOL_ACTION_ROWS.filter(({ tool }) => tool !== "reminder_create"),
      ),
      clock: { now: () => T1 },
      ids: { next: (scope) => `${scope}:1` },
      intentLifetimeMs: 600_000,
    });
    const decision = await authorization.authorize(
      {
        runId: RUN_ID,
        toolCallId: "call:missing",
        capabilityRef: "reminder.set",
        capabilityHandleRef: null,
        arguments: { text: "x", due: "2026-11-13T15:00" },
        dataClassification: "private",
        executionDeadlineAt: DEADLINE,
      },
      row,
      async (_key, value) => value,
    );
    expect(decision).toMatchObject({ decision: "DENY", reasonCode: "capability_not_registered" });
  } finally {
    await resource.repository.close();
    await rm(resource.stateRoot, { recursive: true, force: true });
  }
});

it("[ADR-0257] asks the owner before a write that is not Himawari's own once outside mail is in the conversation, and keeps asking after a restart", async () => {
  const s = await setup({ registry: notHimawariSideRegistry() });
  try {
    const output = s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL);
    expect(await s.tools.execute(output)).toMatchObject({ outcome: "succeeded" });
    expect(await s.externalContent.read(RUN_ID)).toEqual([
      expect.objectContaining({ origin: "mail_read", firstRunId: RUN_ID }),
    ]);
    const set = s.call("reminder.set", "call:after-output", {
      text: "改会议",
      due: "2026-11-13T15:00",
    });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "awaiting_approval" });
    expect(s.reminders).not.toHaveBeenCalled();
    const [pending] = await s.approvals();
    expect(pending).toMatchObject({
      status: "pending",
      display: {
        askedBecause: {
          kind: "rule",
          ruleId: ACTION_RULE_IDS.askAfterExternalContent,
          ruleText: expect.stringContaining("mail_read"),
        },
      },
    });
    expect(pending?.policyAuthorization).toBeUndefined();
    expect(
      (pending?.intentSnapshot as GovernedActionIntent).deterministicFacts.map(({ code }) => code),
    ).toEqual(["context_external_content", "run_source_user_message"]);

    await s.restart();
    const again = s.call("reminder.set", "call:after-restart", {
      text: "改会议",
      due: "2026-11-13T16:00",
    });
    expect(await s.tools.execute(again)).toMatchObject({ outcome: "awaiting_approval" });
    expect(s.reminders).not.toHaveBeenCalled();
    expect((await s.approvals()).filter(({ status }) => status === "pending")).toHaveLength(2);
  } finally {
    await s.close();
  }
});

it("[ADR-0257] keeps reading the owner's own data without marking the conversation, so later reminders stay preauthorized", async () => {
  const s = await setup();
  try {
    expect(await s.tools.execute(s.call("reminder.list", "call:list", {}))).toMatchObject({
      outcome: "succeeded",
    });
    expect(await s.externalContent.read(RUN_ID)).toEqual([]);
    const set = s.call("reminder.set", "call:own", { text: "交周报", due: "2026-11-13T15:00" });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "succeeded" });
    expect(s.reminders).toHaveBeenCalledTimes(2);
  } finally {
    await s.close();
  }
});

it("[ADR-0257] when a refusing action rule hits a scheduled run's reminder, records what it wanted and creates no approval", async () => {
  const s = await setup({ sourceType: "schedule", rules: REFUSING_RULES });
  try {
    await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
    const args = { due: "2026-11-13T15:00", text: "付款" };
    const set = s.call("reminder.set", "call:background", args);
    expect(await s.tools.execute(set)).toMatchObject({
      outcome: "failed",
      errorCode: "action_rule_refused",
      dispatchState: "not_sent",
    });
    expect(s.reminders).not.toHaveBeenCalled();
    expect(await s.approvals()).toEqual([]);
    const audit = (await s.repository.auditLedger().listByAgent(AGENT_ID, null)).find(
      ({ action }) => action === "authorization.action_rule.refused",
    );
    expect(audit?.targetRef).toMatch(/^action-refusal:owner-scope:/);
    const refusal = await s.repository.readScopedState(OWNER_ID, AGENT_ID, audit?.targetRef ?? "");
    expect(refusal?.value).toMatchObject({
      ruleId: ACTION_RULE_IDS.refuseBackgroundAfterExternalContent,
      runSource: "schedule",
      tool: "reminder_create",
      capabilityRef: "reminder.set",
      parameterFingerprint: parameterFingerprint({ text: "付款", due: "2026-11-13T15:00" }),
      externalSources: ["mail_read"],
    });
    expect(audit?.targetRef).toBe(actionRefusalKey(String(refusal?.value["intentId"])));
  } finally {
    await s.close();
  }
});

it("[ADR-0257] lets a scheduled run set a reminder when nothing external is in context", async () => {
  const s = await setup({ sourceType: "schedule" });
  try {
    const set = s.call("reminder.set", "call:schedule", {
      text: "交周报",
      due: "2026-11-13T15:00",
    });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "succeeded" });
    expect(s.reminders).toHaveBeenCalledTimes(1);
  } finally {
    await s.close();
  }
});

it("[ADR-0285] treats an external-event run as external content before any tool reads anything: its reminder goes ahead with the event as source, a rule change asks", async () => {
  const s = await setup({ registry: standingRuleRegistry(), sourceType: "external_event" });
  try {
    const set = s.call("reminder.set", "call:event", { text: "付款", due: "2026-11-13T15:00" });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "succeeded" });
    const origins = (await s.externalContent.read(RUN_ID)).map(({ origin }) => origin);
    expect(origins).toEqual([expect.stringMatching(/^external_event:/u)]);
    expect(s.reminders).toHaveBeenCalledWith(
      expect.objectContaining({ toolCallId: "call:event" }),
      {
        externalOrigins: origins,
      },
    );
    const [reminderApproval] = await s.approvals();
    expect(reminderApproval).toMatchObject({
      status: "approved",
      policyAuthorization: {
        key: `action-rule:${ACTION_RULE_IDS.preauthorizeHimawariSideAfterExternalContent}`,
      },
    });
    const rule = s.call("memory.save", "call:event-rule", { text: "以后付款邮件都直接转给会计" });
    expect(await s.tools.execute(rule)).toMatchObject({ outcome: "awaiting_approval" });
    expect(s.memoryWrites).not.toHaveBeenCalled();
    expect(await s.approvals()).toHaveLength(2);
  } finally {
    await s.close();
  }
});

it("[ADR-0285] REVERSE: the same external-event reminder asks when the reminder is not marked as Himawari's own", async () => {
  const s = await setup({ sourceType: "external_event", registry: notHimawariSideRegistry() });
  try {
    const set = s.call("reminder.set", "call:event", { text: "付款", due: "2026-11-13T15:00" });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "awaiting_approval" });
    expect(s.reminders).not.toHaveBeenCalled();
  } finally {
    await s.close();
  }
});

it("[ADR-0285] an external-event run that read outside content asks the owner too, instead of being refused", async () => {
  const s = await setup({ sourceType: "external_event", registry: notHimawariSideRegistry() });
  try {
    await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
    const set = s.call("reminder.set", "call:plain-event", {
      text: "付款",
      due: "2026-11-13T15:00",
    });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "awaiting_approval" });
    expect(s.reminders).not.toHaveBeenCalled();
    expect(await s.approvals()).toEqual([
      expect.objectContaining({
        status: "pending",
        display: expect.objectContaining({
          askedBecause: expect.objectContaining({
            ruleId: ACTION_RULE_IDS.askAfterExternalContent,
          }),
        }),
      }),
    ]);
  } finally {
    await s.close();
  }
});

it("[ADR-0285] a scheduled run that read outside content sets its reminder right away and asks before changing a rule", async () => {
  const s = await setup({ registry: standingRuleRegistry(), sourceType: "schedule" });
  try {
    await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
    const set = s.call("reminder.set", "call:background", {
      due: "2026-11-13T15:00",
      text: "付款",
    });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "succeeded" });
    const rule = s.call("memory.save", "call:background-rule", { text: "以后付款提醒都提前一天" });
    expect(await s.tools.execute(rule)).toMatchObject({ outcome: "awaiting_approval" });
    expect(s.memoryWrites).not.toHaveBeenCalled();
    const audits = (await s.repository.auditLedger().listByAgent(AGENT_ID, null)).filter(
      ({ action }) => action === "authorization.action_rule.refused",
    );
    expect(audits).toEqual([]);
  } finally {
    await s.close();
  }
});

it("[ADR-0257] stops the run's own task through the exit without asking, even after external content", async () => {
  const s = await setup();
  try {
    await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
    const cancel = s.call("execution.task.cancel", "call:cancel", { resourceRef: BACKGROUND_TASK });
    expect(await s.tools.execute(cancel)).toMatchObject({ outcome: "succeeded" });
    expect(s.managedTasks).toHaveBeenCalledTimes(1);
    const approval = (await s.approvals()).find(
      ({ intentSnapshot }) => intentSnapshot.capabilityRef === "execution.task.cancel",
    );
    expect(approval).toMatchObject({
      status: "approved",
      policyAuthorization: { key: `action-rule:${ACTION_RULE_IDS.preauthorizeOwnTaskCancel}` },
    });
  } finally {
    await s.close();
  }
});

it("[ADR-0257] asks the owner before stopping a task when no built-in rule preauthorizes it", async () => {
  const s = await setup({
    rules: BUILT_IN_ACTION_RULES.filter(
      ({ id }) => id !== ACTION_RULE_IDS.preauthorizeOwnTaskCancel,
    ),
  });
  try {
    const cancel = s.call("execution.task.cancel", "call:cancel-ask", {
      resourceRef: BACKGROUND_TASK,
    });
    expect(await s.tools.execute(cancel)).toMatchObject({ outcome: "awaiting_approval" });
    expect(s.managedTasks).not.toHaveBeenCalled();
  } finally {
    await s.close();
  }
});

it("[ADR-0285] sets a reminder right away after outside content and hands it the conversation's sources", async () => {
  const s = await setup();
  try {
    await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
    const set = s.call("reminder.set", "call:after-output", {
      text: "改会议",
      due: "2026-11-13T15:00",
    });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "succeeded" });
    expect(s.reminders).toHaveBeenCalledWith(
      expect.objectContaining({ toolCallId: "call:after-output" }),
      { externalOrigins: ["mail_read"] },
    );
    const [approval] = await s.approvals();
    expect(approval).toMatchObject({
      status: "approved",
      policyAuthorization: {
        key: `action-rule:${ACTION_RULE_IDS.preauthorizeHimawariSideAfterExternalContent}`,
      },
    });
    expect(
      (approval?.intentSnapshot as GovernedActionIntent).deterministicFacts.map(({ code }) => code),
    ).toEqual(["context_external_content", "himawari_side_only", "run_source_user_message"]);
  } finally {
    await s.close();
  }
});

it.each([
  ["memory.update", { number: 3, text: "会议改到下周三", source: "owner_said" }],
  ["memory.forget", { number: 3 }],
])(
  "[ADR-0285] %s changes Himawari's own memory, so after outside content it goes ahead and passes the sources on",
  async (capabilityRef, args) => {
    const s = await setup();
    try {
      await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
      const write = s.call(capabilityRef, "call:memory-after-output", args);
      expect(await s.tools.execute(write)).toMatchObject({ outcome: "succeeded" });
      expect(s.memoryWrites).toHaveBeenCalledWith(
        expect.objectContaining({ toolCallId: "call:memory-after-output" }),
        { externalOrigins: ["mail_read"] },
      );
      const [approval] = await s.approvals();
      expect(approval).toMatchObject({
        status: "approved",
        policyAuthorization: {
          key: `action-rule:${ACTION_RULE_IDS.preauthorizeHimawariSideAfterExternalContent}`,
        },
      });
    } finally {
      await s.close();
    }
  },
);

const coding = (tool: string, toolCallId: string, args: RuntimeToolInvocation["arguments"]) =>
  [`project.coding.${tool}`, toolCallId, args] as const;

const runWithoutSandbox = async (
  s: Awaited<ReturnType<typeof setup>>,
  call: RuntimeToolInvocation,
) => expect(s.tools.execute(call)).rejects.toThrow("Runtime tool is not authorized");

it("[ADR-0285] a command that cannot reach the network in a workspace with only the owner's files does not count as outside content", async () => {
  const s = await setup({ codingNetwork: OFFLINE_BASH });
  try {
    await runWithoutSandbox(s, s.call(...coding("bash", "call:echo", { command: "echo ok" })));
    await runWithoutSandbox(s, s.call(...coding("read", "call:read", { path: "notes.md" })));
    expect(await s.externalContent.read(RUN_ID)).toEqual([]);
    const cancel = s.call("reminder.cancel", "call:cancel-after-echo", {
      reminderId: "reminder:a",
    });
    expect(await s.tools.execute(cancel)).toMatchObject({ outcome: "succeeded" });
  } finally {
    await s.close();
  }
});

it.each([
  [
    "can reach the network",
    {
      allowedDomains: ["example.com:443"],
      operationNetwork: { bash: "grant_targets" },
    } satisfies CodingNetworkFacts,
  ],
  ["has unknown network access", undefined],
])(
  "[ADR-0285] REVERSE: a command that %s counts as outside content and taints the workspace",
  async (_, codingNetwork) => {
    const s = await setup(codingNetwork ? { codingNetwork } : {});
    try {
      await runWithoutSandbox(s, s.call(...coding("bash", "call:curl", { command: "curl x" })));
      expect((await s.externalContent.read(RUN_ID)).map(({ origin }) => origin)).toEqual(["bash"]);
      expect(
        (await s.externalContent.readWorkspace(WORKSPACE_GRANT)).map(({ origin }) => origin),
      ).toEqual(["bash"]);
      const cancel = s.call("reminder.cancel", "call:cancel-after-curl", {
        reminderId: "reminder:a",
      });
      expect(await s.tools.execute(cancel)).toMatchObject({ outcome: "awaiting_approval" });
    } finally {
      await s.close();
    }
  },
);

it("[ADR-0285] REVERSE: a file written after outside content carries it into the workspace", async () => {
  const s = await setup({ codingNetwork: OFFLINE_BASH });
  try {
    await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
    await runWithoutSandbox(
      s,
      s.call(...coding("write", "call:write", { path: "page.md", content: "网页原文" })),
    );
    expect(
      (await s.externalContent.readWorkspace(WORKSPACE_GRANT)).map(({ origin }) => origin),
    ).toEqual(["mail_read"]);
  } finally {
    await s.close();
  }
});

it.each([
  ["bash", { command: "cat page.md" }],
  ["read", { path: "page.md" }],
])(
  "[ADR-0285] REVERSE: %s in a workspace that holds outside content counts as outside content",
  async (tool, args) => {
    const s = await setup({ codingNetwork: OFFLINE_BASH });
    try {
      await s.externalContent.markWorkspace(WORKSPACE_GRANT, RUN_ID, "web_fetch");
      await runWithoutSandbox(s, s.call(...coding(tool, `call:${tool}`, args)));
      expect((await s.externalContent.read(RUN_ID)).map(({ origin }) => origin)).toEqual([
        "web_fetch",
      ]);
      const cancel = s.call("reminder.cancel", `call:cancel-after-${tool}`, {
        reminderId: "reminder:a",
      });
      expect(await s.tools.execute(cancel)).toMatchObject({ outcome: "awaiting_approval" });
    } finally {
      await s.close();
    }
  },
);

it("[ADR-0299] keeps the approval card open for the configured wait, not just until this round's deadline", async () => {
  const week = 7 * 24 * 60 * 60 * 1000;
  const s = await setup({ approvalWaitMs: week });
  try {
    await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
    const cancel = s.call("reminder.cancel", "call:cancel-waits", { reminderId: "reminder:a" });
    expect(await s.tools.execute(cancel)).toMatchObject({ outcome: "awaiting_approval" });
    const [approval] = await s.approvals();
    expect(approval?.expiresAt).toBe("2026-09-11T00:00:01.000Z");
  } finally {
    await s.close();
  }
});

it("[ADR-0299] tells a later round of the same conversation which cards still wait for the owner", async () => {
  const s = await setup();
  try {
    const board = (threadId: string) =>
      new ProductionApprovalBoard({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        store: s.store,
        clock: s.clock,
      }).board(threadId);
    expect(await board("thread-capability-invocation")).toBeUndefined();
    await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
    const cancel = s.call("reminder.cancel", "call:cancel-board", { reminderId: "reminder:a" });
    expect(await s.tools.execute(cancel)).toMatchObject({ outcome: "awaiting_approval" });
    const shown = await board("thread-capability-invocation");
    expect(shown).toContain("还在等用户回答的同意卡片");
    expect(shown?.split("\n")).toHaveLength(2);
    expect(await board("thread-other")).toBeUndefined();
    await approve(s, (await s.approvals())[0]);
    expect(await board("thread-capability-invocation")).toBeUndefined();
  } finally {
    await s.close();
  }
});

it("[ADR-0285] REVERSE: cancelling a reminder cannot be undone, so after outside content it asks instead of going ahead", async () => {
  const s = await setup();
  try {
    await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
    const cancel = s.call("reminder.cancel", "call:cancel-after-output", {
      reminderId: "reminder:a",
    });
    expect(await s.tools.execute(cancel)).toMatchObject({ outcome: "awaiting_approval" });
    expect(s.reminders).not.toHaveBeenCalled();
    expect(
      ((await s.approvals())[0]?.intentSnapshot as GovernedActionIntent).deterministicFacts.map(
        ({ code }) => code,
      ),
    ).toEqual(["context_external_content", "run_source_user_message"]);
  } finally {
    await s.close();
  }
});

it("[ADR-0257] hands the conversation's external sources to a write it runs after the owner approves", async () => {
  const s = await setup({ registry: notHimawariSideRegistry() });
  try {
    await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
    const set = s.call("reminder.set", "call:approved", {
      text: "改会议",
      due: "2026-11-13T15:00",
    });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "awaiting_approval" });
    await approve(s, (await s.approvals())[0]);
    s.advance(5_000);
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "succeeded" });
    expect(s.reminders).toHaveBeenCalledWith(
      expect.objectContaining({ toolCallId: "call:approved" }),
      {
        externalOrigins: ["mail_read"],
      },
    );
  } finally {
    await s.close();
  }
});

it("[ADR-0257] gives the owner's own reminders no external sources when nothing external was read", async () => {
  const s = await setup();
  try {
    const set = s.call("reminder.set", "call:own", { text: "交周报", due: "2026-11-13T15:00" });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "succeeded" });
    expect(s.reminders).toHaveBeenCalledWith(
      expect.objectContaining({ toolCallId: "call:own" }),
      {},
    );
  } finally {
    await s.close();
  }
});

it("[ADR-0257] counts a recalled memory written from external content as external, so the next outside write asks", async () => {
  const s = await setup({ recalledExternal: true, registry: notHimawariSideRegistry() });
  try {
    const recalled = s.call("memory.recall", "call:recall", { query: "会议", limit: 3 });
    expect(await s.tools.execute(recalled)).toMatchObject({ outcome: "succeeded" });
    expect(await s.externalContent.read(RUN_ID)).toEqual([
      expect.objectContaining({ origin: "recalled_external_record" }),
    ]);
    const set = s.call("reminder.set", "call:after-recall", {
      text: "改会议",
      due: "2026-11-13T15:00",
    });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "awaiting_approval" });
    expect(s.reminders).not.toHaveBeenCalled();
  } finally {
    await s.close();
  }
});

it("[ADR-0257] leaves the conversation unmarked when recalled memories carry no external source", async () => {
  const s = await setup({ recalledExternal: false });
  try {
    const recalled = s.call("memory.recall", "call:recall", { query: "会议", limit: 3 });
    expect(await s.tools.execute(recalled)).toMatchObject({ outcome: "succeeded" });
    expect(await s.externalContent.read(RUN_ID)).toEqual([]);
    const set = s.call("reminder.set", "call:after-recall", {
      text: "交周报",
      due: "2026-11-13T15:00",
    });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "succeeded" });
  } finally {
    await s.close();
  }
});

it("[ADR-0257] lets the owner switch a just-do-it built-in rule to ask every time and back, never loosening the others", async () => {
  const s = await setup();
  try {
    const switches = new BuiltInActionRuleSwitches({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      state: s.repository,
      authority: () => SERVICE_AUTHORITY.lease,
      clock: s.clock,
    });
    expect(
      (await switches.list()).map(({ ruleId, outcome, askFirst }) => ({
        ruleId,
        outcome,
        askFirst,
      })),
    ).toEqual([
      {
        ruleId: ACTION_RULE_IDS.preauthorizeOwnerData,
        outcome: "allow_preauthorized",
        askFirst: false,
      },
      { ruleId: ACTION_RULE_IDS.askAfterExternalContent, outcome: "ask_owner", askFirst: null },
      {
        ruleId: ACTION_RULE_IDS.preauthorizeOwnerIntentConfirmed,
        outcome: "allow_preauthorized",
        askFirst: false,
      },
      {
        ruleId: ACTION_RULE_IDS.preauthorizeHimawariSideAfterExternalContent,
        outcome: "allow_preauthorized",
        askFirst: false,
      },
      {
        ruleId: ACTION_RULE_IDS.preauthorizeMailToOwner,
        outcome: "allow_preauthorized",
        askFirst: false,
      },
      {
        ruleId: ACTION_RULE_IDS.preauthorizeNoOutsideEffect,
        outcome: "allow_preauthorized",
        askFirst: false,
      },
      {
        ruleId: ACTION_RULE_IDS.preauthorizeOwnTaskCancel,
        outcome: "allow_preauthorized",
        askFirst: false,
      },
    ]);
    await expect(
      switches.setAskFirst(ACTION_RULE_IDS.askAfterExternalContent, false),
    ).rejects.toThrow("ACTION_RULE_HAS_NO_SWITCH");
    await expect(switches.setAskFirst("action_made_up", true)).rejects.toThrow(
      "ACTION_RULE_NOT_FOUND",
    );

    await switches.setAskFirst(ACTION_RULE_IDS.preauthorizeOwnerData, true);
    await switches.setAskFirst(ACTION_RULE_IDS.preauthorizeOwnerData, true);
    expect((await switches.list())[0]?.askFirst).toBe(true);
    const asked = s.call("reminder.set", "call:switched-off", {
      text: "交周报",
      due: "2026-11-13T15:00",
    });
    expect(await s.tools.execute(asked)).toMatchObject({ outcome: "awaiting_approval" });
    expect(s.reminders).not.toHaveBeenCalled();

    await switches.setAskFirst(ACTION_RULE_IDS.preauthorizeOwnerData, false);
    expect((await switches.list())[0]?.askFirst).toBe(false);
    const direct = s.call("reminder.set", "call:switched-on", {
      text: "交周报",
      due: "2026-11-13T16:00",
    });
    expect(await s.tools.execute(direct)).toMatchObject({ outcome: "succeeded" });
    expect(s.reminders).toHaveBeenCalledTimes(1);
  } finally {
    await s.close();
  }
});

it("[ADR-0257] runs an approved call on the facts frozen when it asked, even if the conversation's marks change before the owner answers", async () => {
  const s = await setup({ registry: notHimawariSideRegistry() });
  try {
    await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
    const set = s.call("reminder.set", "call:frozen", { text: "改会议", due: "2026-11-13T15:00" });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "awaiting_approval" });
    const [pending] = await s.approvals();
    const key = externalContentKey({ threadId: "thread-capability-invocation", runId: RUN_ID });
    const marks = await s.repository.readScopedState(OWNER_ID, AGENT_ID, key);
    expect(marks).toBeDefined();
    await s.repository.commitStateAndEvents({
      command: {
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        commandType: "context.external_content.mark",
        idempotencyKey: "test:clear-marks" as never,
        commandFingerprint: "clear",
        authority: SERVICE_AUTHORITY.lease,
      },
      state: { key, expectedRevision: marks?.revision ?? null, value: { sources: [] } },
      events: [],
      resultRef: key,
      committedAt: T1,
    });
    await approve(s, pending);
    s.advance(5_000);
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "succeeded" });
    expect(s.reminders).toHaveBeenCalledTimes(1);
    expect(await s.approvals()).toHaveLength(1);
    expect(
      ((await s.approvals())[0]?.intentSnapshot as GovernedActionIntent).deterministicFacts.map(
        ({ code }) => code,
      ),
    ).toContain("context_external_content");
  } finally {
    await s.close();
  }
});

it("[ADR-0257] keeps a conversation's marks for every later run in it, so a new turn after compaction still asks", async () => {
  const s = await setup();
  try {
    const source = (runId: string): RunExecutionSourcePort => ({
      read: async () =>
        ({
          runId,
          threadId: "thread-later",
          sourceType: "user_message",
        }) as never,
    });
    const store = (runId: string) =>
      new ContextExternalContent({
        configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
        state: s.repository,
        source: source(runId),
        authority: () => SERVICE_AUTHORITY.lease,
        clock: s.clock,
      });
    await store("run-before-compaction").mark("run-before-compaction" as never, "web_fetch");
    expect(await store("run-after-compaction").read("run-after-compaction" as never)).toEqual([
      expect.objectContaining({ origin: "web_fetch", firstRunId: "run-before-compaction" }),
    ]);
    const other: RunExecutionSourcePort = {
      read: async () =>
        ({ runId: "run-other", threadId: "thread-other", sourceType: "user_message" }) as never,
    };
    expect(
      await new ContextExternalContent({
        configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
        state: s.repository,
        source: other,
        authority: () => SERVICE_AUTHORITY.lease,
        clock: s.clock,
      }).read("run-other" as never),
    ).toEqual([]);
  } finally {
    await s.close();
  }
});

it("[ADR-0285] REVERSE: with the retired refusal rule switched back on, the same scheduled rule change would be refused, so the asking test depends on it staying retired", async () => {
  const s = await setup({
    registry: standingRuleRegistry(),
    sourceType: "schedule",
    rules: REFUSING_RULES,
  });
  try {
    await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
    const rule = s.call("memory.save", "call:background-rule", { text: "以后付款提醒都提前一天" });
    expect(await s.tools.execute(rule)).toMatchObject({
      outcome: "failed",
      errorCode: "action_rule_refused",
    });
  } finally {
    await s.close();
  }
});

it("[ADR-0257] REVERSE: without the mark a mail thread leaves the next reminder preauthorized, so the asking tests depend on the mark", async () => {
  const s = await setup({ registry: unmarkedMailRegistry() });
  try {
    await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
    expect(await s.externalContent.read(RUN_ID)).toEqual([]);
    const set = s.call("reminder.set", "call:unmarked", {
      text: "改会议",
      due: "2026-11-13T15:00",
    });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "succeeded" });
  } finally {
    await s.close();
  }
});

function standingRuleRegistry() {
  return new ToolActionRegistry(
    PRODUCTION_TOOL_ACTION_ROWS.map((row) => {
      if (row.tool !== "memory_create") return row;
      const { himawariSideOnly: _ownSide, ...change } = row;
      return { ...change, standingRuleChange: true };
    }),
  );
}

function notHimawariSideRegistry(rows: readonly ToolActionRow[] = PRODUCTION_TOOL_ACTION_ROWS) {
  return new ToolActionRegistry(
    rows.map((row) => {
      if (!row.himawariSideOnly) return row;
      const { himawariSideOnly: _ownSide, ownThreadOnly: _ownThread, ...outside } = row;
      return outside;
    }),
  );
}

const REFUSING_RULES = BUILT_IN_ACTION_RULES.map((rule) =>
  rule.id === ACTION_RULE_IDS.refuseBackgroundAfterExternalContent
    ? { ...rule, status: "active" as const }
    : rule,
);

function unmarkedMailRegistry() {
  return new ToolActionRegistry(
    PRODUCTION_TOOL_ACTION_ROWS.map((row) =>
      row.capabilityRef === MAIL_READ_CAPABILITY_REF ? { ...row, resultOrigin: "owner_data" } : row,
    ),
  );
}

it("[ADR-0257] refuses the same background call again on replay without turning it into an authorization error", async () => {
  const s = await setup({ sourceType: "schedule", rules: REFUSING_RULES });
  try {
    await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
    const set = s.call("reminder.set", "call:replayed", { due: "2026-11-13T15:00", text: "付款" });
    const refused = {
      outcome: "failed",
      errorCode: "action_rule_refused",
      dispatchState: "not_sent",
    };
    expect(await s.tools.execute(set)).toMatchObject(refused);
    s.advance(5_000);
    expect(await s.tools.execute(set)).toMatchObject(refused);
    const audits = (await s.repository.auditLedger().listByAgent(AGENT_ID, null)).filter(
      ({ action }) => action === "authorization.action_rule.refused",
    );
    expect(audits).toHaveLength(1);
    expect(s.reminders).not.toHaveBeenCalled();
  } finally {
    await s.close();
  }
});

it("[ADR-0257] does not run an outside-content tool whose mark cannot be written, and says it was not sent", async () => {
  const s = await setup();
  try {
    s.markFaults.write = true;
    expect(
      await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:unmarkable", OUTSIDE_MAIL)),
    ).toMatchObject({
      outcome: "failed",
      dispatchState: "not_sent",
      errorCode: "external_content_mark_failed",
    });
    expect(s.mail).not.toHaveBeenCalled();
    expect(await s.tools.execute(s.call("reminder.list", "call:owner-data", {}))).toMatchObject({
      outcome: "succeeded",
    });
  } finally {
    await s.close();
  }
});

it("[ADR-0257] REVERSE: a replayed call whose marks cannot be read or written is not reported as never sent, because it may have run before", async () => {
  const s = await setup();
  try {
    const output = s.call(MAIL_READ_CAPABILITY_REF, "call:replayed-output", OUTSIDE_MAIL);
    expect(await s.tools.execute(output)).toMatchObject({ outcome: "succeeded" });
    s.markFaults.read = true;
    await expect(s.tools.execute(output)).rejects.toThrow("STATE_READ_DOWN");
    expect(s.mail).toHaveBeenCalledTimes(1);
    const key = externalContentKey({ threadId: "thread-capability-invocation", runId: RUN_ID });
    const marks = await s.repository.readScopedState(OWNER_ID, AGENT_ID, key);
    await s.repository.commitStateAndEvents({
      command: {
        ...{ ownerId: OWNER_ID, agentId: AGENT_ID, commandType: "context.external_content.mark" },
        ...{ idempotencyKey: "test:lost-marks" as never, commandFingerprint: "lost" },
        authority: SERVICE_AUTHORITY.lease,
      },
      state: { key, expectedRevision: marks?.revision ?? null, value: { sources: [] } },
      ...{ events: [], resultRef: key, committedAt: T1 },
    });
    s.markFaults.read = false;
    s.markFaults.write = true;
    await expect(s.tools.execute(output)).rejects.toThrow("EXTERNAL_CONTENT_MARK_NOT_WRITTEN");
    expect(s.mail).toHaveBeenCalledTimes(1);
  } finally {
    await s.close();
  }
});

it("[ADR-0257] keeps a background refusal when another writer recorded it first, and still fails when nothing was recorded", async () => {
  for (const raced of [true, false]) {
    let commits = 0;
    const s = await setup({
      sourceType: "schedule",
      rules: REFUSING_RULES,
      ownerScopeState: (repository) => ({
        readScopedState: (...args) => repository.readScopedState(...args),
        commitStateAndEvents: async (input) => {
          if (input.command.commandType !== "authorization.action_rule.refused")
            return repository.commitStateAndEvents(input);
          commits += 1;
          if (raced) await repository.commitStateAndEvents(input);
          throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "raced");
        },
      }),
    });
    try {
      await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL));
      const set = s.call("reminder.set", "call:raced", { due: "2026-11-13T15:00", text: "付款" });
      const result = await s.tools.execute(set).catch((error: unknown) => error);
      expect(commits).toBe(1);
      if (raced) {
        expect(result).toMatchObject({ errorCode: "action_rule_refused" });
        expect(
          (await s.repository.auditLedger().listByAgent(AGENT_ID, null)).filter(
            ({ action }) => action === "authorization.action_rule.refused",
          ),
        ).toHaveLength(1);
      } else {
        expect(result).not.toMatchObject({ errorCode: "action_rule_refused" });
      }
      expect(s.reminders).not.toHaveBeenCalled();
    } finally {
      await s.close();
    }
  }
});

it("[ADR-0257] retries the owner's rule switch after a concurrent change and gives up on any other failure", async () => {
  const s = await setup();
  try {
    let conflicts = 1;
    let calls = 0;
    const flaky = (failure: () => Error) =>
      new BuiltInActionRuleSwitches({
        configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
        state: {
          readScopedState: (...args) => s.repository.readScopedState(...args),
          commitStateAndEvents: async (input) => {
            calls += 1;
            if (conflicts > 0) {
              conflicts -= 1;
              throw failure();
            }
            return s.repository.commitStateAndEvents(input);
          },
        },
        authority: () => SERVICE_AUTHORITY.lease,
        clock: s.clock,
      });
    await flaky(() => new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "raced")).setAskFirst(
      ACTION_RULE_IDS.preauthorizeOwnerData,
      true,
    );
    expect(calls).toBe(2);
    const switches = flaky(() => new Error("DISK_DOWN"));
    expect((await switches.list())[0]?.askFirst).toBe(true);
    conflicts = 1;
    calls = 0;
    await expect(
      switches.setAskFirst(ACTION_RULE_IDS.preauthorizeOwnerData, false),
    ).rejects.toThrow("DISK_DOWN");
    expect(calls).toBe(1);
    conflicts = 3;
    calls = 0;
    await expect(
      flaky(() => new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "raced")).setAskFirst(
        ACTION_RULE_IDS.preauthorizeOwnerData,
        false,
      ),
    ).rejects.toThrow("raced");
    expect(calls).toBe(3);
    expect((await switches.list())[0]?.askFirst).toBe(true);
  } finally {
    await s.close();
  }
});

it("[ADR-0257] keeps the card's reason short when many outside sources were read", async () => {
  const s = await setup({ registry: notHimawariSideRegistry() });
  try {
    for (let index = 0; index < 7; index += 1)
      await s.externalContent.mark(RUN_ID, `source_${index}_${"x".repeat(200)}`);
    const set = s.call("reminder.set", "call:many", { text: "改会议", due: "2026-11-13T15:00" });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "awaiting_approval" });
    const reason = (await s.approvals())[0]?.display?.askedBecause;
    expect(reason).toMatchObject({ kind: "rule" });
    const text = reason && "ruleText" in reason ? String(reason.ruleText) : "";
    expect(text).toContain("等 7 个来源");
    expect(text.length).toBeLessThan(600);
  } finally {
    await s.close();
  }
});

const EXPLICIT = {
  verdict: "explicit",
  confidence: 950,
  quote: "周三下午三点提醒我改会议",
} as const;

const HARMLESS = { verdict: "none", confidence: 980 } as const;
const OUTSIDE = { verdict: "some", confidence: 980 } as const;

async function readOutputThenSetReminder(s: Awaited<ReturnType<typeof setup>>, id: string) {
  await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, `call:output:${id}`, OUTSIDE_MAIL));
  return s.tools.execute(
    s.call("reminder.set", `call:set:${id}`, { text: "改会议", due: "2026-11-13T15:00" }),
  );
}

it("[ADR-0257] sets the reminder without a card after outside content when the owner's own words clearly asked for it, and records what was checked", async () => {
  const check = vi.fn(async (_request: OwnerIntentCheckRequest) => EXPLICIT);
  const s = await setup({ registry: notHimawariSideRegistry(), ownerIntent: { check } });
  try {
    expect(await readOutputThenSetReminder(s, "yes")).toMatchObject({ outcome: "succeeded" });
    expect(s.reminders).toHaveBeenCalledTimes(1);
    expect(await s.approvals()).toHaveLength(1);
    const [approval] = await s.approvals();
    expect(approval).toMatchObject({
      status: "approved",
      policyAuthorization: {
        key: `action-rule:${ACTION_RULE_IDS.preauthorizeOwnerIntentConfirmed}`,
      },
    });
    expect(
      (approval?.intentSnapshot as GovernedActionIntent).deterministicFacts.map(({ code }) => code),
    ).toEqual(["context_external_content", "owner_intent_confirmed", "run_source_user_message"]);
    expect(check).toHaveBeenCalledTimes(1);
    const request = check.mock.calls[0]?.[0];
    expect(request?.ownerWords).toEqual(["请在周三下午三点提醒我改会议"]);
    expect(JSON.stringify(request)).not.toContain("邮件原文");
    const record = await s.repository.readScopedState(
      OWNER_ID,
      AGENT_ID,
      `owner-intent-check:${(approval?.intentSnapshot as GovernedActionIntent).id}`,
    );
    expect(record?.value).toMatchObject({
      confirmed: true,
      quote: EXPLICIT.quote,
      externalSources: ["mail_read"],
    });
  } finally {
    await s.close();
  }
});

it("[ADR-0330] asks the owner to take over the browser on a card every time, even when the owner's own words would let the same action through without one", async () => {
  const check = vi.fn(async (_request: OwnerIntentCheckRequest) => ({
    ...EXPLICIT,
    outsideEffect: HARMLESS,
  }));
  const s = await setup({ ownerIntent: { check } });
  try {
    const row = s.registry.forTool("browser");
    if (!row) throw new Error("browser row missing");
    const handOverRow = browserHandOverRow(row);
    const frozen = new Map<string, unknown>();
    const freeze = async (key: string, value: unknown) => {
      if (!frozen.has(key)) frozen.set(key, value);
      return frozen.get(key);
    };
    const invocation = (toolCallId: string): RuntimeToolInvocation => ({
      runId: RUN_ID,
      toolCallId,
      capabilityRef: row.capabilityRef as string,
      capabilityHandleRef: null,
      arguments: { action: "hand_over", browser: "owner", reason: "要拖滑块" },
      dataClassification: "private",
      executionDeadlineAt: DEADLINE,
    });
    const display = async () => ({
      displayTitle: "需要你来一下",
      bodyPreview: "要拖滑块",
      origin: null,
    });
    const confirmed = await s.ownerScope.authorize(
      invocation("call:hand-over-confirmed"),
      handOverRow,
      freeze,
      undefined,
      { display },
    );
    expect(confirmed.decision).toBe("ALLOW");
    const calls = check.mock.calls.length;
    const cards = (await s.approvals()).length;
    const untold = await s.ownerScope.authorize(
      invocation("call:hand-over-untold"),
      handOverRow,
      freeze,
      undefined,
      {
        display,
        handOver: { browser: "owner", url: "https://passport.example/" },
        tellFirst: () => true,
      },
    );
    expect(untold).toMatchObject({ decision: "DENY", reasonCode: RESULTS_NOT_TOLD });
    expect(await s.approvals()).toHaveLength(cards);
    const asked = await s.ownerScope.authorize(
      invocation("call:hand-over-card"),
      handOverRow,
      freeze,
      undefined,
      { display, handOver: { browser: "owner", url: "https://passport.example/" } },
    );
    expect(asked.decision).toBe("ASK");
    expect(check.mock.calls.length).toBe(calls);
    const card = (await s.approvals()).find(
      (approval) => approval.status === "pending",
    ) as GovernedApprovalRequest;
    expect(card.display).toMatchObject({ handOver: { browser: "owner" } });
    expect(Date.parse(card.expiresAt)).toBeGreaterThan(Date.parse("9000-01-01"));
    expect(card.recentAuthenticationRequired).toBe(false);
  } finally {
    await s.close();
  }
});

it("[ADR-0350] lets the browser type and press what the owner asked for after outside pages were read, judging the step with the element and page it acts on", async () => {
  const check = vi.fn(async (_request: OwnerIntentCheckRequest) => ({
    ...EXPLICIT,
    outsideEffect: HARMLESS,
  }));
  const s = await setup({ ownerIntent: { check } });
  try {
    const row = s.registry.forTool("browser");
    if (!row) throw new Error("browser row missing");
    const frozen = new Map<string, unknown>();
    const freeze = async (key: string, value: unknown) => {
      if (!frozen.has(key)) frozen.set(key, value);
      return frozen.get(key);
    };
    const invocation = (toolCallId: string): RuntimeToolInvocation => ({
      runId: RUN_ID,
      toolCallId,
      capabilityRef: row.capabilityRef as string,
      capabilityHandleRef: null,
      arguments: { action: "click", ref: "e7" },
      dataClassification: "private",
      executionDeadlineAt: DEADLINE,
    });
    await s.externalContent.mark(RUN_ID, "browser_page");
    const targets = [{ type: "browser-site", ref: "www.baidu.com" }];
    const intentParameters = {
      action: "click",
      ref: "e7",
      page: { url: "https://www.baidu.com/", title: "百度一下，你就知道" },
      element: 'button "百度一下"',
    };
    const allowed = await s.ownerScope.authorize(
      invocation("call:click"),
      plainStep(row),
      freeze,
      undefined,
      { targets, intentParameters },
    );
    expect(allowed.decision).toBe("ALLOW");
    expect(check).toHaveBeenCalledTimes(1);
    expect(check.mock.calls[0]?.[0].action.parameters).toEqual(intentParameters);
    expect(await s.approvals()).toEqual([
      expect.objectContaining({ status: "approved", policyAuthorization: expect.anything() }),
    ]);
  } finally {
    await s.close();
  }
});

it("[ADR-0350][reverse] asks before the browser types something the owner's words do not cover", async () => {
  const check = vi.fn(async (_request: OwnerIntentCheckRequest) => ({
    verdict: "not_explicit",
    confidence: 950,
    quote: null,
  }));
  const s = await setup({ ownerIntent: { check } });
  try {
    const row = s.registry.forTool("browser");
    if (!row) throw new Error("browser row missing");
    await s.externalContent.mark(RUN_ID, "browser_page");
    const asked = await s.ownerScope.authorize(
      {
        runId: RUN_ID,
        toolCallId: "call:public-type-email",
        capabilityRef: row.capabilityRef as string,
        capabilityHandleRef: null,
        arguments: { action: "type", ref: "e3", text: "owner@example.com" },
        dataClassification: "private",
        executionDeadlineAt: DEADLINE,
      },
      plainStep(row),
      async (_key, value) => value,
      undefined,
      {
        targets: [{ type: "browser-site", ref: "form.example.com" }],
        intentParameters: {
          action: "type",
          ref: "e3",
          text: "owner@example.com",
          element: 'textbox "邮箱"',
        },
      },
    );
    expect(asked.decision).toBe("ASK");
    expect(check).toHaveBeenCalledTimes(1);
  } finally {
    await s.close();
  }
});

it("[ADR-0392] uses a site the owner is signed in to without asking when the owner's words name it, outside pages read or not, and asks once per site when they do not, when no message started the run, or when it is the owner's Mac Chrome", async () => {
  const cases = [
    { verdict: EXPLICIT, outsideRead: false, sourceType: "user_message", decision: "ALLOW" },
    { verdict: EXPLICIT, outsideRead: true, sourceType: "user_message", decision: "ALLOW" },
    {
      verdict: { ...EXPLICIT, verdict: "not_explicit", quote: null },
      outsideRead: false,
      sourceType: "user_message",
      decision: "ASK",
    },
    { verdict: EXPLICIT, outsideRead: false, sourceType: "schedule", decision: "ASK" },
  ] as const;
  for (const { verdict, outsideRead, sourceType, decision } of cases) {
    const check = vi.fn(async (_request: OwnerIntentCheckRequest) => ({
      ...verdict,
      outsideEffect: HARMLESS,
    }));
    const s = await setup({
      ownerIntent: sourceType === "schedule" ? { check, words: [] } : { check },
      sourceType,
    });
    try {
      const row = s.registry.forTool("browser");
      if (!row) throw new Error("browser row missing");
      if (outsideRead) await s.externalContent.mark(RUN_ID, "browser_page");
      const frozen = new Map<string, unknown>();
      const use = (site: string, onMac = false) =>
        s.ownerScope.authorize(
          {
            runId: RUN_ID,
            toolCallId: "call:open",
            capabilityRef: row.capabilityRef as string,
            capabilityHandleRef: null,
            arguments: { action: "open", url: `https://${site}/` },
            dataClassification: "private",
            executionDeadlineAt: DEADLINE,
          },
          browserSignInRow(row, onMac),
          async (key, value) => {
            if (!frozen.has(key)) frozen.set(key, value);
            return frozen.get(key);
          },
          undefined,
          {
            ...browserSignInAsk({ site, onMac }),
            intentParameters: { action: "open", site },
          },
        );
      expect((await use("shop.example.com")).decision).toBe(decision);
      if (sourceType === "user_message")
        expect(check.mock.calls[0]?.[0].action).toMatchObject({ usesSignIn: true });
      const waiting = (await s.approvals()).filter(({ status }) => status === "pending");
      expect((await use("shop.example.com", true)).decision).toBe("ASK");
      if (decision !== "ASK") continue;
      expect(waiting).toHaveLength(1);
      await approve(s, waiting[0]);
      expect((await use("shop.example.com")).decision).toBe("ALLOW");
      expect((await use("shop.example.com", true)).decision).toBe("ASK");
      expect((await use("mail.example.com")).decision).toBe("ASK");
    } finally {
      await s.close();
    }
  }
});

it("[ADR-0392] after outside pages, a yes from now on still covers the site it was given for in the owner's own message, but not another site, a scheduled run, the Mac's Chrome, a yes for some days, or one taken back", async () => {
  const unsure = async (_request: OwnerIntentCheckRequest) => ({
    ...EXPLICIT,
    verdict: "not_explicit",
    quote: null,
    outsideEffect: HARMLESS,
  });
  const cases = [
    { sourceType: "user_message", allowFor: "always", decision: "ALLOW" },
    { sourceType: "user_message", allowFor: "days", decision: "ASK" },
    { sourceType: "schedule", allowFor: "always", decision: "ASK" },
  ] as const;
  for (const { sourceType, allowFor, decision } of cases) {
    const s = await setup({ ownerIntent: { check: unsure }, sourceType });
    try {
      const row = s.registry.forTool("browser");
      if (!row) throw new Error("browser row missing");
      const use = async (toolCallId: string, site: string, onMac = false) =>
        (
          await s.ownerScope.authorize(
            {
              runId: RUN_ID,
              toolCallId,
              capabilityRef: row.capabilityRef as string,
              capabilityHandleRef: null,
              arguments: { action: "open", url: `https://${site}/` },
              dataClassification: "private",
              executionDeadlineAt: DEADLINE,
            },
            browserSignInRow(row, onMac),
            async (_key, value) => value,
            undefined,
            {
              targets: browserSignInAsk({ site, onMac }).targets,
              intentParameters: { action: "open", site },
            },
          )
        ).decision;
      expect(await use("call:first", "shop.example.com")).toBe("ASK");
      const card = (await s.approvals()).find(({ status }) => status === "pending");
      await approve(s, card);
      const allowanceId = await s.allowances.set({
        approvalRequestId: card?.id ?? "",
        allowFor,
        days: null,
      });
      expect(await use("call:before", "shop.example.com")).toBe("ALLOW");
      await s.externalContent.mark(RUN_ID, "browser_page");
      expect(await use("call:after", "shop.example.com")).toBe(decision);
      expect(await use("call:other", "mail.example.com")).toBe("ASK");
      expect(await use("call:mac", "shop.example.com", true)).toBe("ASK");
      await s.allowances.revoke(allowanceId);
      expect(await use("call:revoked", "shop.example.com")).toBe("ASK");
    } finally {
      await s.close();
    }
  }
});

const plainStep = (row: ToolActionRow) =>
  browserStepRow(row, { signedIn: false, givesFile: false });
const signedInStep = (row: ToolActionRow) =>
  browserStepRow(row, { signedIn: true, givesFile: false });

async function browserSteps(
  s: Awaited<ReturnType<typeof setup>>,
  rowOf: (row: ToolActionRow) => ToolActionRow = plainStep,
): Promise<{
  readonly step: (
    toolCallId: string,
    element: string,
  ) => ReturnType<OwnerScopeAuthorization["authorize"]>;
  readonly card: (toolCallId: string) => ReturnType<OwnerScopeAuthorization["authorize"]>;
  readonly pending: () => Promise<GovernedApprovalRequest | undefined>;
}> {
  const row = s.registry.forTool("browser");
  if (!row) throw new Error("browser row missing");
  const frozen = new Map<string, unknown>();
  const freeze = async (key: string, value: unknown) => {
    if (!frozen.has(key)) frozen.set(key, value);
    return frozen.get(key);
  };
  const invocation = (toolCallId: string, args: RuntimeToolInvocation["arguments"]) => ({
    runId: RUN_ID,
    toolCallId,
    capabilityRef: row.capabilityRef as string,
    capabilityHandleRef: null,
    arguments: args,
    dataClassification: "private" as const,
    executionDeadlineAt: DEADLINE,
  });
  return {
    card: (toolCallId) =>
      s.ownerScope.authorize(
        invocation(toolCallId, { action: "submit", ref: "e7" }),
        browserCardRow(row, rowOf === signedInStep),
        freeze,
        undefined,
        {
          alwaysAsk: true,
          step: "browser:card",
          targets: [{ type: "browser-site", ref: "shop.example.com" }],
        },
      ),
    step: (toolCallId, element) =>
      s.ownerScope.authorize(
        invocation(toolCallId, { action: "click", ref: "e7" }),
        rowOf(row),
        freeze,
        undefined,
        {
          targets: [{ type: "browser-site", ref: "shop.example.com" }],
          intentParameters: { action: "click", ref: "e7", element },
        },
      ),
    pending: async () => (await s.approvals()).find(({ status }) => status === "pending"),
  };
}

const orderAware = async ({ action }: OwnerIntentCheckRequest) => ({
  ...EXPLICIT,
  outsideEffect: JSON.stringify(action.parameters).includes("提交订单") ? OUTSIDE : HARMLESS,
});

const CARD_WANTED = { decision: "DENY", reasonCode: "card_wanted", alternativesAllowed: true };

it("[ADR-0383] sends an order, signed in or not, back for a full card even when the owner asked for it and allowed the site for good, and one yes covers one order", async () => {
  for (const [rowOf, outsideRead] of [
    [plainStep, false],
    [plainStep, true],
    [signedInStep, false],
    [signedInStep, true],
  ] as const) {
    const check = vi.fn(orderAware);
    const s = await setup({ ownerIntent: { check } });
    try {
      if (outsideRead) await s.externalContent.mark(RUN_ID, "browser_page");
      const browser = await browserSteps(s, rowOf);
      expect((await browser.step("call:search", 'button "搜索"')).decision).toBe("ALLOW");
      expect(await browser.step("call:order", 'button "提交订单"')).toEqual(CARD_WANTED);
      expect(await browser.pending()).toBeUndefined();
      expect(check.mock.calls.every(([request]) => request.action.outsideEffectUnknown)).toBe(true);

      expect((await browser.card("call:card")).decision).toBe("ASK");
      const card = await browser.pending();
      await approve(s, card);
      await expect(
        s.allowances.set({ approvalRequestId: card?.id ?? "", allowFor: "always", days: null }),
      ).rejects.toMatchObject({ message: "ALLOWANCE_ACTION_ASKS_EVERY_TIME" });
      expect((await browser.card("call:card")).decision).toBe("ALLOW");
      expect((await browser.card("call:card-again")).decision).toBe("ASK");
    } finally {
      await s.close();
    }
  }
});

it("[ADR-0383] a harmless public browser step after reading outside pages goes ahead for a message, a schedule and an unclear wish alike, an order never does", async () => {
  for (const sourceType of ["user_message", "schedule"] as const) {
    const check = vi.fn(async (request: OwnerIntentCheckRequest) => ({
      ...(await orderAware(request)),
      verdict: "not_explicit",
    }));
    const s = await setup({
      ownerIntent: sourceType === "schedule" ? { check, words: [] } : { check },
      sourceType,
    });
    try {
      await s.externalContent.mark(RUN_ID, "browser_page");
      const browser = await browserSteps(s);
      expect((await browser.step("call:next", 'button "下一页"')).decision).toBe("ALLOW");
      expect(await browser.step("call:order", 'button "提交订单"')).toEqual(CARD_WANTED);
    } finally {
      await s.close();
    }
  }
});

it("[ADR-0285] handing a file to a site always asks, whatever the check says", async () => {
  for (const signedIn of [true, false]) {
    const check = vi.fn(async () => ({ ...EXPLICIT, outsideEffect: HARMLESS }));
    const s = await setup({ ownerIntent: { check } });
    try {
      const calls = check.mock.calls.length;
      const giving = await browserSteps(s, (row) =>
        browserStepRow(row, { signedIn, givesFile: true }),
      );
      expect((await giving.step("call:file", 'button "上传简历"')).decision).toBe("ASK");
      const file = await giving.pending();
      await expect(
        s.allowances.set({ approvalRequestId: file?.id ?? "", allowFor: "always", days: null }),
      ).rejects.toThrow();
      await approve(s, file);
      expect((await giving.step("call:file", 'button "上传简历"')).decision).toBe("ALLOW");
      expect((await giving.step("call:file-again", 'button "上传简历"')).decision).toBe("ASK");
      expect(check).toHaveBeenCalledTimes(calls);
    } finally {
      await s.close();
    }
  }
});

it("[ADR-0285] never goes ahead when nothing could tell whether a public browser step has an outside effect: an unsure answer wants a card, no answer asks as before", async () => {
  const answers: readonly (readonly [string, (() => Promise<unknown>) | undefined, string])[] = [
    ["second answer missing", async () => EXPLICIT, "ASK"],
    [
      "unsure",
      async () => ({ ...EXPLICIT, outsideEffect: { verdict: "none", confidence: 600 } }),
      "DENY",
    ],
    [
      "failed",
      async () => {
        throw new Error("down");
      },
      "ASK",
    ],
    ["no check configured", undefined, "ASK"],
  ];
  for (const [name, check, decision] of answers) {
    const s = await setup(check ? { ownerIntent: { check } } : {});
    try {
      const browser = await browserSteps(s);
      expect((await browser.step("call:step", 'button "继续"')).decision, name).toBe(decision);
    } finally {
      await s.close();
    }
  }
});

it("[ADR-0285] no registered tool that spends, sends, deletes or cannot be undone runs unasked when nothing outside was read, whatever the owner's words", async () => {
  const check = vi.fn(async (_request: OwnerIntentCheckRequest) => ({
    ...EXPLICIT,
    outsideEffect: OUTSIDE,
  }));
  const s = await setup({ ownerIntent: { check } });
  try {
    const browser = s.registry.forTool("browser");
    if (!browser) throw new Error("browser row missing");
    const rows = [...s.registry.rows, plainStep(browser)].filter(
      (row) => row.authorization === "owner_scope" && row.targetType !== "managed-task",
    );
    const mustAsk = rows.filter(
      (row) =>
        !["READ", "CREATE_OR_UPDATE"].includes(row.actionKind) ||
        !row.reversible ||
        (row.actionKind !== "READ" && row.disclosure !== "none") ||
        row.outsideEffect !== undefined,
    );
    expect(mustAsk.map(({ tool }) => tool)).toEqual(
      expect.arrayContaining(["mail_send", "app_action", "browser"]),
    );
    for (const [index, row] of mustAsk.entries()) {
      const decision = await s.ownerScope.authorize(
        {
          runId: RUN_ID,
          toolCallId: `call:row-${index}`,
          capabilityRef: row.capabilityRef as string,
          capabilityHandleRef: null,
          arguments: {},
          dataClassification: "private",
          executionDeadlineAt: DEADLINE,
        },
        row,
        async (_key, value) => value,
      );
      expect(decision, row.tool).toMatchObject(
        row.asksWithCard ? CARD_WANTED : { decision: "ASK" },
      );
    }
  } finally {
    await s.close();
  }
});

it("[ADR-0257] follows the record that won a race for the same intent, so the action and the record never disagree", async () => {
  const check = vi.fn(async (_request: OwnerIntentCheckRequest) => EXPLICIT);
  const s = await setup({ registry: notHimawariSideRegistry(), ownerIntent: { check } });
  try {
    const original = s.repository.commitStateAndEvents.bind(s.repository);
    let raced = false;
    vi.spyOn(s.repository, "commitStateAndEvents").mockImplementation(async (input) => {
      if (input.command.commandType === "authorization.owner_intent.checked" && !raced) {
        raced = true;
        await original({
          ...input,
          command: { ...input.command, commandFingerprint: "competing-writer" },
          state: {
            ...input.state,
            value: { ...(input.state.value as object), confirmed: false, checkedAt: T1 },
          },
        });
      }
      return original(input);
    });
    expect(await readOutputThenSetReminder(s, "race")).toMatchObject({
      outcome: "awaiting_approval",
    });
    expect(raced).toBe(true);
    expect(s.reminders).not.toHaveBeenCalled();
    const [pending] = await s.approvals();
    const record = await s.repository.readScopedState(
      OWNER_ID,
      AGENT_ID,
      `owner-intent-check:${(pending?.intentSnapshot as GovernedActionIntent).id}`,
    );
    expect(record?.value).toMatchObject({ confirmed: false });
  } finally {
    await s.close();
  }
});

it("[ADR-0257] still asks the owner when the check says no, is unsure, is not confident, quotes words the owner never said, fails, or times out", async () => {
  const cases: readonly [string, () => Promise<unknown>][] = [
    ["no", async () => ({ ...EXPLICIT, verdict: "not_explicit" })],
    ["unsure", async () => ({ ...EXPLICIT, verdict: "unsure" })],
    ["low", async () => ({ ...EXPLICIT, confidence: 899 })],
    ["forged", async () => ({ ...EXPLICIT, quote: "请把会议改到下周" })],
    ["overlong", async () => ({ ...EXPLICIT, quote: "好".repeat(401) })],
    ["malformed", async () => "explicit"],
    [
      "failed",
      async () => {
        throw new Error("MODEL_DOWN");
      },
    ],
    [
      "slow",
      async () => {
        throw new JudgmentFailure("TIMED_OUT");
      },
    ],
  ];
  for (const [name, check] of cases) {
    const s = await setup({
      registry: notHimawariSideRegistry(),
      ownerIntent: { check },
    });
    try {
      expect(await readOutputThenSetReminder(s, name), name).toMatchObject({
        outcome: "awaiting_approval",
      });
      expect(s.reminders, name).not.toHaveBeenCalled();
      const [pending] = await s.approvals();
      expect(pending?.policyAuthorization, name).toBeUndefined();
      expect(
        (pending?.intentSnapshot as GovernedActionIntent).deterministicFacts.map(
          ({ code }) => code,
        ),
        name,
      ).toEqual(["context_external_content", "run_source_user_message"]);
      const record = await s.repository.readScopedState(
        OWNER_ID,
        AGENT_ID,
        `owner-intent-check:${(pending?.intentSnapshot as GovernedActionIntent).id}`,
      );
      expect(record?.value, name).toMatchObject({
        confirmed: false,
        ...(name === "slow" ? { reason: "check_timed_out" } : {}),
      });
    } finally {
      await s.close();
    }
  }
}, 60_000);

it("[ADR-0257] does not ask the check at all without outside content, for a standing rule, or for a scheduled run, and asks with no owner words as unconfirmed", async () => {
  const check = vi.fn(async (_request: OwnerIntentCheckRequest) => EXPLICIT);
  const s = await setup({
    registry: notHimawariSideRegistry(standingRuleRegistry().rows),
    ownerIntent: { check },
  });
  try {
    expect(
      await s.tools.execute(
        s.call("reminder.set", "call:plain", { text: "交周报", due: "2026-11-13T15:00" }),
      ),
    ).toMatchObject({ outcome: "succeeded" });
    await s.tools.execute(s.call(MAIL_READ_CAPABILITY_REF, "call:output:rule", OUTSIDE_MAIL));
    expect(
      await s.tools.execute(s.call("memory.save", "call:rule", { text: "以后账单邮件都提醒我" })),
    ).toMatchObject({ outcome: "awaiting_approval" });
    expect(check).not.toHaveBeenCalled();
  } finally {
    await s.close();
  }
  const scheduled = await setup({
    registry: notHimawariSideRegistry(),
    sourceType: "schedule",
    ownerIntent: { check },
  });
  try {
    await scheduled.tools.execute(
      scheduled.call(MAIL_READ_CAPABILITY_REF, "call:output:sch", OUTSIDE_MAIL),
    );
    expect(
      await scheduled.tools.execute(
        scheduled.call("reminder.set", "call:sch", { text: "改会议", due: "2026-11-13T15:00" }),
      ),
    ).toMatchObject({ outcome: "awaiting_approval" });
    expect(scheduled.reminders).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
  } finally {
    await scheduled.close();
  }
  const silent = await setup({
    registry: notHimawariSideRegistry(),
    ownerIntent: { check, words: [] },
  });
  try {
    expect(await readOutputThenSetReminder(silent, "silent")).toMatchObject({
      outcome: "awaiting_approval",
    });
    expect(check).not.toHaveBeenCalled();
  } finally {
    await silent.close();
  }
});

it("[ADR-0257] keeps asking when the owner switched the confirmed-intent rule to ask first", async () => {
  const check = vi.fn(async (_request: OwnerIntentCheckRequest) => EXPLICIT);
  const s = await setup({ registry: notHimawariSideRegistry(), ownerIntent: { check } });
  try {
    const switches = new BuiltInActionRuleSwitches({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      state: s.repository,
      authority: () => SERVICE_AUTHORITY.lease,
      clock: s.clock,
    });
    await switches.setAskFirst(ACTION_RULE_IDS.preauthorizeOwnerIntentConfirmed, true);
    expect(await readOutputThenSetReminder(s, "off")).toMatchObject({
      outcome: "awaiting_approval",
    });
    expect(s.reminders).not.toHaveBeenCalled();
  } finally {
    await s.close();
  }
});

it("[ADR-0285] after outside content, a yes for this task stops asking for the same action in this conversation until it is taken back", async () => {
  const s = await setup({ registry: standingRuleRegistry() });
  try {
    const output = s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL);
    expect(await s.tools.execute(output)).toMatchObject({ outcome: "succeeded" });
    const first = s.call("memory.save", "call:rule-1", { text: "以后账单邮件都提醒我" });
    expect(await s.tools.execute(first)).toMatchObject({ outcome: "awaiting_approval" });
    const [pending] = await s.approvals();
    await approve(s, pending);
    const allowanceId = await s.allowances.set({
      approvalRequestId: pending?.id ?? "",
      allowFor: "this_task",
      days: null,
    });
    expect(await s.tools.execute(first)).toMatchObject({ outcome: "succeeded" });

    const second = s.call("memory.save", "call:rule-2", { text: "以后快递邮件都提醒我" });
    expect(await s.tools.execute(second)).toMatchObject({ outcome: "succeeded" });
    expect(s.memoryWrites).toHaveBeenCalledTimes(2);
    expect(
      (await s.approvals()).filter(
        ({ policyAuthorization }) => policyAuthorization?.key === `owner-allowance:${allowanceId}`,
      ),
    ).toHaveLength(1);
    const audit = await s.repository.auditLedger().listByAgent(AGENT_ID, null);
    expect(audit.map(({ action }) => action)).toContain("authorization.owner_allowance.used");
    expect(await s.allowances.list()).toEqual([
      expect.objectContaining({
        allowanceId,
        allowFor: "this_task",
        threadId: "thread-capability-invocation",
        threadTitle: "订酒店 给大阪那家",
        expiresAt: null,
      }),
    ]);

    await expect(
      s.allowances.execute({
        type: "approval.allowance.revoke",
        payload: { allowanceId: "allowance:missing" },
      } as Parameters<typeof s.allowances.execute>[0]),
    ).rejects.toThrow("ALLOWANCE_NOT_FOUND");
    expect(await s.allowances.list()).toHaveLength(1);
    expect(
      await s.allowances.execute({
        type: "approval.allowance.revoke",
        payload: { allowanceId },
      } as Parameters<typeof s.allowances.execute>[0]),
    ).toEqual({ resultRef: allowanceId, replayed: false });
    expect(await s.allowances.list()).toEqual([]);
    const third = s.call("memory.save", "call:rule-3", { text: "以后会议邮件都提醒我" });
    expect(await s.tools.execute(third)).toMatchObject({ outcome: "awaiting_approval" });
    expect(s.memoryWrites).toHaveBeenCalledTimes(2);
  } finally {
    await s.close();
  }
});

it("[ADR-0285] a yes from now on stops asking for the same action, but no longer counts once outside content was read", async () => {
  const s = await setup({ rules: [] });
  try {
    const first = s.call("reminder.set", "call:a", { text: "交周报", due: "2026-11-13T15:00" });
    expect(await s.tools.execute(first)).toMatchObject({ outcome: "awaiting_approval" });
    const [pending] = await s.approvals();
    await approve(s, pending);
    const given = await s.allowances.execute({
      type: "approval.allowance.set",
      payload: { approvalRequestId: pending?.id ?? "", allowFor: "always", days: null },
    } as Parameters<typeof s.allowances.execute>[0]);
    expect(given).toMatchObject({ replayed: false });
    expect(await s.allowances.list()).toEqual([
      expect.objectContaining({ allowFor: "always", threadId: null, threadTitle: null }),
    ]);
    const second = s.call("reminder.set", "call:b", { text: "交月报", due: "2026-11-14T15:00" });
    expect(await s.tools.execute(second)).toMatchObject({ outcome: "succeeded" });

    const output = s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL);
    expect(await s.tools.execute(output)).toMatchObject({ outcome: "succeeded" });
    const third = s.call("reminder.set", "call:c", { text: "改会议", due: "2026-11-15T15:00" });
    expect(await s.tools.execute(third)).toMatchObject({ outcome: "awaiting_approval" });
    expect(s.reminders).toHaveBeenCalledTimes(1);
  } finally {
    await s.close();
  }
});

it("[ADR-0285] a yes for some days asks again once the days are over", async () => {
  const s = await setup({ rules: [] });
  try {
    const first = s.call("reminder.set", "call:a", { text: "交周报", due: "2026-11-13T15:00" });
    expect(await s.tools.execute(first)).toMatchObject({ outcome: "awaiting_approval" });
    const [pending] = await s.approvals();
    await approve(s, pending);
    await s.allowances.set({ approvalRequestId: pending?.id ?? "", allowFor: "days", days: 7 });
    const later = (call: RuntimeToolInvocation): RuntimeToolInvocation => ({
      ...call,
      executionDeadlineAt: new Date(Date.parse(T1) + 30 * 86_400_000).toISOString(),
    });
    s.advance(6 * 86_400_000);
    const inside = later(
      s.call("reminder.set", "call:b", { text: "交月报", due: "2026-11-20T15:00" }),
    );
    expect(await s.tools.execute(inside)).toMatchObject({ outcome: "succeeded" });
    s.advance(2 * 86_400_000);
    expect(await s.allowances.list()).toEqual([]);
    const after = later(
      s.call("reminder.set", "call:c", { text: "交年报", due: "2026-11-25T15:00" }),
    );
    expect(await s.tools.execute(after)).toMatchObject({ outcome: "awaiting_approval" });
  } finally {
    await s.close();
  }
});

it("[ADR-0285] the owner's day count, not a fixed 7, decides when a yes for some days runs out", async () => {
  const s = await setup({ rules: [] });
  try {
    expect(await s.allowances.days()).toBe(7);
    await s.allowances.execute({
      type: "approval.allowance.days.set",
      payload: { days: 3 },
    } as Parameters<typeof s.allowances.execute>[0]);
    expect(await s.allowances.days()).toBe(3);
    const first = s.call("reminder.set", "call:a", { text: "交周报", due: "2026-11-13T15:00" });
    expect(await s.tools.execute(first)).toMatchObject({ outcome: "awaiting_approval" });
    const [pending] = await s.approvals();
    await approve(s, pending);
    await s.allowances.set({ approvalRequestId: pending?.id ?? "", allowFor: "days", days: null });
    const [given] = await s.allowances.list();
    expect(given?.expiresAt).toBe(new Date(Date.parse(T1) + 3 * 86_400_000).toISOString());
    const later = (call: RuntimeToolInvocation): RuntimeToolInvocation => ({
      ...call,
      executionDeadlineAt: new Date(Date.parse(T1) + 30 * 86_400_000).toISOString(),
    });
    s.advance(4 * 86_400_000);
    const after = later(
      s.call("reminder.set", "call:b", { text: "交月报", due: "2026-11-20T15:00" }),
    );
    expect(await s.tools.execute(after)).toMatchObject({ outcome: "awaiting_approval" });
  } finally {
    await s.close();
  }
});

it("[ADR-0285] REVERSE: a day count outside 1 to 90 is refused and the saved count stays", async () => {
  const s = await setup({ rules: [] });
  try {
    await s.allowances.setDays(30);
    await expect(s.allowances.setDays(0)).rejects.toThrow("ALLOWANCE_DAYS_INVALID");
    await expect(s.allowances.setDays(91)).rejects.toThrow("ALLOWANCE_DAYS_INVALID");
    await expect(s.allowances.setDays(2.5)).rejects.toThrow("ALLOWANCE_DAYS_INVALID");
    expect(await s.allowances.days()).toBe(30);
  } finally {
    await s.close();
  }
});

it("[ADR-0285] REVERSE: a yes that covered something else, or came from a rule rather than the owner, gives no standing permission", async () => {
  const s = await setup({ registry: standingRuleRegistry() });
  try {
    const reminder = s.call("reminder.set", "call:a", { text: "交周报", due: "2026-11-13T15:00" });
    expect(await s.tools.execute(reminder)).toMatchObject({ outcome: "succeeded" });
    const [preauthorized] = await s.approvals();
    await expect(
      s.allowances.set({
        approvalRequestId: preauthorized?.id ?? "",
        allowFor: "always",
        days: null,
      }),
    ).rejects.toMatchObject({ message: "ALLOWANCE_APPROVAL_NOT_OWNER_APPROVED" });
    await expect(
      s.allowances.set({ approvalRequestId: "approval:missing", allowFor: "always", days: null }),
    ).rejects.toMatchObject({ message: "ALLOWANCE_APPROVAL_NOT_FOUND" });

    const output = s.call(MAIL_READ_CAPABILITY_REF, "call:output", OUTSIDE_MAIL);
    expect(await s.tools.execute(output)).toMatchObject({ outcome: "succeeded" });
    const rule = s.call("memory.save", "call:rule-1", { text: "以后账单邮件都提醒我" });
    expect(await s.tools.execute(rule)).toMatchObject({ outcome: "awaiting_approval" });
    const pending = (await s.approvals()).find(({ status }) => status === "pending");
    await expect(
      s.allowances.set({ approvalRequestId: pending?.id ?? "", allowFor: "this_task", days: null }),
    ).rejects.toMatchObject({ message: "ALLOWANCE_APPROVAL_NOT_OWNER_APPROVED" });
    await approve(s, pending);
    await expect(
      s.allowances.set({ approvalRequestId: pending?.id ?? "", allowFor: "days", days: 0 }),
    ).rejects.toMatchObject({ message: "ALLOWANCE_DAYS_INVALID" });
    await s.allowances.set({
      approvalRequestId: pending?.id ?? "",
      allowFor: "this_task",
      days: null,
    });
    const reminderAfter = s.call("reminder.cancel", "call:cancel", { reminderId: "reminder:a" });
    expect(await s.tools.execute(reminderAfter)).toMatchObject({ outcome: "awaiting_approval" });
  } finally {
    await s.close();
  }
});

it("[ADR-0285] spending money, credential changes and actions that need the owner present only ever get a one-time yes", async () => {
  const base = {
    contractVersion: "authorization.v2",
    id: "owner-scope:x",
    threadId: "thread-a",
    estimatedCostMicros: 0,
    actionKind: "CREATE_OR_UPDATE",
    credentialOrAccessChange: false,
    deterministicFacts: [],
    targets: [],
  };
  const approval = (intent: Record<string, unknown>) => ({
    id: "approval:x",
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    status: "approved",
    intentSnapshot: { ...base, ...intent },
  });
  for (const [intent, code] of [
    [{ estimatedCostMicros: 12_800 }, "ALLOWANCE_SPENDING_ONCE_ONLY"],
    [{ actionKind: "PURCHASE_OR_FUNDS" }, "ALLOWANCE_SPENDING_ONCE_ONLY"],
    [{ credentialOrAccessChange: true }, "ALLOWANCE_CREDENTIAL_ONCE_ONLY"],
    [
      { deterministicFacts: [{ code: "owner_presence_required" }] },
      "ALLOWANCE_OWNER_PRESENCE_ONCE_ONLY",
    ],
    [{ targets: [{ type: "browser-hand-over", ref: "owner" }] }, "ALLOWANCE_HAND_OVER_ONCE_ONLY"],
    [{ id: "coding:x" }, "ALLOWANCE_ACTION_ASKS_EVERY_TIME"],
  ] as const) {
    const allowances = new OwnerAllowances({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      state: {
        readScopedState: async () => {
          throw new Error("unexpected read");
        },
        commitStateAndEvents: async () => {
          throw new Error("unexpected write");
        },
      },
      store: { getApproval: async () => approval(intent) as never },
      authority: () => SERVICE_AUTHORITY.lease,
      clock: { now: () => T1 },
    });
    await expect(
      allowances.set({ approvalRequestId: "approval:x", allowFor: "this_task", days: null }),
    ).rejects.toMatchObject({ message: code });
  }
});

it("[ADR-0285] a yes whose settings entry could not be written never takes effect, and saving again lists it", async () => {
  const intent = {
    contractVersion: "authorization.v2",
    id: "owner-scope:x",
    threadId: "thread-a",
    capabilityRef: "reminder",
    operation: "reminder.cancel",
    actionKind: "CREATE_OR_UPDATE",
    disclosure: "NONE",
    sideEffect: "WRITE",
    recipients: [],
    targets: [],
    estimatedCostMicros: 0,
    credentialOrAccessChange: false,
    deterministicFacts: [],
  };
  const records = new Map<string, { value: Record<string, unknown>; revision: number }>();
  let indexDown = true;
  const allowances = new OwnerAllowances({
    configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
    state: {
      readScopedState: async (_owner, _agent, key) => records.get(key) as never,
      commitStateAndEvents: async (input) => {
        const { key, expectedRevision, value } = input.state;
        if (indexDown && key === "owner-allowances:index") throw new Error("STATE_WRITE_DOWN");
        if ((records.get(key)?.revision ?? null) !== expectedRevision)
          throw new Error("unexpected revision");
        records.set(key, {
          value: value as Record<string, unknown>,
          revision: (expectedRevision ?? 0) + 1,
        });
        return undefined as never;
      },
    },
    store: {
      getApproval: async () =>
        ({
          id: "approval:x",
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          status: "approved",
          intentSnapshot: intent,
        }) as never,
    },
    authority: () => SERVICE_AUTHORITY.lease,
    clock: { now: () => T1 },
  });
  await expect(
    allowances.set({ approvalRequestId: "approval:x", allowFor: "always", days: null }),
  ).rejects.toThrow("STATE_WRITE_DOWN");
  expect(await allowances.match(intent as never)).toBeUndefined();
  expect(await allowances.list()).toEqual([]);
  indexDown = false;
  const id = await allowances.set({
    approvalRequestId: "approval:x",
    allowFor: "always",
    days: null,
  });
  expect(await allowances.match(intent as never)).toBeDefined();
  expect((await allowances.list()).map(({ allowanceId }) => allowanceId)).toEqual([id]);
});

it("[ADR-0285] a take-back that lands while the same yes is being saved again leaves nothing in effect that settings cannot show", async () => {
  const intent = {
    contractVersion: "authorization.v2",
    id: "owner-scope:x",
    threadId: "thread-a",
    capabilityRef: "reminder",
    operation: "reminder.cancel",
    actionKind: "CREATE_OR_UPDATE",
    disclosure: "NONE",
    sideEffect: "WRITE",
    recipients: [],
    targets: [],
    estimatedCostMicros: 0,
    credentialOrAccessChange: false,
    deterministicFacts: [],
  };
  const records = new Map<string, { value: Record<string, unknown>; revision: number }>();
  let takeBackDuringRead: (() => Promise<void>) | null = null;
  const allowances: OwnerAllowances = new OwnerAllowances({
    configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
    state: {
      readScopedState: async (_owner, _agent, key) => {
        const takeBack = takeBackDuringRead;
        if (takeBack && key !== "owner-allowances:index") {
          takeBackDuringRead = null;
          await takeBack();
        }
        return records.get(key) as never;
      },
      commitStateAndEvents: async (input) => {
        const { key, expectedRevision, value } = input.state;
        if ((records.get(key)?.revision ?? null) !== expectedRevision)
          throw new Error("unexpected revision");
        records.set(key, {
          value: value as Record<string, unknown>,
          revision: (expectedRevision ?? 0) + 1,
        });
        return undefined as never;
      },
    },
    store: {
      getApproval: async () =>
        ({
          id: "approval:x",
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          status: "approved",
          intentSnapshot: intent,
        }) as never,
    },
    authority: () => SERVICE_AUTHORITY.lease,
    clock: { now: () => T1 },
  });
  const id = await allowances.set({
    approvalRequestId: "approval:x",
    allowFor: "always",
    days: null,
  });
  takeBackDuringRead = () => allowances.revoke(id);
  await allowances.set({ approvalRequestId: "approval:x", allowFor: "days", days: 3 });
  expect(takeBackDuringRead).toBeNull();
  expect(await allowances.list()).toEqual([]);
  expect(await allowances.match(intent as never)).toBeUndefined();
});

it("[ADR-0322] writes what Himawari is about to do before it runs and how it ended after, and leaves reads out", async () => {
  const s = await setup();
  try {
    const ledger = s.repository.actionLedger();
    let seenBeforeRun: unknown;
    s.reminders.mockImplementationOnce(async () => {
      seenBeforeRun = await ledger.list({ ownerId: OWNER_ID, agentId: AGENT_ID, limit: 10 });
      return { created: true, reminderId: "reminder:a" };
    });
    const set = s.call("reminder.set", "call:ledger", { text: "交周报", due: "2026-11-13T15:00" });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "succeeded" });
    expect(seenBeforeRun).toMatchObject([{ state: "started", toolCallId: "call:ledger" }]);
    await s.tools.execute(set);
    await s.tools.execute(s.call("reminder.list", "call:list", {}));
    const entries = await ledger.list({ ownerId: OWNER_ID, agentId: AGENT_ID, limit: 10 });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      runId: RUN_ID,
      toolCallId: "call:ledger",
      step: null,
      tool: "reminder_create",
      threadId: "thread-capability-invocation",
      undo: "program",
      state: "done",
      basis: "rule",
      basisRef: ACTION_RULE_IDS.preauthorizeOwnerData,
      errorCode: null,
      detail: {
        zh: "建提醒: 交周报",
        en: "Set reminder: 交周报",
        ja: "リマインダーを作成: 交周报",
      },
    });
    expect(entries[0]?.startedAt).not.toBeNull();
    expect(entries[0]?.settledAt).not.toBeNull();
  } finally {
    await s.close();
  }
});

it("[ADR-0322] an action waiting for the owner stays out of the list until it is approved, then shows who allowed it", async () => {
  const s = await setup({ rules: [] });
  try {
    const ledger = s.repository.actionLedger();
    const set = s.call("reminder.set", "call:wait", { text: "交周报", due: "2026-11-13T15:00" });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "awaiting_approval" });
    expect(await ledger.list({ ownerId: OWNER_ID, agentId: AGENT_ID, limit: 10 })).toEqual([]);
    const [pending] = await s.approvals();
    const id = (pending?.intentSnapshot as GovernedActionIntent).id;
    expect(await ledger.get({ ownerId: OWNER_ID, agentId: AGENT_ID, id })).toMatchObject({
      state: "asked",
      basis: null,
    });
    await approve(s, pending);
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "succeeded" });
    const [entry] = await ledger.list({ ownerId: OWNER_ID, agentId: AGENT_ID, limit: 10 });
    expect(entry).toMatchObject({ id, state: "done", basis: "approved" });
    expect(entry?.basisRef).toEqual(expect.any(String));
  } finally {
    await s.close();
  }
});

it("[ADR-0322] a failed action is written down as not done with its error", async () => {
  const s = await setup();
  try {
    s.reminders.mockImplementationOnce(async () => {
      throw new Error("REMINDER_DOWN");
    });
    const set = s.call("reminder.set", "call:fail", { text: "交周报", due: "2026-11-13T15:00" });
    expect(await s.tools.execute(set)).toMatchObject({ outcome: "failed" });
    const [entry] = await s.repository
      .actionLedger()
      .list({ ownerId: OWNER_ID, agentId: AGENT_ID, limit: 10 });
    expect(entry).toMatchObject({ state: "not_done", errorCode: expect.any(String) });
  } finally {
    await s.close();
  }
});

it("[ADR-0322] every registered action with consequences gets exactly one entry at the exit, and nothing else does", async () => {
  const s = await setup({ rules: [] });
  try {
    const ledger = s.repository.actionLedger();
    const listed = s.registry.rows.filter(
      (row) =>
        row.authorization === "owner_scope" &&
        row.capabilityRef !== null &&
        row.undo !== undefined &&
        row.undo !== "not_listed",
    );
    expect(listed.length).toBeGreaterThan(0);
    for (const row of s.registry.rows) {
      if (row.authorization !== "owner_scope" || row.capabilityRef === null) continue;
      const toolCallId = `call:every:${row.tool}`;
      const invocation = s.call(row.capabilityRef, toolCallId, {});
      await s.ownerScope.authorize(invocation, row, async (_key, value) => value);
      await s.ownerScope.authorize(invocation, row, async (_key, value) => value);
      const database = openQualifiedDatabase(path.join(s.stateRoot, "product.sqlite"));
      const rows = database
        .prepare("SELECT state, undo, tool FROM action_ledger WHERE tool_call_id = ?")
        .all(toolCallId) as { state: string; undo: string; tool: string }[];
      database.close();
      if (listed.includes(row)) {
        expect(rows, row.tool).toEqual([{ state: "asked", undo: row.undo, tool: row.tool }]);
      } else expect(rows, row.tool).toEqual([]);
    }
    expect(await ledger.list({ ownerId: OWNER_ID, agentId: AGENT_ID, limit: 200 })).toEqual([]);
  } finally {
    await s.close();
  }
});

it("[ADR-0322] the list cannot be deleted or rewritten, only moved forward", async () => {
  const s = await setup();
  try {
    const set = s.call("reminder.set", "call:locked", { text: "交周报", due: "2026-11-13T15:00" });
    await s.tools.execute(set);
    const database = openQualifiedDatabase(path.join(s.stateRoot, "product.sqlite"));
    try {
      expect(() => database.prepare("DELETE FROM action_ledger").run()).toThrow(
        "ACTION_LEDGER_APPEND_ONLY",
      );
      expect(() =>
        database.prepare("UPDATE action_ledger SET state = 'started', settled_at = NULL").run(),
      ).toThrow("ACTION_LEDGER_APPEND_ONLY");
      expect(() =>
        database
          .prepare('UPDATE action_ledger SET detail = \'{"zh":"a","en":"a","ja":"a"}\'')
          .run(),
      ).toThrow("ACTION_LEDGER_APPEND_ONLY");
    } finally {
      database.close();
    }
  } finally {
    await s.close();
  }
});

it("[ADR-0322] every one-tap undo in the registry has an undo handler, and a row claiming one without a handler stops the service from starting", () => {
  const handlers = actionUndoHandlers({
    memory: {} as never,
    memoryImports: {} as never,
    reminders: {} as never,
    tasks: { conditions: {} } as never,
    devices: {} as never,
    settings: {} as never,
    files: {} as never,
    owed: {} as never,
    skills: {} as never,
  });
  expect(new Set(handlers.keys())).toEqual(ONE_TAP_UNDO_CAPABILITY_REFS);
  const oneTap = productionToolActionRegistry().rows.filter(({ undo }) => undo === "program");
  expect(oneTap.length).toBeGreaterThan(0);
  for (const row of oneTap) expect(handlers.has(row.capabilityRef ?? ""), row.tool).toBe(true);
  const reminder = PRODUCTION_TOOL_ACTION_ROWS.find(({ tool }) => tool === "reminder_create");
  if (!reminder) throw new Error("reminder_create row expected");
  expect(() =>
    productionToolActionRegistry([
      { ...reminder, tool: "note_pin", capabilityRef: "note.pin", undo: "program" },
    ]),
  ).toThrow(ToolActionRegistryError);
  expect(() =>
    productionToolActionRegistry([
      { ...reminder, tool: "note_pin", capabilityRef: "note.pin", undo: "assisted" },
    ]),
  ).not.toThrow();
});
