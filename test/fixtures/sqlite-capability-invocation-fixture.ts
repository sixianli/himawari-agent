import { mkdtemp } from "node:fs/promises";
import path from "node:path";
import type {
  ApprovalRequest,
  CapabilityInvocationAuthority,
  GrantRecord,
} from "@himawari-agent/application";
import { claimFromRunExecutionLease, ThreadCommandService } from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createIdempotencyKey,
  createOwnerId,
  createRunExecutionLeaseId,
  createRunId,
  createSessionId,
  createThreadId,
} from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";

export const OWNER_ID = createOwnerId("owner-capability-invocation");

export const AGENT_ID = createAgentId("agent-capability-invocation");

export const OTHER_OWNER_ID = createOwnerId("owner-other-capability-invocation");

export const OTHER_AGENT_ID = createAgentId("agent-other-capability-invocation");

export const RUN_ID = createRunId("run-capability-invocation");

export const T0 = "2026-09-04T00:00:00.000Z";

export const T1 = "2026-09-04T00:00:01.000Z";

export const T2 = "2026-09-04T00:05:00.000Z";

export const EXECUTION_CONSUMER_ID = "fixture-consumer";

export const EXECUTION_LEASE_ID = "fixture-execution-lease";

export const SERVICE_AUTHORITY: CapabilityInvocationAuthority = {
  product: {
    deploymentId: createDeploymentId("deployment-capability-invocation"),
    authorityEpoch: 1,
    fencingToken: 1,
  },
  lease: {
    leaseId: createAuthorityLeaseId("lease-capability-invocation"),
    fencingToken: 1,
  },
  agentServiceInstanceId: "agent-service-instance-capability-invocation",
  agentServiceBootId: "agent-service-boot-capability-invocation",
  workerInstanceId: "worker-instance-capability-invocation",
  workerBootId: "worker-boot-capability-invocation",
};

