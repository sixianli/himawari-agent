import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  CapabilityExecutionHandleStorePort,
  CapabilityInvocationAuthority,
  CapabilityRegistryStorePort,
  GovernanceMutationReceipt,
  GovernedCapabilityExecutionHandle,
  GovernedGrantRecord,
  ReliableEventRecord,
  ReliableEventSinkPort,
  SessionDeletionRecord,
  TraceEvent,
} from "@himawari-agent/application";
import {
  ApplicationPortError,
  actionIntentFingerprint,
  PORT_ERROR_CODES,
  type PortErrorCode,
  SessionTraceRecorder,
} from "@himawari-agent/application";
import type { ProductAuthorityFence } from "@himawari-agent/domain";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createIdempotencyKey,
  createOwnerId,
  createRunId,
  createSessionId,
  createThreadId,
} from "@himawari-agent/domain";
import type { StreamEvent } from "@himawari-agent/gateway-contracts";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
  type SqliteRecoveryAuthorityScope,
  SqliteReliableEventPublisher,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import {
  attentionStatePortConformance,
  auditLedgerPortConformance,
  authorizationStorePortConformance,
  capabilityRegistryStorePortConformance,
  payloadStorePortConformance,
  reliableEventPortConformance,
  schedulerPortConformance,
  traceStorePortConformance,
} from "@himawari-agent/testing/conformance";
import { describe, expect, it } from "vitest";
import {
  isProcessRecordWrite,
  SqliteDurableOperations,
} from "../../packages/persistence-sqlite/src/sqlite-durable-operations.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-conformance");
const AGENT_ID = createAgentId("agent-conformance");
const RUN_ID = createRunId("run-conformance");
const SESSION_ID = createSessionId("session-conformance");
const T0 = "2026-08-25T00:00:00.000Z";
const T1 = "2026-08-25T00:00:01.000Z";
const T2 = "2026-08-25T00:00:02.000Z";
const AUTHORITY: ProductAuthorityFence = {
  deploymentId: createDeploymentId("deployment-conformance"),
  authorityEpoch: 1,
  fencingToken: 1,
};
const LEASE = {
  leaseId: createAuthorityLeaseId("lease-conformance"),
  fencingToken: 1,
};
const RECOVERY_SCOPE: SqliteRecoveryAuthorityScope = {
  ownerId: OWNER_ID,
  agentId: AGENT_ID,
  authority: AUTHORITY,
  authorityLease: LEASE,
};
const INVOCATION_AUTHORITY: CapabilityInvocationAuthority = {
  product: AUTHORITY,
  lease: LEASE,
  agentServiceInstanceId: "agent-service-instance-conformance",
  agentServiceBootId: "agent-service-boot-conformance",
  workerInstanceId: "worker-instance-conformance",
  workerBootId: "worker-boot-conformance",
};

interface RepositoryResource {
  readonly repository: SqliteProductStateRepository;
  readonly stateRoot: string;
}

const resources = new WeakMap<object, RepositoryResource>();

async function seedRepository(
  databasePath: string,
  runStatus: "accepted" | "running" = "accepted",
): Promise<void> {
  await copyMigratedDatabase(databasePath);
  const database = openQualifiedDatabase(databasePath);
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT_ID, OWNER_ID);
  database
    .prepare(
      `INSERT INTO deployments (
        id, owner_id, agent_id, revision, status, authority_epoch, fencing_token
      ) VALUES ('deployment-conformance', ?, ?, 0, 'active', 1, 1)`,
    )
    .run(OWNER_ID, AGENT_ID);
  database
    .prepare(
      `INSERT INTO authority_leases (
        id, owner_id, agent_id, deployment_id, holder_id, authority_epoch,
        fencing_token, acquired_at, expires_at
      ) VALUES (?, ?, ?, 'deployment-conformance', 'holder-conformance', 1, 1, ?, '2999-12-31T23:59:59.999Z')`,
    )
    .run(LEASE.leaseId, OWNER_ID, AGENT_ID, T0);
  const insertPayload = database.prepare(
    `INSERT INTO payloads (
      ref, owner_id, agent_id, classification, storage_kind, ciphertext,
      content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type
    ) VALUES (?, ?, ?, 'private', 'sqlite_blob', X'00', ?, 'fixture', 'fixture-key',
      'active', ?, 'application/octet-stream')`,
  );
  for (const ref of [
    "payload-event-01",
    "payload-trigger-conformance",
    "payload-schedule-01",
    "payload-schedule-02",
    "payload-attention-state-01",
  ]) {
    insertPayload.run(ref, OWNER_ID, AGENT_ID, `sha256:${ref}`, T0);
  }
  database
    .prepare(
      `INSERT INTO threads (
        id, owner_id, agent_id, revision, status, created_at, updated_at
      ) VALUES ('thread-conformance', ?, ?, 0, 'open', ?, ?)`,
    )
    .run(OWNER_ID, AGENT_ID, T0, T0);
  database
    .prepare(
      `INSERT INTO triggers (
        id, owner_id, agent_id, thread_id, idempotency_key, source_type,
        source_id, payload_ref, source_proof_ref, occurred_at
      ) VALUES ('trigger-conformance', ?, ?, 'thread-conformance', 'fixture-trigger',
        'user_message', 'fixture', 'payload-trigger-conformance', 'fixture-proof', ?)`,
    )
    .run(OWNER_ID, AGENT_ID, T0);
  database
    .prepare(
      `INSERT INTO runs (
        id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
        status, created_at, updated_at
      ) VALUES (?, ?, ?, 'thread-conformance', ?, 'trigger-conformance', 0,
        ?, ?, ?)`,
    )
    .run(RUN_ID, OWNER_ID, AGENT_ID, SESSION_ID, runStatus, T0, T0);
  database
    .prepare(
      `INSERT INTO turns (
        id, owner_id, agent_id, thread_id, session_id, run_id, turn_index
      ) VALUES ('turn-conformance', ?, ?, 'thread-conformance', ?, ?, 0)`,
    )
    .run(OWNER_ID, AGENT_ID, SESSION_ID, RUN_ID);
  database.close();
}

function seedTraceEvents(databasePath: string, events: readonly TraceEvent[]): void {
  const database = openQualifiedDatabase(databasePath);
  try {
    const operations = new SqliteDurableOperations(
      database,
      (code, message, details) => {
        throw new ApplicationPortError(code as PortErrorCode, message, details);
      },
      () => undefined,
    );
    database.transaction(() => {
      for (const event of events) operations.execute("trace.append", { event });
    })();
  } finally {
    database.close();
  }
}

async function openRepository(
  now = T0,
  runStatus: "accepted" | "running" = "accepted",
  existingTrace: readonly TraceEvent[] = [],
): Promise<RepositoryResource> {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-sqlite-durable-"));
  const databasePath = path.join(stateRoot, "product.sqlite");
  await seedRepository(databasePath, runStatus);
  seedTraceEvents(databasePath, existingTrace);
  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    minimumFreeBytes: 0,
    now: () => now,
  });
  return { repository, stateRoot };
}

