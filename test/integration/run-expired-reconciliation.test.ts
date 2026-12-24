import { rm } from "node:fs/promises";
import path from "node:path";
import type { PayloadRef, RunArtifactKey } from "@himawari-agent/application";
import { createRunExecutionLeaseId } from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  type SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { describe, expect, it } from "vitest";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_AUTHORITY,
  T0,
  T1,
  T2,
} from "../fixtures/sqlite-capability-invocation-fixture.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

type Database = ReturnType<typeof openQualifiedDatabase>;
type ModelStatus = "reserved" | "started" | "unknown" | "settled" | "released";
type PreviousHolder = "none" | "token" | "epoch";

const THREAD_ID = "thread-capability-invocation";
const CONSUMER_ID = "expiry-consumer";
const BUDGET_ACCOUNT_ID = `run:${RUN_ID}`;
const ESTIMATED_COST_MICROS = 169_661;
const TOOL_RESULT_UNKNOWN = "RUNTIME_TOOL_RESULT_UNKNOWN";
const DEADLINE_EXCEEDED = "RUN_EXECUTION_DEADLINE_EXCEEDED";
const WORDS_WHEN_EXPIRED = "words-when-expired" as PayloadRef;
const EXTENDED_DEADLINE = new Date(Date.parse(T2) + 60_000).toISOString();
const LEASE_EXPIRES_AT = new Date(Date.parse(EXTENDED_DEADLINE) + 30_000).toISOString();

interface ExpiryModel {
  readonly status: ModelStatus;
  readonly reasonCode?: string;
  readonly previousHolder?: PreviousHolder;
}

function insertModelInvocation(database: Database, model: ExpiryModel) {
  const { status } = model;
  const reasonCode = model.reasonCode ?? null;
  const previousHolder = model.previousHolder ?? "none";
  const current = {
    id: SERVICE_AUTHORITY.lease.leaseId as string,
    deploymentId: SERVICE_AUTHORITY.product.deploymentId as string,
    epoch: SERVICE_AUTHORITY.product.authorityEpoch,
    token: SERVICE_AUTHORITY.product.fencingToken,
  };
  const holder =
    previousHolder === "none"
      ? current
      : {
          ...current,
          id: "previous-authority-lease",
          epoch: current.epoch + (previousHolder === "epoch" ? 1 : 0),
          token: current.token + (previousHolder === "token" ? 1 : 0),
        };
  if (previousHolder !== "none")
    database
      .prepare(
        `INSERT INTO authority_leases(id,owner_id,agent_id,deployment_id,holder_id,authority_epoch,
          fencing_token,acquired_at,expires_at,released_at)
        VALUES(?,?,?,?,'previous-holder',?,?,?,?,?)`,
      )
      .run(
        holder.id,
        OWNER_ID,
        AGENT_ID,
        holder.deploymentId,
        holder.epoch,
        holder.token,
        T1,
        T1,
        T1,
      );
  const holdsBudget = ["reserved", "started", "unknown"].includes(status);
  const startedAt = ["reserved", "released"].includes(status) ? null : T1;
  const observedAt = status === "unknown" ? T1 : null;
  const settledAt = status === "settled" ? T1 : null;
  const actualCostMicros = status === "settled" ? 0 : null;
  database
    .prepare(
      `INSERT INTO model_budget_accounts(owner_id,agent_id,account_id,parent_kind,run_id,
        data_classification,reserved_cost_micros,spent_cost_micros,status,revision)
      VALUES(?,?,?,'run',?,'private',?,0,?,1)`,
    )
    .run(
      OWNER_ID,
      AGENT_ID,
      BUDGET_ACCOUNT_ID,
      RUN_ID,
      holdsBudget ? ESTIMATED_COST_MICROS : 0,
      status === "unknown" ? "reconcile_required" : "active",
    );
  database
    .prepare(
      `INSERT INTO model_budget_allocations(owner_id,agent_id,account_id,operation_key,model_ref,
        data_classification,estimated_cost_micros,actual_cost_micros,status,reserved_at,started_at,
        observed_at,settled_at,reason_code)
      VALUES(?,?,?,'expiry-budget-operation','model-ref','private',?,?,?,?,?,?,?,?)`,
    )
    .run(
      OWNER_ID,
      AGENT_ID,
      BUDGET_ACCOUNT_ID,
      ESTIMATED_COST_MICROS,
      actualCostMicros,
      status,
      T1,
      startedAt,
      observedAt,
      settledAt,
      reasonCode,
    );
  database.pragma("foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO model_invocation_identities (
        owner_id,agent_id,run_id,logical_slot,sequence,invocation_id,model_ref,provider,model,
        data_classification,source,ordinal,pricing_input,pricing_output,pricing_cache_read,
        pricing_cache_write,pricing_fingerprint,estimated_cost_micros,budget_account_id,
        budget_operation_key,authority_lease_id,authority_deployment_id,authority_epoch,
        authority_fencing_token,execution_lease_id,execution_expected_lease_revision,
        execution_authority_lease_id,execution_authority_fencing_token,execution_deployment_id,
        execution_authority_epoch,execution_fencing_token,execution_consumer_id,status,
        reserved_at,started_at,observed_at,settled_at,released_at,actual_cost_micros,reason_code
      ) VALUES (?,?,?,'main',1,'expiry-model-invocation','model-ref','provider','model',
        'private','model-port',1,0,0,0,0,'fingerprint',?,?,'expiry-budget-operation',?,?,?,?,
        'expiry-model-lease',0,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      OWNER_ID,
      AGENT_ID,
      RUN_ID,
      ESTIMATED_COST_MICROS,
      BUDGET_ACCOUNT_ID,
      holder.id,
      holder.deploymentId,
      holder.epoch,
      holder.token,
      holder.id,
      holder.token,
      holder.deploymentId,
      holder.epoch,
      holder.token,
      CONSUMER_ID,
      status,
      T1,
      startedAt,
      observedAt,
      settledAt,
      status === "released" ? T1 : null,
      actualCostMicros,
      reasonCode,
    );
  database.pragma("foreign_keys = ON");
}