export async function openRepository(realMessage = false): Promise<{
  readonly repository: SqliteProductStateRepository;
  readonly stateRoot: string;
}> {
  const stateRoot = await mkdtemp(path.join(testTemporaryRoot(), "h-"));
  const databasePath = path.join(stateRoot, "product.sqlite");
  await copyMigratedDatabase(databasePath);
  const database = openQualifiedDatabase(databasePath);
  database
    .prepare("INSERT INTO owners (id, revision) VALUES (?, 0), (?, 0)")
    .run(OWNER_ID, OTHER_OWNER_ID);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0), (?, ?, 0)")
    .run(AGENT_ID, OWNER_ID, OTHER_AGENT_ID, OTHER_OWNER_ID);
  database
    .prepare(
      `INSERT INTO deployments (
        id, owner_id, agent_id, revision, status, authority_epoch, fencing_token
      ) VALUES ('deployment-capability-invocation', ?, ?, 0, 'active', 1, 1)`,
    )
    .run(OWNER_ID, AGENT_ID);
  database
    .prepare(
      `INSERT INTO authority_leases (
        id, owner_id, agent_id, deployment_id, holder_id, authority_epoch,
        fencing_token, acquired_at, expires_at
      ) VALUES (?, ?, ?, 'deployment-capability-invocation', 'holder-capability-invocation',
        1, 1, ?, '2999-12-31T23:59:59.999Z')`,
    )
    .run(createAuthorityLeaseId("lease-capability-invocation"), OWNER_ID, AGENT_ID, T0);
  database
    .prepare(
      `INSERT INTO threads (
        id, owner_id, agent_id, revision, status, created_at, updated_at
      ) VALUES ('thread-capability-invocation', ?, ?, 0, 'open', ?, ?)`,
    )
    .run(OWNER_ID, AGENT_ID, T0, T0);
  database
    .prepare(
      `INSERT INTO payloads (
        ref, owner_id, agent_id, classification, storage_kind, ciphertext,
        content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type
      ) VALUES ('payload-capability-invocation-trigger', ?, ?, 'private', 'sqlite_blob', X'00',
        'sha256:capability-invocation-trigger', 'fixture', 'fixture-key', 'active', ?,
        'application/octet-stream')`,
    )
    .run(OWNER_ID, AGENT_ID, T0);
  database
    .prepare(
      `INSERT INTO triggers (
        id, owner_id, agent_id, thread_id, idempotency_key, source_type,
        source_id, payload_ref, source_proof_ref, occurred_at
      ) VALUES ('trigger-capability-invocation', ?, ?, 'thread-capability-invocation',
        'trigger-capability-invocation', 'user_message', 'fixture-source',
        'payload-capability-invocation-trigger', 'fixture-proof', ?)`,
    )
    .run(OWNER_ID, AGENT_ID, T0);
  database
    .prepare(
      `INSERT INTO runs (
        id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
        status, created_at, updated_at
      ) VALUES (?, ?, ?, 'thread-capability-invocation', 'session-capability-invocation',
        'trigger-capability-invocation', 1, 'running', ?, ?)`,
    )
    .run(RUN_ID, OWNER_ID, AGENT_ID, T0, T0);
  if (realMessage) {
    database.prepare("DELETE FROM runs WHERE id=?").run(RUN_ID);
    database.prepare("DELETE FROM triggers WHERE id='trigger-capability-invocation'").run();
    database.prepare("DELETE FROM threads WHERE id='thread-capability-invocation'").run();
  }
  database.close();
  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    minimumFreeBytes: 0,
    now: () => T1,
  });
  if (realMessage) {
    const protector = new EnvelopePayloadProtector({
      keys: new InMemoryDevelopmentSecretSource({ "scope-test@v1": new Uint8Array(32).fill(42) }),
      activeKey: { keyRef: "scope-test", kekVersion: "v1", dekVersion: "dek-v1" },
    });
    await repository.payloadStore(OWNER_ID, AGENT_ID).put(
      await protector.protect({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        ref: "restart-prompt",
        dataClassification: "private",
        contentType: "text/plain",
        plaintext: Buffer.from("执行原先授权的操作"),
        createdAt: T1,
      }),
    );
    const commands = new ThreadCommandService({
      repository: repository.threadRepository(),
      clock: { now: () => T1 },
      authority: () => SERVICE_AUTHORITY.product,
    });
    const thread = await commands.create({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      threadId: createThreadId("thread-capability-invocation"),
      idempotencyKey: "restart-thread",
      resultRef: "restart-prompt",
    });
    await commands.admitOwnerMessage({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      threadId: thread.thread.id,
      expectedThreadRevision: thread.thread.revision,
      sessionId: createSessionId("session-capability-invocation"),
      runId: RUN_ID,
      idempotencyKey: "restart-message",
      contentRef: "restart-prompt",
      sourceProofRef: "fixture-owner",
      dataClassification: "private",
      resultRef: "restart-prompt",
    });
    const execution = await repository
      .runDispatch(
        OWNER_ID,
        AGENT_ID,
        SERVICE_AUTHORITY.product,
        SERVICE_AUTHORITY.lease,
        EXECUTION_CONSUMER_ID,
      )
      .claim({
        runId: RUN_ID,
        expectedRunRevision: 1,
        expectedLeaseRevision: 0,
        executionLeaseId: createRunExecutionLeaseId(EXECUTION_LEASE_ID),
        claimedAt: T0,
        expiresAt: T2,
      });
    for (const [index, nextStatus] of (["building_context", "running"] as const).entries())
      await repository.runLifecycle(OWNER_ID, AGENT_ID, SERVICE_AUTHORITY.product).transitionRun({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId: RUN_ID,
        expectedRevision: index + 1,
        nextStatus,
        idempotencyKey: createIdempotencyKey(`restart-seed:${nextStatus}`),
        commandFingerprint: `restart-seed:${nextStatus}`,
        authority: SERVICE_AUTHORITY.lease,
        executionLease: claimFromRunExecutionLease(execution),
        payloadRef: "restart-prompt",
      });
  }
  return { repository, stateRoot };
}

export function grantApproval(): ApprovalRequest {
  return {
    id: "approval-capability-invocation-grant",
    revision: 1,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    runId: RUN_ID,
    intentId: "intent-capability-invocation-grant",
    intentSnapshot: {
      id: "intent-capability-invocation-grant",
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      runId: RUN_ID,
      capabilityRef: "capability-invocation",
      operation: "read",
      resourceRef: "resource-capability-invocation",
      dataClassification: "private",
      sideEffect: "none",
      estimatedCostMicros: 0,
      frequency: { count: 1, intervalMs: null },
      idempotencyKey: createIdempotencyKey("intent-capability-invocation-grant"),
      reversible: true,
      requestedAt: T0,
    },
    semanticSnapshotHash: "hash-capability-invocation-grant",
    status: "pending",
    deliveryState: "deliverable",
    requestedAt: T0,
    expiresAt: T2,
    decidedAt: null,
    grantId: null,
  };
}

export function grant(): GrantRecord {
  return {
    id: "grant-capability-invocation",
    revision: 1,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    kind: "one_time",
    scope: {
      capabilityRef: "capability-invocation",
      operations: ["read"],
      exactResourceRef: null,
      resourcePrefixes: [],
      maxDataClassification: "private",
      sideEffects: ["none"],
      maxCostMicrosPerUse: 0,
      maxFrequency: { count: 1, intervalMs: null },
    },
    intentFingerprint: "fingerprint-capability-invocation-grant",
    sourceApprovalRequestId: "approval-capability-invocation-grant",
    validFrom: T0,
    expiresAt: T2,
    maxUses: 1,
    uses: 0,
    maxTotalCostMicros: 0,
    spentCostMicros: 0,
    revokedAt: null,
    revocationReasonCode: null,
  };
}