function tracked<TPort extends object>(resource: RepositoryResource, port: TPort): TPort {
  resources.set(port, resource);
  return port;
}

async function dispose(port: object): Promise<void> {
  const resource = resources.get(port);
  if (!resource) return;
  await resource.repository.close();
  await rm(resource.stateRoot, { recursive: true });
}

describe.each(["worker", "direct"] as const)("SQLite component contracts (%s)", (execution) => {
  useSqliteContractExecution(execution);

  reliableEventPortConformance({
    create: async () => {
      const resource = await openRepository();
      return tracked(resource, resource.repository.reliableEventPort(OWNER_ID, AGENT_ID));
    },
    dispose,
  });

  traceStorePortConformance({
    create: async () => {
      const resource = await openRepository();
      return tracked(resource, resource.repository.traceStore());
    },
    dispose,
  });

  it.each([0, 1000, 1001])(
    "records into SQLite after %i events using bounded trace pages",
    async (count) => {
      const scope = {
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        sessionId: SESSION_ID,
        threadId: createThreadId("thread-conformance"),
        runId: RUN_ID,
        turnId: null,
        parentEventId: null,
        causationId: null,
        correlationId: "correlation-paged-trace",
        actorId: "agent-service",
        dataClassification: "private" as const,
        eventType: "runtime.message",
      };
      const existingTrace = Array.from(
        { length: count },
        (_, index): TraceEvent => ({
          ...scope,
          id: `existing-trace:${index + 1}`,
          schemaVersion: "trace.v1",
          sequence: index + 1,
          occurredAt: T0,
          recordedAt: T0,
          payloadRef: null,
        }),
      );
      const resource = await openRepository(T0, "accepted", existingTrace);
      try {
        const adapters = createReferenceAdapterSet();
        const recorder = new SessionTraceRecorder({
          trace: resource.repository.traceStore(),
          artifacts: resource.repository.runPayloadArtifactPort(OWNER_ID, AGENT_ID, {
            product: AUTHORITY,
            lease: LEASE,
          }),
          protector: adapters.payloadProtector,
          audit: resource.repository.auditLedger(),
          clock: { now: () => T1 },
          ids: adapters.ids,
        });
        const result = await recorder.record(scope);
        expect(result.event.sequence).toBe(count + 1);
        await resource.repository.close();
        const reopened = await SqliteProductStateRepository.open({
          stateRoot: resource.stateRoot,
          minimumFreeBytes: 0,
          now: () => T2,
        });
        try {
          expect(await reopened.traceStore().readRun(RUN_ID, count, 1)).toEqual([result.event]);
        } finally {
          await reopened.close();
        }
      } finally {
        await resource.repository.close();
        await rm(resource.stateRoot, { recursive: true });
      }
    },
  );

  it("appends a trace event without reading the run's earlier events", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-trace-append-"));
    const databasePath = path.join(stateRoot, "product.sqlite");
    try {
      await seedRepository(databasePath, "running");
      const event = (sequence: number): TraceEvent => ({
        id: `trace-append-cost:${sequence}`,
        schemaVersion: "trace.v1",
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        sessionId: SESSION_ID,
        threadId: createThreadId("thread-conformance"),
        runId: RUN_ID,
        turnId: null,
        parentEventId: sequence > 1 ? `trace-append-cost:${sequence - 1}` : null,
        causationId: null,
        correlationId: "correlation-append-cost",
        actorId: "agent-service",
        dataClassification: "private",
        eventType: "runtime.message",
        sequence,
        occurredAt: T0,
        recordedAt: T0,
        payloadRef: null,
      });
      seedTraceEvents(
        databasePath,
        Array.from({ length: 2000 }, (_, index) => event(index + 1)),
      );
      const database = openQualifiedDatabase(databasePath);
      try {
        let rowsRead = 0;
        const prepare = database.prepare.bind(database);
        database.prepare = ((sql: string) => {
          const statement = prepare(sql);
          const all = statement.all.bind(statement);
          statement.all = ((...values: unknown[]) => {
            const rows = all(...values);
            rowsRead += rows.length;
            return rows;
          }) as typeof statement.all;
          return statement;
        }) as typeof database.prepare;
        const operations = new SqliteDurableOperations(
          database,
          (code, message, details) => {
            throw new ApplicationPortError(code as PortErrorCode, message, details);
          },
          () => undefined,
        );
        database.transaction(() => operations.execute("trace.append", { event: event(2001) }))();
        expect(rowsRead).toBeLessThan(10);
        expect(
          database.prepare("SELECT count(*) AS n FROM trace_events WHERE run_id = ?").get(RUN_ID),
        ).toEqual({ n: 2001 });
      } finally {
        database.close();
      }
    } finally {
      await rm(stateRoot, { recursive: true });
    }
  });

  payloadStorePortConformance({
    create: async () => {
      const resource = await openRepository();
      return tracked(resource, resource.repository.payloadStore(OWNER_ID, AGENT_ID));
    },
    dispose,
  });

  auditLedgerPortConformance({
    create: async () => {
      const resource = await openRepository();
      return tracked(resource, resource.repository.auditLedger());
    },
    dispose,
  });

  authorizationStorePortConformance({
    create: async () => {
      const resource = await openRepository();
      return tracked(resource, resource.repository.authorizationStore());
    },
    dispose,
  });

  capabilityRegistryStorePortConformance({
    create: async () => {
      const resource = await openRepository();
      const port: CapabilityRegistryStorePort & CapabilityExecutionHandleStorePort =
        resource.repository.capabilityStore(OWNER_ID, AGENT_ID);
      return tracked(resource, port);
    },
    dispose,
  });

  schedulerPortConformance({
    create: async () => {
      const resource = await openRepository();
      return tracked(resource, resource.repository.scheduler());
    },
    dispose,
  });

  attentionStatePortConformance({
    create: async () => {
      const resource = await openRepository();
      return tracked(resource, resource.repository.attentionState());
    },
    dispose,
  });

  describe("SQLite durable repository adapters", () => {
    it("persists executing governance receipts and completes them after restart", async () => {
      const resource = await openRepository();
      const receipt: GovernanceMutationReceipt = {
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        idempotencyKey: "governance-idempotency-sqlite",
        revision: 1,
        commandType: "capability.install.approve",
        semanticFingerprint: '{"capabilityRef":"capability-governed-sqlite"}',
        phase: "executing",
        resultRef: null,
        startedAt: T0,
        committedAt: null,
      };
      await expect(
        resource.repository.governanceMutationReceiptStore().create(receipt),
      ).resolves.toEqual(receipt);
      await resource.repository.close();

      const reopened = await SqliteProductStateRepository.open({
        stateRoot: resource.stateRoot,
        minimumFreeBytes: 0,
        now: () => T1,
      });
      const store = reopened.governanceMutationReceiptStore();
      await expect(store.get(OWNER_ID, AGENT_ID, receipt.idempotencyKey)).resolves.toEqual(receipt);
      const completed: GovernanceMutationReceipt = {
        ...receipt,
        revision: 2,
        phase: "completed",
        resultRef: "capability:capability-governed-sqlite:revision-5",
        committedAt: T1,
      };
      await expect(store.complete(completed, 1)).resolves.toEqual(completed);
      await expect(store.complete(completed, 1)).resolves.toEqual(completed);
      await expect(
        store.create({ ...receipt, commandType: "capability.disable" }),
      ).rejects.toMatchObject({ code: PORT_ERROR_CODES.DUPLICATE });
      await reopened.close();
      await rm(resource.stateRoot, { recursive: true });
    });

    it("arbitrates concurrent approval creation and decisions durably", async () => {
      const resource = await openRepository(T0, "running");
      const store = resource.repository.authorizationStore();
      const action = {
        id: "intent-concurrent",
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId: RUN_ID,
        capabilityRef: "read",
        operation: "read",
        resourceRef: "workspace:test",
        dataClassification: "private" as const,
        sideEffect: "none" as const,
        estimatedCostMicros: 0,
        frequency: { count: 1, intervalMs: null },
        idempotencyKey: createIdempotencyKey("concurrent"),
        reversible: true,
        requestedAt: T0,
      };
      const request = {
        id: "approval-concurrent-a",
        revision: 1,
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId: RUN_ID,
        intentId: action.id,
        intentSnapshot: action,
        semanticSnapshotHash: actionIntentFingerprint(action),
        status: "pending" as const,
        deliveryState: "deliverable" as const,
        requestedAt: T0,
        expiresAt: T2,
        decidedAt: null,
        grantId: null,
      };
      const second = resource.repository;
      try {
        const results = await Promise.all([
          store.createApproval(request),
          second.authorizationStore().createApproval({ ...request, id: "approval-concurrent-b" }),
        ]);
        expect(results[0]).toEqual(results[1]);
        expect(await store.listApprovals(OWNER_ID, AGENT_ID)).toHaveLength(1);
        expect(await store.listApprovals(OWNER_ID, AGENT_ID, { status: "pending" })).toHaveLength(
          1,
        );
        expect(await store.approvalChangeMarker(OWNER_ID, AGENT_ID)).toEqual({
          count: 1,
          revisionTotal: 1,
          pending: [{ id: results[0].id, expiresAt: T2 }],
        });
        await expect(
          store.createApproval({
            ...request,
            id: "approval-cross-thread",
            intentSnapshot: { ...action, resourceRef: "workspace:other" },
          }),
        ).rejects.toMatchObject({ code: PORT_ERROR_CODES.CONFLICT });
        const decision = {
          approvalRequestId: results[0].id,
          expectedRevision: 1,
          semanticSnapshotHash: request.semanticSnapshotHash,
          resolution: "denied" as const,
          decidedAt: T1,
          grant: null,
        };
        const replies = await Promise.all([
          store.resolveApproval(decision),
          second.authorizationStore().resolveApproval(decision),
        ]);
        expect(replies[0]).toEqual(replies[1]);
        expect(replies[0]).toMatchObject({ status: "denied", revision: 2 });
        await expect(
          store.resolveApproval({ ...decision, resolution: "expired" }),
        ).rejects.toMatchObject({ code: PORT_ERROR_CODES.CONFLICT });
        await expect(store.getApproval(results[0].id)).resolves.toEqual(replies[0]);
        expect(await store.listApprovals(OWNER_ID, AGENT_ID, { status: "pending" })).toEqual([]);
        expect(await store.approvalChangeMarker(OWNER_ID, AGENT_ID)).toEqual({
          count: 1,
          revisionTotal: 2,
          pending: [],
        });
      } finally {
        await resource.repository.close();
      }
      const reopened = await SqliteProductStateRepository.open({
        stateRoot: resource.stateRoot,
        minimumFreeBytes: 0,
        now: () => T1,
      });
      try {
        expect(await reopened.authorizationStore().listApprovals(OWNER_ID, AGENT_ID)).toEqual([
          expect.objectContaining({ status: "denied", revision: 2 }),
        ]);
      } finally {
        await reopened.close();
        await rm(resource.stateRoot, { recursive: true });
      }
    });

    it("atomically resolves a Grant budget race, preserves idempotency, and fences Handle consumption", async () => {
      const resource = await openRepository(T0, "running");
      const authorization = resource.repository.authorizationStore();
      const action = {
        id: "intent-governed-sqlite",
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId: RUN_ID,
        capabilityRef: "capability-governed-sqlite",
        operation: "read",
        resourceRef: "repo:approved/project",
        dataClassification: "private" as const,
        sideEffect: "none" as const,
        estimatedCostMicros: 10,
        frequency: { count: 1, intervalMs: null },
        idempotencyKey: createIdempotencyKey("intent-governed-sqlite"),
        reversible: true,
        requestedAt: T0,
      };
      await authorization.createApproval({
        id: "approval-governed-sqlite",
        revision: 1,
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId: RUN_ID,
        intentId: action.id,
        intentSnapshot: action,
        semanticSnapshotHash: "hash-governed-sqlite",
        status: "pending",
        deliveryState: "deliverable",
        requestedAt: T0,
        expiresAt: T2,
        decidedAt: null,
        grantId: null,
      });
      const grant: GovernedGrantRecord = {
        id: "grant-governed-sqlite",
        revision: 1,
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        kind: "one_time",
        scope: {
          capabilityRef: action.capabilityRef,
          capabilityVersion: "1.0.0",
          operations: [action.operation],
          exactResourceRef: action.resourceRef,
          resourceIdentities: [action.resourceRef],
          resourcePrefixes: [],
          maxDataClassification: "private",
          disclosure: "none",
          sideEffects: ["none"],
          recipients: [],
          credentialOrAccessChange: false,
          maxCostMicrosPerUse: 10,
          maxFrequency: action.frequency,
        },
        intentFingerprint: "fingerprint-governed-sqlite",
        sourceApprovalRequestId: "approval-governed-sqlite",
        validFrom: T0,
        expiresAt: T2,
        maxUses: 1,
        uses: 0,
        maxTotalCostMicros: 10,
        spentCostMicros: 0,
        revokedAt: null,
        revocationReasonCode: null,
      };
      await authorization.resolveApproval({
        approvalRequestId: "approval-governed-sqlite",
        expectedRevision: 1,
        semanticSnapshotHash: "hash-governed-sqlite",
        resolution: "approved",
        decidedAt: T1,
        grant,
      });
      const trace = resource.repository.traceStore();
      await trace.append({
        id: "trace:approval-governed-sqlite",
        schemaVersion: "trace.v1",
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        sessionId: SESSION_ID,
        threadId: createThreadId("thread-conformance"),
        runId: RUN_ID,
        turnId: null,
        parentEventId: null,
        causationId: action.id,
        correlationId: "correlation-governed-sqlite",
        sequence: 1,
        occurredAt: T0,
        recordedAt: T0,
        actorId: "authorization-control-plane",
        dataClassification: "private",
        eventType: "authorization.approval_resolved",
        payloadRef: null,
      });
      const usage = {
        grantId: grant.id,
        expectedRevision: 1,
        costMicros: 10,
        consumedAt: T1,
        usageId: "authorization-usage:intent-governed-sqlite",
        intentId: action.id,
        runId: RUN_ID,
        operation: action.operation,
      };
      const competingUsage = {
        ...usage,
        usageId: "authorization-usage:intent-governed-sqlite-competing",
      };
      const race = await Promise.allSettled([
        authorization.consumeGrant(usage),
        authorization.consumeGrant(competingUsage),
      ]);
      expect(race.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
      expect(race.filter(({ status }) => status === "rejected")).toHaveLength(1);
      const rejected = race.find(({ status }) => status === "rejected");
      expect(rejected).toMatchObject({
        status: "rejected",
        reason: { code: PORT_ERROR_CODES.CONFLICT },
      });
      const winningUsage = race[0]?.status === "fulfilled" ? usage : competingUsage;
      await expect(authorization.consumeGrant(winningUsage)).resolves.toMatchObject({
        uses: 1,
        revision: 2,
      });
      await expect(trace.readRun(RUN_ID, 0, 10)).resolves.toEqual([
        expect.objectContaining({
          id: "trace:approval-governed-sqlite",
          schemaVersion: "trace.v1",
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          runId: RUN_ID,
          parentEventId: null,
          causationId: action.id,
          correlationId: "correlation-governed-sqlite",
          actorId: "authorization-control-plane",
          eventType: "authorization.approval_resolved",
        }),
        expect.objectContaining({
          id: `trace:${winningUsage.usageId}`,
          schemaVersion: "trace.v1",
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          runId: RUN_ID,
          parentEventId: "trace:approval-governed-sqlite",
          causationId: action.id,
          correlationId: "correlation-governed-sqlite",
          actorId: "authorization-control-plane",
          eventType: "authorization.grant_consumed",
        }),
      ]);

      const capabilities = resource.repository.capabilityStore(OWNER_ID, AGENT_ID);
      await capabilities.create({
        ref: action.capabilityRef,
        revision: 1,
        lifecycle: "active",
        declaration: {
          ref: action.capabilityRef,
          displayName: "Governed SQLite capability",
          version: "1.0.0",
          source: { type: "builtin", locator: "builtin:governed-sqlite" },
          integrity: `sha256:${"a".repeat(64)}`,
          operations: [action.operation],
          permissionRefs: [],
          isolation: "worker",
        },
        pendingDeclaration: null,
        permissionExpansion: false,
        runtimeQualification: null,
        pendingUpdateAssessment: null,
        rollbackDeclaration: null,
        rollbackQualification: null,
        lastVersionTransition: null,
        approvalRefs: ["approval-governed-sqlite"],
        discoveredAt: T0,
        updatedAt: T1,
      });
      const handle: GovernedCapabilityExecutionHandle = {
        ref: "handle-governed-sqlite",
        handleVersion: "capability-handle.v2",
        revision: 1,
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId: RUN_ID,
        authorityFence: 1,
        capabilityRef: action.capabilityRef,
        capabilityVersion: "1.0.0",
        authorization: { type: "grant", ref: grant.id },
        authorizationRef: grant.id,
        operations: [action.operation],
        operation: action.operation,
        inputRefs: ["payload-input-governed"],
        delegatedContextRefs: [],
        secretRefs: [],
        maxDataClassification: "private",
        maxUses: 2,
        uses: 0,
        maxTotalCostMicros: 20,
        spentCostMicros: 0,
        idempotencyKeys: [],
        issuedAt: T0,
        expiresAt: T2,
        revokedAt: null,
        workerEndedAt: null,
      };
      await capabilities.createExecutionHandle(handle);
      const revokeHandles = capabilities.revokeCapabilityHandles;
      const endRunHandles = capabilities.endRunExecutionHandles;
      if (!revokeHandles || !endRunHandles)
        throw new Error("governed capability store is incomplete");
      const invocation = {
        receiptRef: "receipt-governed-sqlite",
        handleRef: handle.ref,
        invocationId: "invocation-governed-sqlite",
        requestScope: {
          deploymentId: AUTHORITY.deploymentId,
          authorityEpoch: AUTHORITY.authorityEpoch,
          fencingToken: AUTHORITY.fencingToken,
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          runId: RUN_ID,
          workerRunId: "worker-run-governed-sqlite",
        },
        capabilityRef: action.capabilityRef,
        capabilityVersion: "1.0.0",
        authorizationRef: grant.id,
        idempotencyKey: "handle-use-governed-sqlite",
        operation: action.operation,
        inputRef: "payload-input-governed",
        delegatedContextRefs: [],
        secretRefs: [],
        dataClassification: "private" as const,
        resourceCeiling: {
          maxWallTimeMs: 1_000,
          maxCpuTimeMs: 1_000,
          maxMemoryBytes: 1_000_000,
          maxOutputBytes: 4_096,
          maxProgressEvents: 10,
        },
        requestedAt: T0,
        deadlineAt: T2,
        authority: INVOCATION_AUTHORITY,
        consumedAt: T1,
      };
      const invocations = resource.repository.capabilityInvocationReceiptPort(OWNER_ID, AGENT_ID);
      await expect(invocations.consume(invocation)).resolves.toMatchObject({
        replayed: false,
        receipt: {
          invocationId: invocation.invocationId,
          idempotencyKey: invocation.idempotencyKey,
        },
      });
      await expect(invocations.consume(invocation)).resolves.toMatchObject({
        replayed: true,
        receipt: {
          invocationId: invocation.invocationId,
          idempotencyKey: invocation.idempotencyKey,
        },
      });
      const scheduler = resource.repository.scheduler();
      await scheduler.upsert(
        {
          id: "job-capability-governed-sqlite",
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          threadId: null,
          payloadRef: "payload-schedule-01",
          sourceProofRef: "source-proof-governed-sqlite",
          dataClassification: "private",
          authorizationRef: grant.id,
          taskScopeRef: "task-scope-governed-sqlite",
          capabilityRef: action.capabilityRef,
          operation: action.operation,
          resourceRef: action.resourceRef,
          sideEffect: "none",
          estimatedCostMicros: 10,
          intervalMs: 60_000,
          minimumIntervalMs: 60_000,
          expiresAt: T2,
          revokedAt: null,
          nextRunAt: T1,
          occurrence: 0,
          status: "active",
        },
        null,
      );
      const currentCapability = await capabilities.get(action.capabilityRef);
      if (!currentCapability) throw new Error("expected governed capability");
      await expect(capabilities.listScheduledJobRefs?.(action.capabilityRef)).resolves.toEqual([
        "job-capability-governed-sqlite",
      ]);
      await expect(capabilities.listScheduledJobRefs?.("capability-without-jobs")).resolves.toEqual(
        [],
      );
      await scheduler.upsert(
        {
          id: "job-capability-paused-sqlite",
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          threadId: null,
          payloadRef: "payload-schedule-01",
          sourceProofRef: "source-proof-governed-sqlite",
          dataClassification: "private",
          authorizationRef: grant.id,
          taskScopeRef: "task-scope-governed-sqlite",
          capabilityRef: action.capabilityRef,
          operation: action.operation,
          resourceRef: action.resourceRef,
          sideEffect: "none",
          estimatedCostMicros: 10,
          intervalMs: 60_000,
          minimumIntervalMs: 60_000,
          expiresAt: T2,
          revokedAt: null,
          nextRunAt: T1,
          occurrence: 0,
          status: "paused",
        },
        null,
      );
      const invalidateAuthority = capabilities.invalidateCapabilityAuthority;
      if (!invalidateAuthority) throw new Error("capability invalidation must be atomic");
      await expect(
        invalidateAuthority(
          {
            ...currentCapability,
            revision: 2,
            lifecycle: "disabled",
            updatedAt: T2,
          },
          1,
          T2,
        ),
      ).resolves.toMatchObject({
        revision: 2,
        lifecycle: "disabled",
        lastInvalidation: { lifecycle: "disabled", cancelledScheduledJobs: 2, occurredAt: T2 },
      });
      await expect(capabilities.get(action.capabilityRef)).resolves.toMatchObject({
        lastInvalidation: { cancelledScheduledJobs: 2 },
      });
      await expect(capabilities.getExecutionHandle(handle.ref)).resolves.toMatchObject({
        revision: 2,
        revokedAt: T2,
        workerEndedAt: null,
      });
      await expect(scheduler.read("job-capability-governed-sqlite")).resolves.toMatchObject({
        revision: 2,
        status: "cancelled",
        revokedAt: T2,
        nextRunAt: null,
      });
      await expect(endRunHandles(RUN_ID, T2)).resolves.toBe(0);
      await expect(revokeHandles(action.capabilityRef, T2)).resolves.toBe(0);

      await resource.repository.close();
      const database = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
      expect(database.prepare("SELECT COUNT(*) FROM authorization_usage").pluck().get()).toBe(1);
      expect(
        database
          .prepare(
            "SELECT COUNT(*) FROM reliable_events WHERE topic = 'authorization.grant_consumed'",
          )
          .pluck()
          .get(),
      ).toBe(1);
      expect(
        database
          .prepare(
            "SELECT COUNT(*) FROM trace_events WHERE event_type = 'authorization.grant_consumed'",
          )
          .pluck()
          .get(),
      ).toBe(1);
      expect(
        database
          .prepare(
            "SELECT COUNT(*) FROM audit_records WHERE action = 'authorization.grant_consumed'",
          )
          .pluck()
          .get(),
      ).toBe(1);
      database.close();
      await rm(resource.stateRoot, { recursive: true });
    });

    it("[R2-L11] applies capability upgrades, their integrity column, Handle revocation and audit as one transaction", async () => {
      const resource = await openRepository(T0, "running");
      const capabilities = resource.repository.capabilityStore(OWNER_ID, AGENT_ID);
      const refs = ["capability-upgrade-first", "capability-upgrade-second"] as const;
      const declaration = (ref: string, digit: string) => ({
        ref,
        displayName: `Upgrade ${ref}`,
        version: "1.0.0",
        source: { type: "builtin" as const, locator: `builtin:${ref}` },
        integrity: `sha256:${digit.repeat(64)}`,
        operations: ["read"],
        permissionRefs: [],
        isolation: "worker" as const,
      });
      const registered = (ref: string) => ({
        ref,
        revision: 1,
        lifecycle: "active" as const,
        declaration: declaration(ref, "a"),
        pendingDeclaration: null,
        permissionExpansion: false,
        runtimeQualification: null,
        pendingUpdateAssessment: null,
        rollbackDeclaration: null,
        rollbackQualification: null,
        lastVersionTransition: null,
        approvalRefs: [],
        discoveredAt: T0,
        updatedAt: T0,
      });
      for (const ref of refs) {
        await capabilities.create(registered(ref));
        const handle: GovernedCapabilityExecutionHandle = {
          ref: `handle-${ref}`,
          handleVersion: "capability-handle.v2",
          revision: 1,
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          runId: RUN_ID,
          authorityFence: 1,
          capabilityRef: ref,
          capabilityVersion: "1.0.0",
          authorization: { type: "grant", ref: `grant-${ref}` },
          authorizationRef: `grant-${ref}`,
          operations: ["read"],
          operation: "read",
          inputRefs: [],
          delegatedContextRefs: [],
          secretRefs: [],
          maxDataClassification: "private",
          maxUses: 1,
          uses: 0,
          maxTotalCostMicros: 0,
          spentCostMicros: 0,
          idempotencyKeys: [],
          issuedAt: T0,
          expiresAt: T2,
          revokedAt: null,
          workerEndedAt: null,
        };
        await capabilities.createExecutionHandle(handle);
      }
      const applyUpgrades = capabilities.applyCapabilityUpgrades;
      if (!applyUpgrades) throw new Error("capability upgrades must be atomic");
      const upgrade = (ref: string, expectedRevision: number, auditId: string) => ({
        record: {
          ...registered(ref),
          revision: 2,
          declaration: declaration(ref, "b"),
          rollbackDeclaration: declaration(ref, "a"),
          updatedAt: T1,
        },
        expectedRevision,
        audit: {
          id: auditId,
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          action: "owner.capability.upgrade",
          targetRef: ref,
          outcome: "completed" as const,
          occurredAt: T1,
        },
      });
      const [first, second] = refs;
      const unchanged = async () => {
        for (const ref of refs) {
          await expect(capabilities.get(ref)).resolves.toEqual(registered(ref));
          await expect(capabilities.getExecutionHandle(`handle-${ref}`)).resolves.toMatchObject({
            revokedAt: null,
          });
        }
      };
      await expect(
        applyUpgrades(
          [upgrade(first, 1, "audit-upgrade-1"), upgrade(second, 2, "audit-upgrade-2")],
          T1,
        ),
      ).rejects.toMatchObject({ code: PORT_ERROR_CODES.CONFLICT });
      await unchanged();
      await expect(
        applyUpgrades(
          [upgrade(first, 1, "audit-upgrade-1"), upgrade(second, 1, "audit-upgrade-1")],
          T1,
        ),
      ).rejects.toMatchObject({ code: PORT_ERROR_CODES.DUPLICATE });
      await unchanged();
      for (const audit of [
        { targetRef: first },
        { ownerId: createOwnerId("owner-other") },
        { agentId: createAgentId("agent-other") },
      ]) {
        const misplaced = upgrade(second, 1, "audit-upgrade-2");
        await expect(
          applyUpgrades(
            [
              upgrade(first, 1, "audit-upgrade-1"),
              { ...misplaced, audit: { ...misplaced.audit, ...audit } },
            ],
            T1,
          ),
        ).rejects.toMatchObject({ code: PORT_ERROR_CODES.INVALID_OPERATION });
        await unchanged();
      }
      const applied = [upgrade(first, 1, "audit-upgrade-1"), upgrade(second, 1, "audit-upgrade-2")];
      await expect(applyUpgrades(applied, T2)).resolves.toEqual(applied.map((item) => item.record));
      for (const [index, ref] of refs.entries()) {
        await expect(capabilities.get(ref)).resolves.toEqual(applied[index]?.record);
        await expect(capabilities.getExecutionHandle(`handle-${ref}`)).resolves.toMatchObject({
          revokedAt: T2,
        });
      }
      await resource.repository.close();
      const database = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
      try {
        expect(
          database
            .prepare(
              "SELECT id, revision, integrity, status FROM capability_declarations WHERE id LIKE 'capability-upgrade-%' ORDER BY id",
            )
            .all(),
        ).toEqual(
          refs.map((id) => ({
            id,
            revision: 2,
            integrity: `sha256:${"b".repeat(64)}`,
            status: "active",
          })),
        );
        expect(
          database
            .prepare(
              "SELECT id, target_ref AS targetRef FROM audit_records WHERE action = 'owner.capability.upgrade' ORDER BY id",
            )
            .all(),
        ).toEqual([
          { id: "audit-upgrade-1", targetRef: first },
          { id: "audit-upgrade-2", targetRef: second },
        ]);
        expect(
          database
            .prepare(
              "SELECT status FROM capability_handles WHERE capability_id LIKE 'capability-upgrade-%'",
            )
            .pluck()
            .all(),
        ).toEqual(["revoked", "revoked"]);
      } finally {
        database.close();
        await rm(resource.stateRoot, { recursive: true });
      }
    });

    it("persists deletion state across a repository restart", async () => {
      const resource = await openRepository();
      const record: SessionDeletionRecord = {
        id: "deletion-session-01",
        revision: 1,
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        sessionId: SESSION_ID,
        status: "pending",
        targets: {
          payload: { status: "pending", attempts: 0, lastErrorCode: null, verifiedAt: null },
          search: { status: "pending", attempts: 0, lastErrorCode: null, verifiedAt: null },
          cache: { status: "pending", attempts: 0, lastErrorCode: null, verifiedAt: null },
          archive: { status: "pending", attempts: 0, lastErrorCode: null, verifiedAt: null },
        },
        requestedAt: T0,
        updatedAt: T0,
      };
      await resource.repository.sessionDeletionState().create(record);
      await resource.repository.close();

      const reopened = await SqliteProductStateRepository.open({
        stateRoot: resource.stateRoot,
        minimumFreeBytes: 0,
        now: () => T1,
      });
      expect(await reopened.sessionDeletionState().get(record.id)).toEqual(record);
      expect((await reopened.startupRecovery(RECOVERY_SCOPE)).pendingDeletionIds).toEqual([
        record.id,
      ]);
      await reopened.close();
      await rm(resource.stateRoot, { recursive: true });
    });

    it("replays a stable outbox identity after sink success without an acknowledgement commit", async () => {
      const resource = await openRepository(T0);
      const eventPort = resource.repository.reliableEventPort(OWNER_ID, AGENT_ID);
      await eventPort.append({
        id: "event-replay-01",
        idempotencyKey: createIdempotencyKey("event-replay-01"),
        topic: "run.changed",
        payloadRef: "payload-event-01",
        occurredAt: T0,
      });
      const firstClaim = await resource.repository.reliableEventOutbox().claim({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        claimId: "claim-before-crash",
        claimedAt: T0,
        expiresAt: T1,
        limit: 10,
      });
      const observed: string[] = [firstClaim[0]?.event.id ?? "missing"];
      await resource.repository.close();

      const reopened = await SqliteProductStateRepository.open({
        stateRoot: resource.stateRoot,
        minimumFreeBytes: 0,
        now: () => T2,
      });
      expect((await reopened.recoverySnapshot()).recoveredExpiredClaimIds).toEqual([]);
      const database = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
      expect(
        database
          .prepare("SELECT publication_state, claim_id FROM reliable_events WHERE id = ?")
          .get("event-replay-01"),
      ).toEqual({ publication_state: "claimed", claim_id: "claim-before-crash" });
      database.prepare("UPDATE authority_leases SET expires_at = acquired_at").run();
      database.close();
      const recovery = await reopened.startupRecovery(RECOVERY_SCOPE);
      expect(recovery.recoveredExpiredClaimIds).toEqual(["event-replay-01"]);
      expect((await reopened.startupRecovery(RECOVERY_SCOPE)).recoveredExpiredClaimIds).toEqual([]);
      const sink: ReliableEventSinkPort = {
        publish: async (event: ReliableEventRecord) => {
          observed.push(event.id);
          return { eventId: event.id, outcome: "duplicate" };
        },
      };
      const publisher = new SqliteReliableEventPublisher({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        outbox: reopened.reliableEventOutbox(),
        sink,
        claimId: () => "claim-after-restart",
        now: () => T2,
      });
      expect((await publisher.publishBatch(10)).map(({ id }) => id)).toEqual(["event-replay-01"]);
      expect(observed).toEqual(["event-replay-01", "event-replay-01"]);
      const deduplicator = reopened.reliableEventConsumerDeduplicator();
      expect(
        await deduplicator.consumeOnce({
          consumerId: "projection-a",
          eventId: "event-replay-01",
          processedAt: T2,
        }),
      ).toBe(true);
      expect(
        await deduplicator.consumeOnce({
          consumerId: "projection-a",
          eventId: "event-replay-01",
          processedAt: T2,
        }),
      ).toBe(false);
      await reopened.close();
      await rm(resource.stateRoot, { recursive: true });
    });

    it("rejects startup recovery without a current scoped authority lease", async () => {
      const resource = await openRepository(T0);
      const eventPort = resource.repository.reliableEventPort(OWNER_ID, AGENT_ID);
      await eventPort.append({
        id: "event-authority-recovery-01",
        idempotencyKey: createIdempotencyKey("event-authority-recovery-01"),
        topic: "run.changed",
        payloadRef: "payload-event-01",
        occurredAt: T0,
      });
      await resource.repository.reliableEventOutbox().claim({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        claimId: "claim-authority-recovery",
        claimedAt: T0,
        expiresAt: T1,
        limit: 10,
      });
      await resource.repository.close();

      const reopened = await SqliteProductStateRepository.open({
        stateRoot: resource.stateRoot,
        minimumFreeBytes: 0,
        now: () => T2,
      });
      await expect(
        reopened.startupRecovery({
          ...RECOVERY_SCOPE,
          authorityLease: {
            leaseId: createAuthorityLeaseId("lease-missing"),
            fencingToken: 1,
          },
        }),
      ).rejects.toMatchObject({ code: "PORT_NOT_AUTHORITATIVE" });
      await expect(
        reopened.startupRecovery({
          ...RECOVERY_SCOPE,
          ownerId: createOwnerId("owner-other"),
        }),
      ).rejects.toMatchObject({ code: "PORT_NOT_AUTHORITATIVE" });
      await expect(
        reopened.startupRecovery({
          ...RECOVERY_SCOPE,
          authority: {
            ...AUTHORITY,
            fencingToken: 2,
          },
          authorityLease: {
            ...LEASE,
            fencingToken: 2,
          },
        }),
      ).rejects.toMatchObject({ code: "PORT_NOT_AUTHORITATIVE" });
      await reopened.close();

      const database = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
      database.prepare("UPDATE deployments SET fencing_token = fencing_token + 1").run();
      database.close();

      const superseded = await SqliteProductStateRepository.open({
        stateRoot: resource.stateRoot,
        minimumFreeBytes: 0,
        now: () => T2,
      });
      await expect(superseded.startupRecovery(RECOVERY_SCOPE)).rejects.toMatchObject({
        code: "PORT_NOT_AUTHORITATIVE",
      });
      await superseded.close();

      const unchanged = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
      expect(
        unchanged
          .prepare("SELECT publication_state, claim_id FROM reliable_events WHERE id = ?")
          .get("event-authority-recovery-01"),
      ).toEqual({ publication_state: "claimed", claim_id: "claim-authority-recovery" });
      unchanged.close();
      await rm(resource.stateRoot, { recursive: true });
    });

    it("reopens interrupted delivery work and reports other safe startup work", async () => {
      const resource = await openRepository(T0);
      const attention = resource.repository.attentionState();
      const record = {
        candidateId: "attention-recovery-01",
        candidateFingerprint: "fingerprint-recovery-01",
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId: RUN_ID,
        duplicateKey: "recovery-01",
        decision: {
          candidateId: "attention-recovery-01",
          level: "NOTIFY" as const,
          reasonCode: "recovery_test",
          interruptAuthorizationRef: null,
        },
        deliveryRequestId: "delivery-recovery-01",
        decidedAt: T0,
      };
      const delivery = {
        id: "delivery-recovery-01",
        candidateId: record.candidateId,
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId: RUN_ID,
        resultRef: "payload-attention-state-01",
        dataClassification: "private" as const,
        level: "NOTIFY" as const,
        status: "pending" as const,
        assignedClientId: null,
        attempts: 0,
        acknowledgementRef: null,
        lastErrorCode: null,
        createdAt: T0,
        updatedAt: T0,
      };
      await attention.commitDecision({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        expectedRevision: 0,
        record,
        delivery,
      });
      await attention.claimDelivery(delivery.id, "client-before-restart", T1);
      await resource.repository.authorizationStore().createApproval({
        id: "approval-recovery-01",
        revision: 1,
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId: RUN_ID,
        intentId: "intent-recovery-01",
        intentSnapshot: {
          id: "intent-recovery-01",
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          runId: RUN_ID,
          capabilityRef: "restaurant-search",
          operation: "search",
          resourceRef: "city:tokyo",
          dataClassification: "private",
          sideEffect: "none",
          estimatedCostMicros: 1,
          frequency: { count: 1, intervalMs: null },
          idempotencyKey: createIdempotencyKey("intent-recovery-01"),
          reversible: true,
          requestedAt: T0,
        },
        semanticSnapshotHash: "intent-recovery-hash",
        status: "pending",
        deliveryState: "queued_no_ui",
        requestedAt: T0,
        expiresAt: "2999-12-31T23:59:59.999Z",
        decidedAt: null,
        grantId: null,
      });
      await resource.repository.scheduler().upsert(
        {
          id: "job-recovery-01",
          ownerId: OWNER_ID,
          agentId: AGENT_ID,
          threadId: null,
          payloadRef: "payload-schedule-01",
          sourceProofRef: "proof-recovery-01",
          dataClassification: "private",
          authorizationRef: "grant-recovery-01",
          taskScopeRef: "scope-recovery-01",
          capabilityRef: "restaurant-monitor",
          operation: "scan",
          resourceRef: "restaurant:recovery",
          sideEffect: "none",
          estimatedCostMicros: 1,
          intervalMs: 60_000,
          minimumIntervalMs: 60_000,
          expiresAt: "2999-12-31T23:59:59.999Z",
          revokedAt: null,
          nextRunAt: T2,
          occurrence: 0,
          status: "active",
        },
        null,
      );
      await resource.repository.close();

      const database = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
      database
        .prepare(
          `INSERT INTO job_occurrences (
          id, job_id, owner_id, agent_id, stable_key, status, deployment_id,
          authority_epoch, fencing_token, attempt_count, deadline_at
        ) VALUES ('occurrence-recovery-01', 'job-recovery-01', ?, ?, 'stable-recovery-01',
          'retry_wait', 'deployment-conformance', 1, 1, 1, '2999-12-31T23:59:59.999Z')`,
        )
        .run(OWNER_ID, AGENT_ID);
      database.close();

      const reopened = await SqliteProductStateRepository.open({
        stateRoot: resource.stateRoot,
        minimumFreeBytes: 0,
        now: () => T2,
      });
      const recovery = await reopened.startupRecovery(RECOVERY_SCOPE);
      expect(recovery.unfinishedRunKeys).toContain(RUN_ID);
      expect(recovery.pendingApprovalRequestIds).toEqual(["approval-recovery-01"]);
      expect(recovery.recoveredDeliveryRequestIds).toEqual([delivery.id]);
      expect(recovery.pendingDeliveryRequestIds).toEqual([delivery.id]);
      expect(recovery.retryableJobOccurrenceIds).toEqual(["occurrence-recovery-01"]);
      expect(await reopened.attentionState().readDelivery(delivery.id)).toMatchObject({
        status: "pending",
        assignedClientId: null,
        lastErrorCode: "PROCESS_RESTARTED",
      });
      await reopened.close();
      await rm(resource.stateRoot, { recursive: true });
    });

    it("enforces scoped snapshots, persistent cursors and a retention watermark", async () => {
      const resource = await openRepository();
      const readModel = resource.repository.gatewayReadModel();
      const envelope = {
        schemaVersion: "gateway.v1" as const,
        messageId: "message-thread-snapshot",
        correlationId: "correlation-read-model",
        causationId: null,
        dataClassification: "private" as const,
        scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
        actor: { actorType: "system" as const, actorId: "projection" },
      };
      const threadSnapshot = {
        ...envelope,
        kind: "snapshot" as const,
        type: "thread.snapshot" as const,
        payload: {
          threadId: "thread-conformance",
          status: "open" as const,
          revision: 1,
          sessionIds: [SESSION_ID],
          runIds: [RUN_ID],
        },
      };
      await readModel.upsertThreadSnapshot(threadSnapshot);
      expect(
        await readModel.getThreadSnapshot({
          ...envelope,
          kind: "query",
          type: "thread.get_snapshot",
          payload: { threadId: "thread-conformance" },
        }),
      ).toEqual(threadSnapshot);
      await expect(
        readModel.getThreadSnapshot({
          ...envelope,
          scope: { ownerId: "owner-other", agentId: AGENT_ID },
          kind: "query",
          type: "thread.get_snapshot",
          payload: { threadId: "thread-conformance" },
        }),
      ).rejects.toMatchObject({ code: "PORT_NOT_FOUND" });
      await expect(
        readModel.upsertThreadSnapshot({
          ...threadSnapshot,
          payload: { ...threadSnapshot.payload, status: "closed" },
        }),
      ).rejects.toMatchObject({ code: "PORT_CONFLICT" });
      const runSnapshot = {
        ...envelope,
        kind: "snapshot" as const,
        type: "run.snapshot" as const,
        messageId: "message-run-snapshot",
        payload: {
          runId: RUN_ID,
          threadId: "thread-conformance",
          sessionId: SESSION_ID,
          triggerId: "trigger-conformance",
          status: "running" as const,
          revision: 1,
          latestSequence: 0,
          activeApprovalRequestId: null,
        },
      };
      await readModel.upsertRunSnapshot(runSnapshot);
      expect(
        await readModel.getRunSnapshot({
          ...envelope,
          kind: "query",
          type: "run.get_snapshot",
          payload: { runId: RUN_ID },
        }),
      ).toEqual(runSnapshot);

      const event = (cursor: string, sequence: number): StreamEvent => ({
        ...envelope,
        kind: "event",
        type: "stream.event",
        messageId: `message-${cursor}`,
        payload: {
          cursor,
          sessionId: SESSION_ID,
          threadId: "thread-conformance",
          runId: RUN_ID,
          turnId: null,
          parentEventId: null,
          sequence,
          occurredAt: T0,
          recordedAt: T0,
          eventType: "run.changed",
          payloadRef: null,
        },
      });
      await readModel.appendEvent(event("cursor-01", 1));
      await readModel.appendEvent(event("cursor-02", 2));
      expect(
        await readModel.queryTrace({
          ...envelope,
          kind: "query",
          type: "trace.query",
          payload: { sessionId: SESSION_ID, runId: RUN_ID, afterSequence: 0, limit: 10 },
        }),
      ).toHaveLength(2);
      await readModel.setRetentionWatermark(2, T1);
      await expect(
        (async () => {
          for await (const _item of readModel.subscribe({
            ...envelope,
            kind: "subscription",
            type: "events.subscribe",
            payload: {
              subscriptionId: "subscription-expired",
              sessionId: null,
              threadId: null,
              runId: null,
              afterCursor: "cursor-01",
            },
          })) {
          }
        })(),
      ).rejects.toMatchObject({ code: "PORT_NOT_FOUND" });
      const subscription = {
        ...envelope,
        kind: "subscription" as const,
        type: "events.subscribe" as const,
        payload: {
          subscriptionId: "subscription-01",
          sessionId: SESSION_ID,
          threadId: null,
          runId: null,
          afterCursor: null,
        },
      };
      const retained = [];
      for await (const item of readModel.subscribe(subscription))
        retained.push(item.payload.cursor);
      expect(retained).toEqual(["cursor-02"]);

      const database = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
      database
        .prepare("UPDATE threads SET status = 'trashed' WHERE id = 'thread-conformance'")
        .run();
      database.close();
      await expect(
        readModel.getThreadSnapshot({
          ...envelope,
          kind: "query",
          type: "thread.get_snapshot",
          payload: { threadId: "thread-conformance" },
        }),
      ).rejects.toMatchObject({ code: "PORT_NOT_FOUND" });
      await expect(
        readModel.getRunSnapshot({
          ...envelope,
          kind: "query",
          type: "run.get_snapshot",
          payload: { runId: RUN_ID },
        }),
      ).rejects.toMatchObject({ code: "PORT_NOT_FOUND" });
      expect(
        await readModel.queryTrace({
          ...envelope,
          kind: "query",
          type: "trace.query",
          payload: { sessionId: SESSION_ID, runId: RUN_ID, afterSequence: 0, limit: 10 },
        }),
      ).toEqual([]);
      const hidden = [];
      for await (const item of readModel.subscribe(subscription)) hidden.push(item.payload.cursor);
      expect(hidden).toEqual([]);

      await resource.repository.close();
      const reopened = await SqliteProductStateRepository.open({
        stateRoot: resource.stateRoot,
        minimumFreeBytes: 0,
        now: () => T2,
      });
      expect((await reopened.gatewayReadModel().metadata()).retentionWatermark).toBe(2);
      await reopened.close();
      await rm(resource.stateRoot, { recursive: true });
    });
  });
});