describe.each(["worker", "direct"] as const)(
  "expired Run reconciliation through %s",
  (execution) => {
    useSqliteContractExecution(execution);

    async function withExpiredRun(
      options: { readonly diagnosticCode: string; readonly model?: ExpiryModel },
      verify: (fixture: Awaited<ReturnType<typeof openExpiredRun>>) => Promise<void>,
    ) {
      const fixture = await openExpiredRun(options);
      try {
        await verify(fixture);
      } finally {
        fixture.database.close();
        await fixture.repository.close();
        await rm(fixture.stateRoot, { recursive: true, force: true });
      }
    }

    async function openExpiredRun(options: {
      readonly diagnosticCode: string;
      readonly model?: ExpiryModel;
    }) {
      const opened = await openRepository();
      const repository: SqliteProductStateRepository = opened.repository;
      const database = openQualifiedDatabase(path.join(opened.stateRoot, "product.sqlite"));
      const scope = [
        OWNER_ID,
        AGENT_ID,
        SERVICE_AUTHORITY.product,
        SERVICE_AUTHORITY.lease,
        CONSUMER_ID,
      ] as const;
      const protector = new EnvelopePayloadProtector({
        keys: new InMemoryDevelopmentSecretSource({
          "expiry-test@v1": new Uint8Array(32).fill(42),
        }),
        activeKey: { keyRef: "expiry-test", kekVersion: "v1", dekVersion: "dek-v1" },
      });
      const frozenInput = await protector.protect({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        ref: "expired-run-input",
        dataClassification: "private",
        contentType: "application/json",
        createdAt: T1,
        plaintext: Buffer.from(
          JSON.stringify({ version: "run-execution-input.v2", deadlineAt: T2 }),
        ),
      });
      await repository.runPayloadArtifactPort(OWNER_ID, AGENT_ID, SERVICE_AUTHORITY).commit({
        runId: RUN_ID,
        purpose: "context",
        operationKey: "run-execution-input:v1" as RunArtifactKey,
        payload: frozenInput,
      });
      database
        .prepare(
          `INSERT INTO run_execution_leases(owner_id,agent_id,run_id,revision,authority_lease_id,
          deployment_id,authority_epoch,fencing_token,consumer_id,execution_lease_id,claimed_at,
          initial_expires_at,expires_at,released_at)
        VALUES(?,?,?,1,?,?,?,?,'first-consumer','first-execution-lease',?,?,?,?)`,
        )
        .run(
          OWNER_ID,
          AGENT_ID,
          RUN_ID,
          SERVICE_AUTHORITY.lease.leaseId,
          SERVICE_AUTHORITY.product.deploymentId,
          SERVICE_AUTHORITY.product.authorityEpoch,
          SERVICE_AUTHORITY.product.fencingToken,
          T0,
          T2,
          T2,
          T1,
        );
      database
        .prepare("UPDATE runs SET status='reconciling_external_result',revision=10 WHERE id=?")
        .run(RUN_ID);
      database
        .prepare(
          `INSERT INTO run_coordination_checkpoints(run_id,owner_id,agent_id,revision,phase,
          context_ref,runtime_event_count,diagnostic_code,updated_at)
        VALUES(?,?,?,1,'reconciling_external_result','payload-capability-invocation-trigger',1,?,?)`,
        )
        .run(RUN_ID, OWNER_ID, AGENT_ID, options.diagnosticCode, T1);
      if (options.model) insertModelInvocation(database, options.model);
      const all = (sql: string, ...values: unknown[]) =>
        database.prepare(sql).all(...values) as Record<string, unknown>[];
      const state = () => ({
        run: all("SELECT status,revision FROM runs WHERE id=?", RUN_ID)[0],
        thread: all("SELECT id,revision,updated_at FROM threads WHERE id=?", THREAD_ID)[0],
        commands: all("SELECT * FROM command_results WHERE state_key=? ORDER BY id", RUN_ID),
        events: all("SELECT * FROM reliable_events WHERE topic='run.failed' ORDER BY id"),
        gatewayEvents: all(
          "SELECT * FROM thread_gateway_events WHERE thread_id=? ORDER BY cursor_sequence",
          THREAD_ID,
        ),
        checkpoint: all(
          `SELECT phase,terminal_status,revision,diagnostic_code,context_ref
          FROM run_coordination_checkpoints WHERE run_id=?`,
          RUN_ID,
        )[0],
        lease: all("SELECT * FROM run_execution_leases WHERE run_id=?", RUN_ID)[0],
        models: all(
          `SELECT status,reason_code,settled_at,actual_cost_micros,estimated_cost_micros
          FROM model_invocation_identities ORDER BY invocation_id`,
        ),
        budgetAccounts: all(
          `SELECT account_id,status,reserved_cost_micros,spent_cost_micros
          FROM model_budget_accounts ORDER BY account_id`,
        ),
        budgetAllocations: all(
          `SELECT status,reason_code,observed_at FROM model_budget_allocations ORDER BY operation_key`,
        ),
      });
      return {
        ...opened,
        database,
        state,
        keepWords: async () => {
          await repository
            .payloadStore(OWNER_ID, AGENT_ID)
            .put({ ...frozenInput, ref: WORDS_WHEN_EXPIRED, contentType: "text/plain" });
          database
            .prepare(
              `INSERT INTO turns (id, owner_id, agent_id, thread_id, session_id, run_id, turn_index)
              SELECT 'turn-expired', owner_id, agent_id, thread_id, session_id, id, 1 FROM runs WHERE id=?`,
            )
            .run(RUN_ID);
          database
            .prepare(
              `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
              content_ref, classification, committed_at, turn_id, run_id, message_status, internal)
              VALUES ('asked-before-expiry', ?, ?, ?, 1, 1, 'owner', ?, 'private', ?, 'turn-expired', ?, 'committed', 0)`,
            )
            .run(OWNER_ID, AGENT_ID, THREAD_ID, frozenInput.ref, T1, RUN_ID);
          database.prepare("UPDATE threads SET message_watermark=1 WHERE id=?").run(THREAD_ID);
        },
        agentMessages: () =>
          all(
            "SELECT content_ref,message_status,run_id FROM thread_messages WHERE thread_id=? AND role='agent'",
            THREAD_ID,
          ),
        dispatch: repository.runDispatch(...scope),
        recovery: repository.runReconciliation(...scope),
        input: (now: string) => ({
          runId: RUN_ID,
          expectedRunRevision: 10,
          expectedCheckpointRevision: 1,
          expectedLeaseRevision: 1,
          executionLeaseId: createRunExecutionLeaseId("expiry-only-lease"),
          frozenInputRef: frozenInput.ref,
          frozenInputDigest: frozenInput.contentDigest,
          originalDeadlineAt: T2,
          at: now,
          leaseExpiresAt: LEASE_EXPIRES_AT,
        }),
      };
    }

    const settledCases: readonly {
      readonly name: string;
      readonly diagnosticCode: string;
      readonly now: string;
      readonly deadlineAt?: string;
      readonly model?: ExpiryModel;
    }[] = [
      {
        name: "unknown tool result before the deadline",
        diagnosticCode: TOOL_RESULT_UNKNOWN,
        now: T1,
      },
      { name: "unknown tool result at the deadline", diagnosticCode: TOOL_RESULT_UNKNOWN, now: T2 },
      {
        name: "unknown tool result with a model call left by the previous holder",
        diagnosticCode: TOOL_RESULT_UNKNOWN,
        now: T2,
        model: { status: "started", previousHolder: "token" },
      },
      {
        name: "deadline exceeded with nothing pending",
        diagnosticCode: DEADLINE_EXCEEDED,
        now: T2,
      },
      {
        name: "deadline extended while waiting for approval",
        diagnosticCode: DEADLINE_EXCEEDED,
        now: EXTENDED_DEADLINE,
        deadlineAt: EXTENDED_DEADLINE,
      },
      ...(["settled", "released"] as const).map((status) => ({
        name: `deadline exceeded with a ${status} model call`,
        diagnosticCode: DEADLINE_EXCEEDED,
        now: T2,
        model: { status },
      })),
      ...["provider_unresolved", "transport_unresolved", "cancel_unresolved"].map((reasonCode) => ({
        name: `deadline exceeded with an unknown model call: ${reasonCode}`,
        diagnosticCode: DEADLINE_EXCEEDED,
        now: T2,
        model: { status: "unknown" as const, reasonCode },
      })),
      ...(
        [
          ["started", "token"],
          ["reserved", "token"],
          ["started", "epoch"],
        ] as const
      ).map(([status, previousHolder]) => ({
        name: `deadline exceeded with a ${status} model call from a previous ${previousHolder}`,
        diagnosticCode: DEADLINE_EXCEEDED,
        now: T2,
        model: { status, previousHolder },
      })),
      ...[
        "PERSISTED_EXECUTION_RECONCILIATION_REQUIRED",
        "RUNTIME_ATTEMPT_INTERRUPTED",
        "SERVICE_STOPPING",
        "EXECUTION_LEASE_RENEWAL_FAILED",
        "RUN_EXECUTION_FAILED_WITHOUT_RESULT",
      ].map((diagnosticCode) => ({
        name: `${diagnosticCode} with a model call left by the previous holder`,
        diagnosticCode,
        now: T2,
        model: { status: "started" as const, previousHolder: "token" as const },
      })),
    ];

    it.each(settledCases)("settles once without dispatching: $name", async (scenario) => {
      await withExpiredRun(scenario, async ({ state, dispatch, recovery, input }) => {
        const { now, model } = scenario;
        const before = state();
        expect(await dispatch.listReconciliationRequired({ now, limit: 10 })).toEqual([
          expect.objectContaining({ runId: RUN_ID, action: "reconcile" }),
        ]);
        expect(await dispatch.listClaimable({ now, limit: 10 })).toEqual([]);
        const request = { ...input(now), originalDeadlineAt: scenario.deadlineAt ?? T2 };
        await expect(recovery.settleExpired(request)).resolves.toEqual({ settled: true });
        const after = state();
        expect(after.run).toEqual({ status: "failed", revision: 11 });
        expect(after.checkpoint).toEqual({
          phase: "failed",
          terminal_status: "failed",
          revision: 2,
          diagnostic_code: now === T1 ? TOOL_RESULT_UNKNOWN : DEADLINE_EXCEEDED,
          context_ref: "payload-capability-invocation-trigger",
        });
        expect(after.lease).toMatchObject({
          consumer_id: CONSUMER_ID,
          execution_lease_id: "expiry-only-lease",
          released_at: now,
        });
        if (model?.previousHolder && model.status === "started") {
          expect(after.models).toEqual([
            {
              status: "unknown",
              reason_code: "owner_lost",
              settled_at: null,
              actual_cost_micros: null,
              estimated_cost_micros: ESTIMATED_COST_MICROS,
            },
          ]);
          expect(after.budgetAccounts).toEqual([
            {
              account_id: BUDGET_ACCOUNT_ID,
              status: "reconcile_required",
              reserved_cost_micros: ESTIMATED_COST_MICROS,
              spent_cost_micros: 0,
            },
          ]);
          expect(after.budgetAllocations).toEqual([
            { status: "unknown", reason_code: "owner_lost", observed_at: now },
          ]);
        } else if (model?.previousHolder) {
          expect(after.models).toEqual([
            {
              status: "released",
              reason_code: null,
              settled_at: null,
              actual_cost_micros: null,
              estimated_cost_micros: ESTIMATED_COST_MICROS,
            },
          ]);
          expect(after.budgetAccounts).toEqual([
            {
              account_id: BUDGET_ACCOUNT_ID,
              status: "active",
              reserved_cost_micros: 0,
              spent_cost_micros: 0,
            },
          ]);
        } else {
          expect(after.models).toEqual(before.models);
          expect(after.budgetAccounts).toEqual(before.budgetAccounts);
          expect(after.budgetAllocations).toEqual(before.budgetAllocations);
        }
        const threadRevision = (before.thread?.["revision"] as number) + 1;
        expect(after.thread).toEqual({ id: THREAD_ID, revision: threadRevision, updated_at: now });
        expect(before.commands).toEqual([]);
        expect(before.events).toEqual([]);
        expect(before.gatewayEvents).toEqual([]);
        expect(after.commands).toEqual([
          expect.objectContaining({
            command_type: "run.transition",
            state_key: RUN_ID,
            state_revision: 11,
            committed_at: now,
          }),
        ]);
        expect(after.events).toEqual([
          expect.objectContaining({
            idempotency_key: after.commands[0]?.["idempotency_key"],
            publication_state: "pending",
            payload_ref: request.frozenInputRef,
            occurred_at: now,
          }),
        ]);
        expect(after.gatewayEvents).toEqual([
          expect.objectContaining({
            event_id: after.events[0]?.["id"],
            event_type: "run.failed",
            causation_command_id: after.commands[0]?.["id"],
            thread_revision: threadRevision,
            occurred_at: now,
          }),
        ]);
        await expect(recovery.settleExpired(request)).resolves.toEqual({ settled: false });
        expect(state()).toEqual(after);
      });
    });

    it("[I-261223-74o2] keeps what an expired Run already said as a partial answer, and adds nothing when it said nothing", async () => {
      for (const said of [true, false])
        await withExpiredRun(
          { diagnosticCode: DEADLINE_EXCEEDED },
          async ({ state, recovery, input, keepWords, agentMessages }) => {
            await keepWords();
            const revision = state().thread?.["revision"] as number;
            const request = {
              ...input(T2),
              ...(said ? { stoppedAnswerRef: WORDS_WHEN_EXPIRED } : {}),
            };
            await expect(recovery.settleExpired(request)).resolves.toEqual({ settled: true });
            expect(agentMessages()).toEqual(
              said
                ? [{ content_ref: WORDS_WHEN_EXPIRED, message_status: "partial", run_id: RUN_ID }]
                : [],
            );
            expect(state().thread).toMatchObject({ revision: revision + (said ? 2 : 1) });
            await expect(recovery.settleExpired(request)).resolves.toEqual({ settled: false });
            expect(agentMessages()).toHaveLength(said ? 1 : 0);
          },
        );
    });

    it("settles a deadline whose budget account already needs reconciliation", async () => {
      await withExpiredRun(
        { diagnosticCode: DEADLINE_EXCEEDED },
        async ({ database, state, recovery, input }) => {
          database
            .prepare(
              `INSERT INTO model_budget_accounts(owner_id,agent_id,account_id,parent_kind,run_id,
              data_classification,reserved_cost_micros,spent_cost_micros,status,revision)
            VALUES(?,?,?,'run',?,'private',1,0,'reconcile_required',1)`,
            )
            .run(OWNER_ID, AGENT_ID, BUDGET_ACCOUNT_ID, RUN_ID);
          const before = state();
          await expect(recovery.settleExpired(input(T2))).resolves.toEqual({ settled: true });
          expect(state()).toMatchObject({
            run: { status: "failed" },
            budgetAccounts: before.budgetAccounts,
          });
        },
      );
    });

    it.each([
      {
        name: "deadline exceeded with a model call still reserved by this holder",
        diagnosticCode: DEADLINE_EXCEEDED,
        model: { status: "reserved" as const },
      },
      {
        name: "deadline exceeded with a model call still running under this holder",
        diagnosticCode: DEADLINE_EXCEEDED,
        model: { status: "started" as const },
      },
      {
        name: "restart leftovers with a model call still running under this holder",
        diagnosticCode: "PERSISTED_EXECUTION_RECONCILIATION_REQUIRED",
        model: { status: "started" as const },
      },
      {
        name: "unknown tool result with an unknown model call",
        diagnosticCode: TOOL_RESULT_UNKNOWN,
        model: { status: "unknown" as const, reasonCode: "cancel_unresolved" },
      },
    ])("neither lists nor settles: $name", async (scenario) => {
      await withExpiredRun(scenario, async ({ state, dispatch, recovery, input }) => {
        const before = state();
        expect(await dispatch.listReconciliationRequired({ now: T2, limit: 10 })).toEqual([]);
        await expect(recovery.settleExpired(input(T2))).rejects.toThrow();
        expect(state()).toEqual(before);
      });
    });

    it.each([
      { name: "deadline not reached", now: T1, change: {} },
      { name: "run revision", now: T2, change: { expectedRunRevision: 9 } },
      { name: "checkpoint revision", now: T2, change: { expectedCheckpointRevision: 0 } },
      { name: "lease revision", now: T2, change: { expectedLeaseRevision: 0 } },
      { name: "frozen input reference", now: T2, change: { frozenInputRef: "missing" } },
      {
        name: "frozen input digest",
        now: T2,
        change: { frozenInputDigest: `sha256:${"0".repeat(64)}` },
      },
    ])("refuses a stale or early request and changes nothing: $name", async ({ now, change }) => {
      await withExpiredRun(
        { diagnosticCode: DEADLINE_EXCEEDED },
        async ({ state, recovery, input }) => {
          const before = state();
          await expect(recovery.settleExpired({ ...input(now), ...change })).rejects.toThrow();
          expect(state()).toEqual(before);
        },
      );
    });

    it.each([
      {
        name: "live execution lease",
        sql: `UPDATE run_execution_leases SET released_at=NULL,expires_at='${LEASE_EXPIRES_AT}'`,
      },
      { name: "revoked authority", sql: "UPDATE authority_leases SET fencing_token=2" },
      ...(
        [
          ["checkpoint", "UPDATE ON run_coordination_checkpoints"],
          ["command result", "INSERT ON command_results"],
          ["reliable event", "INSERT ON reliable_events"],
          ["thread", "UPDATE ON threads"],
          ["gateway event", "INSERT ON thread_gateway_events"],
        ] as const
      ).map(([name, event]) => ({
        name: `rolls back when the ${name} cannot be written`,
        sql: `CREATE TRIGGER fail_expiry BEFORE ${event} BEGIN SELECT RAISE(ABORT, 'expiry-write-failed'); END`,
      })),
    ])("leaves the Run untouched: $name", async ({ sql }) => {
      await withExpiredRun(
        { diagnosticCode: TOOL_RESULT_UNKNOWN },
        async ({ database, state, recovery, input }) => {
          database.exec(sql);
          const before = state();
          await expect(recovery.settleExpired(input(T2))).rejects.toThrow();
          expect(state()).toEqual(before);
        },
      );
    });

    it.each(["cancelled", "completed", "failed"])(
      "reports a Run that already ended: %s",
      async (status) => {
        await withExpiredRun(
          { diagnosticCode: TOOL_RESULT_UNKNOWN },
          async ({ database, state, recovery, input }) => {
            database.prepare("UPDATE runs SET status=?").run(status);
            database
              .prepare("UPDATE run_coordination_checkpoints SET phase=?,terminal_status=?")
              .run(status, status);
            const before = state();
            await expect(recovery.settleExpired(input(T2))).resolves.toEqual({ settled: false });
            expect(state()).toEqual(before);
          },
        );
      },
    );
  },
);