describe("process record durability", () => {
  function processEvent(id: string): Omit<TraceEvent, "sequence"> {
    return {
      id,
      schemaVersion: "trace.v1",
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      sessionId: SESSION_ID,
      threadId: createThreadId("thread-conformance"),
      runId: RUN_ID,
      turnId: null,
      parentEventId: null,
      causationId: null,
      correlationId: `run:${RUN_ID}`,
      actorId: "durability-test",
      dataClassification: "private",
      eventType: "runtime.message",
      payloadRef: null,
      occurredAt: T0,
      recordedAt: T0,
    };
  }

  it("commits Trace events without waiting for the disk and restores the full disk wait afterwards", async () => {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-process-durability-"));
    const databasePath = path.join(stateRoot, "product.sqlite");
    await seedRepository(databasePath, "running");
    const database = openQualifiedDatabase(databasePath);
    try {
      const operations = new SqliteDurableOperations(
        database,
        (code, message, details) => {
          throw new ApplicationPortError(code as PortErrorCode, message, details);
        },
        () => undefined,
      );
      const pragma = database.pragma.bind(database);
      const levels: string[] = [];
      database.pragma = ((source: string, options?: { simple?: boolean }) => {
        if (source.startsWith("synchronous =")) levels.push(source);
        return pragma(source, options);
      }) as typeof database.pragma;

      operations.execute("trace.appendNext", { event: processEvent("trace:durability:1") });
      expect(levels).toEqual(["synchronous = NORMAL", "synchronous = FULL"]);
      expect(pragma("synchronous", { simple: true })).toBe(2);

      levels.length = 0;
      operations.execute("trace.readRun", { runId: RUN_ID, afterSequence: 0, limit: 10 });
      database.transaction(() => {
        operations.execute("trace.appendNext", { event: processEvent("trace:durability:2") });
      })();
      expect(levels).toEqual([]);
      expect(pragma("synchronous", { simple: true })).toBe(2);
      expect(
        database.prepare("SELECT count(*) FROM trace_events WHERE run_id = ?").pluck().get(RUN_ID),
      ).toBe(2);
    } finally {
      database.close();
      await rm(stateRoot, { recursive: true });
    }
  });

  it("treats only Trace events and Trace payload artifacts as process records", () => {
    expect(isProcessRecordWrite("trace.append", {})).toBe(true);
    expect(isProcessRecordWrite("trace.appendNext", {})).toBe(true);
    expect(isProcessRecordWrite("runPayloadArtifact.commit", { purpose: "trace" })).toBe(true);
    for (const purpose of ["runtime_history", "context", "final_answer", "worker_result"])
      expect(isProcessRecordWrite("runPayloadArtifact.commit", { purpose })).toBe(false);
    expect(isProcessRecordWrite("trace.readRun", {})).toBe(false);
    expect(isProcessRecordWrite("runCheckpoint.compareAndSet", {})).toBe(false);
    expect(isProcessRecordWrite("event.append", {})).toBe(false);
  });
});
