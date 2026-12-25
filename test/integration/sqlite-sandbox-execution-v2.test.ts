import { createHash } from "node:crypto";
import type { RunArtifactKey } from "@himawari-agent/application";
import {
  ExecutionEnvironmentError,
  recoverSandboxExecutionsAtStartup,
  SandboxExecutionReconciliationService,
  type SandboxExecutionRecord,
} from "@himawari-agent/application";
import { createRunId } from "@himawari-agent/domain";
import {
  SANDBOX_EXECUTION_BACKEND_REFS,
  type SandboxExecutionFacts,
  SRT_BACKEND_REF,
  SRT_TASK_ENVIRONMENT_BACKEND_REF,
  sandboxExecutionFactsSchema,
  sandboxExecutionPlanCandidateV2Schema,
} from "@himawari-agent/execution-contracts";
import { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { describe, expect, it, vi } from "vitest";
import { SANDBOX_RESERVATION_NEVER_STARTED_SQL } from "../../packages/persistence-sqlite/src/sqlite-sandbox-reservation-never-started.ts";
import {
  sandboxV2Admission as admission,
  sandboxV2Call as call,
  reconciliationBackend,
} from "../fixtures/sandbox-execution-v2-fixture.ts";
import {
  AGENT_ID,
  OWNER_ID,
  openSandboxJournal,
  outputPayload,
  SERVICE_AUTHORITY,
  T1,
  T2,
} from "../fixtures/sqlite-capability-invocation-fixture.ts";
import {
  append,
  context,
  evidence,
  type Fixture,
  resource,
  sqliteComponentContracts,
  start,
} from "./sqlite-sandbox-execution-contracts.fixture.ts";

describe.each(["worker"] as const)("SQLite component contracts (%s)", sqliteComponentContracts);

const R2P2_BACKEND = "srt-task-environment";
const R2P2_ENVIRONMENT = "environment-r2p2";
const R2P2_EXECUTION_JOB = "execution-job-r2p2";
const R2P2_RUNTIME_INSTANCE = "r2p2-daemon";
const R2P2_RUNTIME_ENVIRONMENT = "c".repeat(64);
const R2P2_CREATE_INTENT = "r2p2-environment-create";
const R2P2_POLICY_DIGEST = "e".repeat(64);

function residentTaskEnvironmentShare(f: Fixture) {
  const base = admission(f);
  const plan = sandboxExecutionPlanCandidateV2Schema.parse({
    ...base.plan,
    backendRef: R2P2_BACKEND,
  });
  const supervisor = {
    supervisorId: R2P2_RUNTIME_ENVIRONMENT,
    bootId: R2P2_RUNTIME_INSTANCE,
    epoch: 1,
  };
  const facts = sandboxExecutionFactsSchema.parse({
    schemaVersion: "sandbox-execution.v2",
    environment: {
      schemaVersion: "sandbox-execution.v2",
      kind: "container",
      environmentId: plan.environmentId,
      resourceRef: null,
      creator: plan.identity,
      mode: plan.mode,
      backendRef: R2P2_BACKEND,
      authorizationRef: plan.authorizationRef,
      scopeDigest: plan.binding.scopeDigest,
      policyDigest: R2P2_POLICY_DIGEST,
      deadlineAt: plan.effectiveDeadlineAt,
      supervisor,
      workspaceConflictRefs: ["workspace"],
      taskEnvironmentId: R2P2_ENVIRONMENT,
      executionJobId: R2P2_EXECUTION_JOB,
      environmentGeneration: 1,
      runtimeInstanceId: R2P2_RUNTIME_INSTANCE,
      runtimeEnvironmentId: R2P2_RUNTIME_ENVIRONMENT,
      createIntentId: R2P2_CREATE_INTENT,
      stopFence: 0,
    },
    result: null,
    effect: { kind: "unknown", reasonCode: "SANDBOX_NOT_STARTED" },
    resource: {
      schemaVersion: "sandbox-execution.v2",
      environmentId: plan.environmentId,
      creator: plan.identity,
      policyDigest: R2P2_POLICY_DIGEST,
      scopeDigest: plan.binding.scopeDigest,
      sequence: 1,
      occurredAt: T1,
      supervisor,
      resourceRef: null,
      status: { kind: "foreground" },
      metrics: null,
      supervision: "initializing",
      cleanup: "pending",
    },
  });
  return { ...base, plan, facts };
}

function residentReleased(record: SandboxExecutionRecord): SandboxExecutionFacts {
  const old = record.facts.resource;
  const common = old as typeof old & { evidence?: unknown; reasonCode?: string };
  const {
    supervision: _supervision,
    cleanup: _cleanup,
    evidence: _evidence,
    reasonCode: _reasonCode,
    ...rest
  } = common;
  return sandboxExecutionFactsSchema.parse({
    ...record.facts,
    resource: {
      ...rest,
      sequence: old.sequence + 1,
      occurredAt: T1,
      supervision: "released",
      cleanup: "process_group_gone",
      evidence: {
        ...evidence,
        qualificationRef: record.plan.binding.qualificationRef,
        profileRef: record.plan.binding.profileRef,
        validUntil: T2,
        subject: { kind: "task_environment", environmentId: R2P2_ENVIRONMENT },
      },
    },
  });
}

function seedResidentEnvironment(f: Fixture, runId: string, released: boolean) {
  f.database
    .prepare(`INSERT INTO execution_jobs
      (execution_job_id,owner_id,agent_id,run_id,host_id,created_at)
      VALUES (?,?,?,?,?,?)`)
    .run(R2P2_EXECUTION_JOB, OWNER_ID, AGENT_ID, runId, "sandbox-host", T1);
  f.database
    .prepare(`INSERT INTO execution_environments
      (environment_id,execution_job_id,role,generation,state,rotation_reason,backend_ref,
       envelope_json,envelope_digest,policy_digest,image_digest,runner_digest,deadline_at,
       create_intent_id,created_at,updated_at)
      VALUES (?,?,'primary',1,?,'initial',?,'{}',?,?,?,?,?,?,?,?)`)
    .run(
      R2P2_ENVIRONMENT,
      R2P2_EXECUTION_JOB,
      released ? "released" : "reserved",
      R2P2_BACKEND,
      "a".repeat(64),
      R2P2_POLICY_DIGEST,
      "b".repeat(64),
      "c".repeat(64),
      T2,
      R2P2_CREATE_INTENT,
      T1,
      T1,
    );
  if (!released) return;
  f.database
    .prepare(`INSERT INTO execution_environment_stop_intents
      (environment_id,stop_fence,stop_intent_id,reason,stopped_resource_refs_json,requested_at,acknowledged_at,authority_json)
      VALUES (?,1,?,'run_cancelled','[]',?,?,?)`)
    .run(R2P2_ENVIRONMENT, "r2p2-stop-intent", T1, T1, JSON.stringify(SERVICE_AUTHORITY));
  f.database
    .prepare(`INSERT INTO execution_environment_release_receipts
      (environment_id,basis,stop_fence,accepted_at,proof_json,authority_json)
      VALUES (?,'process_group_gone',1,?,?,?)`)
    .run(R2P2_ENVIRONMENT, T1, JSON.stringify({}), JSON.stringify(SERVICE_AUTHORITY));
}

async function strandedResidentRun(environmentReleased: boolean, effectiveDeadlineAt = T2) {
  const f = await openSandboxJournal();
  const share = residentTaskEnvironmentShare(f);
  const plan =
    effectiveDeadlineAt === T2
      ? share.plan
      : sandboxExecutionPlanCandidateV2Schema.parse({ ...share.plan, effectiveDeadlineAt });
  const firstFacts =
    effectiveDeadlineAt === T2
      ? share.facts
      : sandboxExecutionFactsSchema.parse({
          ...share.facts,
          environment: { ...share.facts.environment, deadlineAt: effectiveDeadlineAt },
        });
  let record = start(f, { ...share, plan, facts: firstFacts });
  record = append(f, record, resource(record, "stopping"));
  record = append(f, record, residentReleased(record));
  const runId = createRunId(record.plan.identity.runId);
  f.database.prepare("UPDATE runs SET status='reconciling_external_result' WHERE id=?").run(runId);
  f.database.prepare("UPDATE run_execution_leases SET released_at=? WHERE run_id=?").run(T1, runId);
  f.database
    .prepare(`INSERT INTO run_coordination_checkpoints
      (run_id,owner_id,agent_id,revision,phase,context_ref,runtime_event_count,diagnostic_code,updated_at)
      VALUES (?,?,?,1,'reconciling_external_result',?,1,'RUNTIME_TOOL_RESULT_UNKNOWN',?)`)
    .run(runId, OWNER_ID, AGENT_ID, "payload-capability-invocation-trigger", T1);
  seedResidentEnvironment(f, runId, environmentReleased);
  const reopened = await SqliteProductStateRepository.open({
    stateRoot: f.resource.stateRoot,
    minimumFreeBytes: 0,
    now: () => T1,
  });
  const { createProductionSandboxStream } = await import(
    "../../apps/agent-service/src/production-sandbox-stream.ts"
  );
  let next = 0;
  const stream = createProductionSandboxStream({
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    payloads: reopened.payloadStore(OWNER_ID, AGENT_ID),
    protector: f.protector,
    artifacts: () => reopened.runPayloadArtifactPort(OWNER_ID, AGENT_ID, SERVICE_AUTHORITY),
    clock: { now: () => T1 },
    ids: { next: () => `resident-claim-${++next}` },
  });
  await stream.append(record, {
    index: 0,
    offset: 0,
    bytesBase64: Buffer.from("resident-stream-output").toString("base64"),
    end: true,
    termination: { exitCode: 0, reasonCode: "exited", taskProcessExited: true },
  });
  return { f, reopened, runId, record, stream };
}

function linkResidentEnvironmentCall(f: Fixture, record: SandboxExecutionRecord) {
  f.database
    .prepare(`INSERT INTO execution_environment_calls
      (environment_id,invocation_id,receipt_ref,claims_json,linked_at)
      VALUES (?,?,?,?,?)`)
    .run(
      R2P2_ENVIRONMENT,
      record.plan.identity.invocationId,
      record.plan.identity.receiptRef,
      "[]",
      T1,
    );
}

function replaceResidentReleaseBasis(f: Fixture, basis: string) {
  const receipt = f.database
    .prepare(
      "SELECT stop_fence AS stopFence, accepted_at AS acceptedAt, authority_json AS authorityJson FROM execution_environment_release_receipts WHERE environment_id=?",
    )
    .get(R2P2_ENVIRONMENT) as
    | { stopFence: number; acceptedAt: string; authorityJson: string }
    | undefined;
  if (!receipt) throw new Error("missing resident environment release receipt");
  f.database
    .prepare("DELETE FROM execution_environment_release_receipts WHERE environment_id=?")
    .run(R2P2_ENVIRONMENT);
  f.database
    .prepare(`INSERT INTO execution_environment_release_receipts
      (environment_id,basis,stop_fence,accepted_at,proof_json,authority_json)
      VALUES (?,?,?,?,?,?)`)
    .run(
      R2P2_ENVIRONMENT,
      basis,
      receipt.stopFence,
      receipt.acceptedAt,
      basis === "create_not_dispatched" ? null : JSON.stringify({}),
      receipt.authorityJson,
    );
}

function supersedeResidentAuthority(f: Fixture) {
  f.database.prepare("UPDATE deployments SET fencing_token=2").run();
  f.database.prepare("UPDATE authority_leases SET fencing_token=2").run();
  return {
    ...SERVICE_AUTHORITY,
    product: { ...SERVICE_AUTHORITY.product, fencingToken: 2 },
    lease: { ...SERVICE_AUTHORITY.lease, fencingToken: 2 },
  };
}

function lostResidentResult(record: SandboxExecutionRecord) {
  return sandboxExecutionFactsSchema.parse({
    ...record.facts,
    effect: { kind: "unknown", reasonCode: "SANDBOX_TOOL_RESULT_LOST" },
    result: {
      schemaVersion: "sandbox-execution.v2",
      identity: record.plan.identity,
      environmentId: record.plan.environmentId,
      policyDigest: record.facts.environment.policyDigest,
      contract: {
        ref: record.plan.operationContract.ref,
        version: record.plan.operationContract.version,
      },
      occurredAt: T1,
      kind: "error",
      reasonCode: "SANDBOX_TOOL_RESULT_LOST",
      termination: { type: "failure" },
      output: { ref: "resident-lost-output", digest: "a".repeat(64), byteLength: 11 },
    },
  });
}

it("[R2-P2] refuses to import a resident task environment's foreground result while its environment is unreleased", async () => {
  const { f, reopened, record } = await strandedResidentRun(false);
  try {
    linkResidentEnvironmentCall(f, record);
    const journal = reopened.sandboxExecutionJournal(OWNER_ID, AGENT_ID);
    const before = await journal.read(record.plan.identity);
    await expect(
      journal.importResult({
        identity: record.plan.identity,
        expectedSequence: record.facts.resource.sequence,
        expectedOperationRevision: record.operationRevision,
        authority: SERVICE_AUTHORITY,
        now: T1,
        facts: record.facts,
        context: context(record, record.facts),
        payload: outputPayload(),
        source: { binding: "", digest: "a".repeat(64), byteLength: 11, artifacts: [] },
      }),
    ).rejects.toMatchObject({
      code: "PORT_NOT_AUTHORITATIVE",
      message: "Foreground result recovery is unavailable",
    });
    expect(await journal.read(record.plan.identity)).toEqual(before);
  } finally {
    await reopened.close();
    await f.close();
  }
});

it("[R2-P2] refuses to record a resident task environment's lost tool result while its environment is unreleased", async () => {
  const { f, reopened, record } = await strandedResidentRun(false);
  try {
    linkResidentEnvironmentCall(f, record);
    const authority = supersedeResidentAuthority(f);
    const journal = reopened.sandboxExecutionJournal(OWNER_ID, AGENT_ID);
    const before = await journal.read(record.plan.identity);
    const facts = lostResidentResult(record);
    await expect(
      journal.recordOperation({
        identity: record.plan.identity,
        expectedSequence: record.facts.resource.sequence,
        expectedOperationRevision: record.operationRevision,
        facts,
        authority,
        now: T1,
        context: context(record, facts),
      }),
    ).rejects.toMatchObject({
      code: "PORT_NOT_AUTHORITATIVE",
      message: "Lost result recovery is not authorized",
    });
    expect(await journal.read(record.plan.identity)).toEqual(before);
  } finally {
    await reopened.close();
    await f.close();
  }
});

it("[R2-P2] passes a released resident environment's lost-result authorization once its release is confirmed and the call is recorded", async () => {
  const { f, reopened, record } = await strandedResidentRun(true);
  try {
    linkResidentEnvironmentCall(f, record);
    const authority = supersedeResidentAuthority(f);
    const journal = reopened.sandboxExecutionJournal(OWNER_ID, AGENT_ID);
    const facts = lostResidentResult(record);
    await expect(
      journal.recordOperation({
        identity: record.plan.identity,
        expectedSequence: record.facts.resource.sequence,
        expectedOperationRevision: record.operationRevision,
        facts,
        authority,
        now: T1,
        context: context(record, facts),
      }),
    ).rejects.toMatchObject({
      code: "PORT_CONFLICT",
      message: "Output is not durably bound to invocation",
    });
  } finally {
    await reopened.close();
    await f.close();
  }
});

it("[R2-P2] refuses a released resident environment's result recovery when its release basis never dispatched the call", async () => {
  const { f, reopened, record } = await strandedResidentRun(true);
  try {
    linkResidentEnvironmentCall(f, record);
    replaceResidentReleaseBasis(f, "create_not_dispatched");
    const journal = reopened.sandboxExecutionJournal(OWNER_ID, AGENT_ID);
    const before = await journal.read(record.plan.identity);
    await expect(
      journal.readResultRecovery({
        identity: record.plan.identity,
        authority: SERVICE_AUTHORITY,
        now: T1,
      }),
    ).rejects.toMatchObject({
      code: "PORT_NOT_AUTHORITATIVE",
      message: "Foreground result recovery is unavailable",
    });
    expect(await journal.read(record.plan.identity)).toEqual(before);
  } finally {
    await reopened.close();
    await f.close();
  }
});

it("[R2-P2] refuses a released resident environment's result recovery while its environment call record is missing", async () => {
  const { f, reopened, record } = await strandedResidentRun(true);
  try {
    const journal = reopened.sandboxExecutionJournal(OWNER_ID, AGENT_ID);
    const before = await journal.read(record.plan.identity);
    await expect(
      journal.readResultRecovery({
        identity: record.plan.identity,
        authority: SERVICE_AUTHORITY,
        now: T1,
      }),
    ).rejects.toMatchObject({
      code: "PORT_NOT_AUTHORITATIVE",
      message: "Foreground result recovery is unavailable",
    });
    expect(await journal.read(record.plan.identity)).toEqual(before);
  } finally {
    await reopened.close();
    await f.close();
  }
});

it("[R2-P2] permits a released resident environment's result recovery once its release is confirmed and the call is recorded", async () => {
  const { f, reopened, record } = await strandedResidentRun(true);
  try {
    linkResidentEnvironmentCall(f, record);
    const journal = reopened.sandboxExecutionJournal(OWNER_ID, AGENT_ID);
    await expect(
      journal.readResultRecovery({
        identity: record.plan.identity,
        authority: SERVICE_AUTHORITY,
        now: T1,
      }),
    ).resolves.toMatchObject({ receipt: { receiptRef: record.plan.identity.receiptRef } });
  } finally {
    await reopened.close();
    await f.close();
  }
});

it("[R2-P2] claims a resident task environment's stream-recoverable tool result once its environment is released", async () => {
  const { f, reopened, runId } = await strandedResidentRun(true);
  try {
    const dispatch = reopened.runDispatch(
      OWNER_ID,
      AGENT_ID,
      SERVICE_AUTHORITY.product,
      SERVICE_AUTHORITY.lease,
      "resident-claim",
    );
    const candidates = await dispatch.listClaimable({ now: T1, limit: 10 });
    expect(candidates).toEqual([expect.objectContaining({ runId, action: "resume_tool_result" })]);
  } finally {
    await reopened.close();
    await f.close();
  }
});

it("[R2-P2] refuses to claim a resident task environment's tool result while its environment is unreleased", async () => {
  const { f, reopened } = await strandedResidentRun(false);
  try {
    const dispatch = reopened.runDispatch(
      OWNER_ID,
      AGENT_ID,
      SERVICE_AUTHORITY.product,
      SERVICE_AUTHORITY.lease,
      "resident-claim-blocked",
    );
    expect(await dispatch.listClaimable({ now: T1, limit: 10 })).toEqual([]);
  } finally {
    await reopened.close();
    await f.close();
  }
});

const PARITY_CASES = {
  [SRT_BACKEND_REF]: "one_shot_srt",
  [SRT_TASK_ENVIRONMENT_BACKEND_REF]: "task_environment",
} as const;

async function parityStream(reopened: SqliteProductStateRepository, f: Fixture) {
  const { createProductionSandboxStream } = await import(
    "../../apps/agent-service/src/production-sandbox-stream.ts"
  );
  let next = 0;
  return createProductionSandboxStream({
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    payloads: reopened.payloadStore(OWNER_ID, AGENT_ID),
    protector: f.protector,
    artifacts: () => reopened.runPayloadArtifactPort(OWNER_ID, AGENT_ID, SERVICE_AUTHORITY),
    clock: { now: () => T1 },
    ids: { next: () => `parity-stream-${++next}` },
  });
}

async function commitParityArtifact(
  reopened: SqliteProductStateRepository,
  f: Fixture,
  record: SandboxExecutionRecord,
  operationKey: string,
) {
  const name = createHash("sha256").update(operationKey).digest("hex").slice(0, 16);
  const payload = await f.protector.protect({
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    ref: `parity-artifact-${name}`,
    dataClassification: "restricted",
    contentType: "application/json",
    plaintext: new TextEncoder().encode(JSON.stringify({ operationKey })),
    createdAt: T1,
  });
  return reopened.runPayloadArtifactPort(OWNER_ID, AGENT_ID, SERVICE_AUTHORITY).commit({
    runId: createRunId(record.plan.identity.runId),
    purpose: "trace",
    operationKey: operationKey as RunArtifactKey,
    payload,
  });
}

const PARITY_DEADLINE_AT = new Date(Date.parse(T1) + 250).toISOString();
const PARITY_RECOVERY_NOW = new Date(Date.parse(T1) + 500).toISOString();

async function strandedOneShotDeadlineRun() {
  const f = await openSandboxJournal();
  const base = admission(f);
  const plan = sandboxExecutionPlanCandidateV2Schema.parse({
    ...base.plan,
    effectiveDeadlineAt: PARITY_DEADLINE_AT,
  });
  const facts = sandboxExecutionFactsSchema.parse({
    ...base.facts,
    environment: { ...base.facts.environment, deadlineAt: PARITY_DEADLINE_AT },
  });
  let record = start(f, { ...base, plan, facts });
  record = append(f, record, resource(record, "stopping"));
  record = append(f, record, resource(record, "released"));
  const reopened = await SqliteProductStateRepository.open({
    stateRoot: f.resource.stateRoot,
    minimumFreeBytes: 0,
    now: () => T1,
  });
  const controlKey = `sandbox-control:${createHash("sha256").update(JSON.stringify(record.plan.identity)).digest("hex")}`;
  await commitParityArtifact(reopened, f, record, controlKey);
  record = call(f, "read", record.plan.identity) as SandboxExecutionRecord;
  const stream = await parityStream(reopened, f);
  await stream.append(record, {
    index: 0,
    offset: 0,
    bytesBase64: Buffer.from("parity-deadline-output").toString("base64"),
    end: true,
    termination: { exitCode: null, reasonCode: "deadline", taskProcessExited: true },
  });
  return { f, reopened, record, stream };
}

describe("[R2-P2] sandbox backend parity", () => {
  it("[R2-P2] keeps the parity table aligned with every named product backend", () => {
    expect(Object.keys(PARITY_CASES).sort()).toEqual([...SANDBOX_EXECUTION_BACKEND_REFS].sort());
  });

  it.each([
    [
      SRT_BACKEND_REF,
      "EXECUTION_STOP_UNCONFIRMED",
      "SANDBOX_TASK_ENVIRONMENT_STOP_UNCONFIRMED",
      [],
    ],
    [
      SRT_TASK_ENVIRONMENT_BACKEND_REF,
      "EXECUTION_STOP_UNCONFIRMED",
      "SANDBOX_TASK_ENVIRONMENT_STOP_UNCONFIRMED",
      [1000, 2000, 4000],
    ],
    [
      SRT_TASK_ENVIRONMENT_BACKEND_REF,
      "private backend diagnostic",
      "SANDBOX_RECONCILIATION_UNCONFIRMED",
      [],
    ],
  ] as const)(
    "[R2-P2] schedules a bound %s stop again after %s only when its task environment stop is unconfirmed",
    async (backendRef, failure, reasonCode, delays) => {
      const f = await openSandboxJournal();
      let opened: SqliteProductStateRepository | undefined;
      try {
        const record = start(
          f,
          backendRef === SRT_BACKEND_REF ? admission(f) : residentTaskEnvironmentShare(f),
        );
        f.database
          .prepare("UPDATE runs SET status='reconciling_external_result' WHERE id=?")
          .run(record.plan.identity.runId);
        opened = await SqliteProductStateRepository.open({
          stateRoot: f.resource.stateRoot,
          minimumFreeBytes: 0,
          now: () => T1,
        });
        const preparations = opened.sandboxExecutionPreparations(OWNER_ID, AGENT_ID);
        let clock = T1;
        const stop = vi.fn(async () => {
          throw failure === "EXECUTION_STOP_UNCONFIRMED"
            ? new ExecutionEnvironmentError(failure)
            : new Error(failure);
        });
        const service = new SandboxExecutionReconciliationService({
          hostId: record.plan.identity.hostId,
          journal: {
            read: async (identity) => call(f, "read", identity),
            append: async (input) => call(f, "append", input),
            beginRecovery: async (input) => call(f, "beginRecovery", input),
            finishRecovery: async (input) => call(f, "finishRecovery", input),
          },
          evidence: {
            verify: async () => {
              throw new Error("unexpected verification");
            },
          },
          now: () => clock,
          timeoutMs: 1000,
          backend: reconciliationBackend({
            inspect: async () => {
              throw new Error("unexpected inspect");
            },
            stop,
          }),
        });
        const current = () => call(f, "read", record.plan.identity) as SandboxExecutionRecord;
        const schedule = () =>
          preparations.scheduleRecovery({
            identity: record.plan.identity,
            authority: SERVICE_AUTHORITY,
            now: clock,
            expectedSequence: current().facts.resource.sequence,
            expectedRecoveryRevision: current().recovery?.revision ?? 0,
          });
        let scheduled = await schedule();
        expect(scheduled).toMatchObject({
          status: "scheduled",
          action: "stop",
          attempts: 0,
        });
        const reconcile = (expectedRecoveryRevision: number) =>
          service.reconcile({
            identity: record.plan.identity,
            expectedSequence: current().facts.resource.sequence,
            authority: SERVICE_AUTHORITY,
            action: "stop",
            expectedRecoveryRevision,
          });
        const attempts = delays.length === 0 ? [null] : delays;
        for (const [index, delay] of attempts.entries()) {
          if (!scheduled) throw new Error("scheduled recovery missing");
          await reconcile(scheduled.revision);
          const failed = current().recovery;
          expect(failed).toMatchObject({
            status: "unresolved",
            action: "stop",
            reasonCode,
            attempts: index + 1,
            finishedAt: clock,
          });
          const retry = await schedule();
          if (delay === null) {
            expect(retry).toBeUndefined();
            expect(current().recovery).toEqual(failed);
            continue;
          }
          const retryAt = new Date(Date.parse(clock) + delay).toISOString();
          expect(retry).toMatchObject({
            status: "scheduled",
            action: "stop",
            attempts: index + 1,
            nextAttemptAt: retryAt,
          });
          if (!retry) throw new Error("retry schedule missing");
          clock = new Date(Date.parse(retryAt) - 1).toISOString();
          await expect(reconcile(retry.revision)).rejects.toThrow("Scheduled recovery changed");
          expect(current().recovery).toEqual(retry);
          scheduled = retry;
          clock = retryAt;
        }
        expect(stop).toHaveBeenCalledTimes(attempts.length);
        expect(
          f.database
            .prepare(
              "SELECT count(*) AS activeClaims FROM sandbox_workspace_occupancy WHERE job_id=? AND released_at IS NULL",
            )
            .get(record.plan.identity.jobId),
        ).toEqual({ activeClaims: 1 });
      } finally {
        await opened?.close();
        await f.close();
      }
    },
  );

  it.each([SRT_BACKEND_REF, SRT_TASK_ENVIRONMENT_BACKEND_REF] as const)(
    "[R2-P2] schedules a bound %s stop again after the next start when a service shutdown interrupted it",
    async (backendRef) => {
      const f = await openSandboxJournal();
      let opened: SqliteProductStateRepository | undefined;
      try {
        const record = start(
          f,
          backendRef === SRT_BACKEND_REF ? admission(f) : residentTaskEnvironmentShare(f),
        );
        const identity = record.plan.identity;
        f.database
          .prepare("UPDATE runs SET status='reconciling_external_result' WHERE id=?")
          .run(identity.runId);
        opened = await SqliteProductStateRepository.open({
          stateRoot: f.resource.stateRoot,
          minimumFreeBytes: 0,
          now: () => T1,
        });
        const preparations = opened.sandboxExecutionPreparations(OWNER_ID, AGENT_ID);
        let reached!: () => void;
        const entered = new Promise<void>((resolve) => {
          reached = resolve;
        });
        let stopCalls = 0;
        const stop = vi.fn(async (_record: SandboxExecutionRecord, signal: AbortSignal) => {
          stopCalls += 1;
          if (stopCalls > 1) throw new Error("private backend diagnostic");
          reached();
          await new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
          throw new Error("late host response");
        });
        const service = new SandboxExecutionReconciliationService({
          hostId: identity.hostId,
          journal: {
            read: async (value) => call(f, "read", value),
            append: async (input) => call(f, "append", input),
            beginRecovery: async (input) => call(f, "beginRecovery", input),
            finishRecovery: async (input) => call(f, "finishRecovery", input),
          },
          evidence: {
            verify: async () => {
              throw new Error("unexpected verification");
            },
          },
          now: () => T1,
          timeoutMs: 1000,
          backend: reconciliationBackend({
            inspect: async () => {
              throw new Error("unexpected inspect");
            },
            stop,
          }),
        });
        const current = () => call(f, "read", identity) as SandboxExecutionRecord;
        const schedule = (authority: typeof SERVICE_AUTHORITY) =>
          preparations.scheduleRecovery({
            identity,
            authority,
            now: T1,
            expectedSequence: current().facts.resource.sequence,
            expectedRecoveryRevision: current().recovery?.revision ?? 0,
          });
        const reconcile = (
          authority: typeof SERVICE_AUTHORITY,
          expectedRecoveryRevision: number,
          signal?: AbortSignal,
        ) =>
          service.reconcile({
            identity,
            expectedSequence: current().facts.resource.sequence,
            authority,
            action: "stop",
            expectedRecoveryRevision,
            ...(signal ? { signal } : {}),
          });
        const first = await schedule(SERVICE_AUTHORITY);
        if (!first) throw new Error("scheduled recovery missing");
        const shutdown = new AbortController();
        const interrupted = reconcile(SERVICE_AUTHORITY, first.revision, shutdown.signal);
        await entered;
        shutdown.abort();
        await interrupted;
        const paused = current().recovery;
        expect(paused).toMatchObject({
          status: "unresolved",
          action: "stop",
          attempts: 1,
          reasonCode: "SANDBOX_RECONCILIATION_INTERRUPTED",
        });
        const restarted = {
          ...SERVICE_AUTHORITY,
          agentServiceBootId: "restarted-agent-boot",
          workerBootId: "restarted-worker-boot",
        };
        await recoverSandboxExecutionsAtStartup({
          preparations,
          journal: opened.sandboxExecutionJournal(OWNER_ID, AGENT_ID),
          authority: () => restarted,
          now: () => T1,
        });
        expect(current().recovery).toEqual(paused);
        const retry = await schedule(restarted);
        expect(retry).toMatchObject({
          status: "scheduled",
          action: "stop",
          attempts: 1,
          owner: restarted.agentServiceBootId,
          nextAttemptAt: T1,
        });
        if (!retry) throw new Error("retry schedule missing");
        await reconcile(restarted, retry.revision);
        expect(stop).toHaveBeenCalledTimes(2);
        expect(current().recovery).toMatchObject({
          status: "unresolved",
          action: "stop",
          attempts: 2,
          reasonCode: "SANDBOX_RECONCILIATION_UNCONFIRMED",
        });
        expect(await schedule(restarted)).toBeUndefined();
        expect(
          f.database
            .prepare(
              "SELECT count(*) AS activeClaims FROM sandbox_workspace_occupancy WHERE job_id=? AND released_at IS NULL",
            )
            .get(identity.jobId),
        ).toEqual({ activeClaims: 1 });
      } finally {
        await opened?.close();
        await f.close();
      }
    },
  );

  const neverBoundCandidate = (
    f: Awaited<ReturnType<typeof openSandboxJournal>>,
    suffix: string,
    backendRef: string,
  ) => {
    const request = admission(f, suffix);
    const plan = sandboxExecutionPlanCandidateV2Schema.parse({ ...request.plan, backendRef });
    return {
      request,
      plan,
      candidate: {
        plan,
        reservation: {
          schemaVersion: "sandbox-preparation.v1" as const,
          identity: plan.identity,
          environmentId: plan.environmentId,
          resourceRef: null,
          mode: plan.mode,
          workspaceConflictRefs: request.workspaces.map((item) => item.ref),
          sequence: 1,
          createdAt: plan.requestedAt,
        },
        workspaces: request.workspaces,
        invocation: request.invocation,
      },
    };
  };

  it.each([...SANDBOX_EXECUTION_BACKEND_REFS])(
    "[R2-P2] releases a %s reservation that never bound and re-admits its workspace",
    async (backendRef) => {
      const f = await openSandboxJournal();
      let opened: SqliteProductStateRepository | undefined;
      try {
        opened = await SqliteProductStateRepository.open({
          stateRoot: f.resource.stateRoot,
          minimumFreeBytes: 0,
          now: () => T1,
        });
        const first = neverBoundCandidate(f, `-parity-never-bound-${backendRef}`, backendRef);
        const second = neverBoundCandidate(f, `-parity-never-bound-next-${backendRef}`, backendRef);
        const claim = first.request.workspaces[0];
        if (!claim) throw new Error("workspace claim required");
        const store = opened.executionEnvironmentStore(OWNER_ID, AGENT_ID);
        if (backendRef !== SRT_BACKEND_REF)
          await store.reserve({
            authority: SERVICE_AUTHORITY,
            now: T1,
            runId: first.plan.identity.runId,
            hostId: first.plan.identity.hostId,
            role: "primary",
            rotationReason: "initial",
            backendRef,
            envelope: {
              schemaVersion: "execution-envelope.v1" as const,
              directories: [
                {
                  hostId: claim.hostId,
                  grantRef: "grant-parity-never-bound",
                  canonicalRootId: claim.canonicalRootId ?? "root-fixture",
                  access: claim.access as "read" | "write",
                  source: {
                    authorizationRef: "authorization-parity-never-bound",
                    decidedBy: "user" as const,
                    delegationListRef: null,
                    expiresAt: T2,
                  },
                },
              ],
              network: [],
              resources: {
                cpuMillicores: 1000,
                memoryBytes: 536870912,
                maxProcesses: 128,
                privateStorageBytes: 268435456,
              },
            },
            policyDigest: "a".repeat(64),
            imageDigest: "b".repeat(64),
            runnerDigest: "c".repeat(64),
            deadlineAt: T2,
            leases: [claim],
            ids: {
              executionJobId: `execution-job-parity-never-bound-${backendRef}`,
              environmentId: `environment-parity-never-bound-${backendRef}`,
              createIntentId: `create-parity-never-bound-${backendRef}`,
            },
            requestJobId: first.plan.identity.jobId,
          });
        const preparations = opened.sandboxExecutionPreparations(OWNER_ID, AGENT_ID);
        expect(await preparations.reserve(first.candidate)).toMatchObject({ applied: true });
        const interrupted = await preparations.interruptReservation({
          identity: first.plan.identity,
          authority: SERVICE_AUTHORITY,
          now: T1,
          reasonCode: "SANDBOX_UNBOUND_ENVIRONMENT_UNKNOWN",
        });
        if (interrupted.admission.phase !== "reserved" || !interrupted.admission.stopRequestedAt)
          throw new Error("fenced reservation missing");
        const base = {
          schemaVersion: "sandbox-reservation-release.v1" as const,
          identity: interrupted.admission.plan.identity,
          environmentId: interrupted.admission.plan.environmentId,
          semanticFingerprint: interrupted.admission.plan.semanticFingerprint,
          stopRequestedAt: interrupted.admission.stopRequestedAt,
          checkedAt: T1,
          validUntil: new Date(Date.parse(T1) + 1000).toISOString(),
          evidence: { ref: "reservation-fence:parity-never-bound", digest: "e".repeat(64) },
        };
        const verification =
          backendRef === SRT_BACKEND_REF
            ? {
                ...base,
                basis: "host_never_started" as const,
                processIdentityRef: "job-host-process:parity-never-bound",
                controlSessionId: "00000000-0000-4000-8000-000000000000",
              }
            : { ...base, basis: "task_environment_bind_fenced" as const };
        const released = await preparations.releaseReservation({
          identity: first.plan.identity,
          authority: SERVICE_AUTHORITY,
          now: T1,
          verification,
        });
        expect(released).toMatchObject({
          applied: true,
          admission: {
            phase: "reserved",
            workspaceBlocked: false,
            releaseReceipt: { verification: { basis: verification.basis } },
          },
        });
        const matched = (
          f.database
            .prepare(
              `SELECT ${SANDBOX_RESERVATION_NEVER_STARTED_SQL} AS matched
               FROM (SELECT ? AS verification_json) reservation, (SELECT ? AS plan_json) result`,
            )
            .get(JSON.stringify(verification), JSON.stringify(interrupted.admission.plan)) as {
            matched: number | null;
          }
        ).matched;
        expect(matched).toBe(1);
        expect(await preparations.reserve(second.candidate)).toMatchObject({ applied: true });
      } finally {
        await opened?.close();
        await f.close();
      }
    },
  );

  it.each([...SANDBOX_EXECUTION_BACKEND_REFS])(
    "[R2-P2] queues a %s request behind another Run's unconfirmed workspace occupancy",
    async (backendRef) => {
      const f = await openSandboxJournal();
      let opened: SqliteProductStateRepository | undefined;
      try {
        opened = await SqliteProductStateRepository.open({
          stateRoot: f.resource.stateRoot,
          minimumFreeBytes: 0,
          now: () => T1,
        });
        const request = admission(f, `-parity-occupancy-${backendRef}`);
        const claim = request.workspaces[0];
        if (!claim) throw new Error("workspace claim required");
        const plan = sandboxExecutionPlanCandidateV2Schema.parse({
          ...request.plan,
          backendRef,
        });
        const hostId = plan.identity.hostId;
        const envelope = {
          schemaVersion: "execution-envelope.v1" as const,
          directories: [
            {
              hostId: claim.hostId,
              grantRef: "grant-parity-occupancy",
              canonicalRootId: claim.canonicalRootId ?? "root-fixture",
              access: claim.access as "read" | "write",
              source: {
                authorizationRef: "authorization-parity-occupancy",
                decidedBy: "user" as const,
                delegationListRef: null,
                expiresAt: T2,
              },
            },
          ],
          network: [],
          resources: {
            cpuMillicores: 1000,
            memoryBytes: 536870912,
            maxProcesses: 128,
            privateStorageBytes: 268435456,
          },
        };
        const occupyingRun = "run-parity-occupancy-other";
        f.database
          .prepare(`INSERT INTO triggers (
            id, owner_id, agent_id, thread_id, idempotency_key, source_type,
            source_id, payload_ref, source_proof_ref, occurred_at
          ) VALUES (?, ?, ?, 'thread-capability-invocation', ?, 'user_message', 'fixture-source',
            'payload-capability-invocation-trigger', 'fixture-proof', ?)`)
          .run(`${occupyingRun}-trigger`, OWNER_ID, AGENT_ID, `${occupyingRun}-message`, T1);
        f.database
          .prepare(`INSERT INTO runs (
            id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
            status, created_at, updated_at
          ) VALUES (?, ?, ?, 'thread-capability-invocation', ?, ?, 1, 'running', ?, ?)`)
          .run(
            occupyingRun,
            OWNER_ID,
            AGENT_ID,
            `${occupyingRun}-session`,
            `${occupyingRun}-trigger`,
            T1,
            T1,
          );
        const store = opened.executionEnvironmentStore(OWNER_ID, AGENT_ID);
        const occupied = await store.reserve({
          authority: SERVICE_AUTHORITY,
          now: T1,
          runId: occupyingRun,
          hostId,
          role: "primary",
          rotationReason: "initial",
          backendRef: SRT_TASK_ENVIRONMENT_BACKEND_REF,
          envelope,
          policyDigest: "a".repeat(64),
          imageDigest: "b".repeat(64),
          runnerDigest: "c".repeat(64),
          deadlineAt: T2,
          leases: [claim],
          ids: {
            executionJobId: "execution-job-parity-occupancy-other",
            environmentId: "environment-parity-occupancy-other",
            createIntentId: "create-parity-occupancy-other",
          },
        });
        const candidate = {
          plan,
          reservation: {
            schemaVersion: "sandbox-preparation.v1" as const,
            identity: plan.identity,
            environmentId: plan.environmentId,
            resourceRef: null,
            mode: plan.mode,
            workspaceConflictRefs: request.workspaces.map((item) => item.ref),
            sequence: 1,
            createdAt: plan.requestedAt,
          },
          workspaces: request.workspaces,
          invocation: request.invocation,
        };
        const preparations = opened.sandboxExecutionPreparations(OWNER_ID, AGENT_ID);
        expect(await preparations.enqueue(candidate)).toMatchObject({ status: "queued" });
        const admit = async () => {
          if (backendRef !== SRT_BACKEND_REF)
            await store.reserve({
              authority: SERVICE_AUTHORITY,
              now: T1,
              runId: plan.identity.runId,
              hostId,
              role: "primary",
              rotationReason: "initial",
              backendRef,
              envelope,
              policyDigest: "a".repeat(64),
              imageDigest: "b".repeat(64),
              runnerDigest: "c".repeat(64),
              deadlineAt: T2,
              leases: [claim],
              ids: {
                executionJobId: `execution-job-parity-occupancy-${backendRef}`,
                environmentId: `environment-parity-occupancy-${backendRef}`,
                createIntentId: `create-parity-occupancy-${backendRef}`,
              },
              requestJobId: plan.identity.jobId,
            });
          return preparations.reserve(candidate);
        };
        await expect(admit()).rejects.toMatchObject({
          code: "PORT_CONFLICT",
          details: { reasonCode: "WORKSPACE_OCCUPIED" },
        });
        const occupiedEnvironmentId = occupied.record.identity.environmentId;
        await store.requestStop({
          authority: SERVICE_AUTHORITY,
          now: T1,
          environmentId: occupiedEnvironmentId,
          stopIntentId: `${occupiedEnvironmentId}-stop`,
          reason: "run_cancelled",
          stoppedResourceRefs: [],
        });
        await store.acceptRelease({
          authority: SERVICE_AUTHORITY,
          now: T1,
          environmentId: occupiedEnvironmentId,
          proof: { basis: "create_not_dispatched" },
        });
        const admitted = await admit();
        expect(admitted.applied).toBe(true);
        if (admitted.admission.phase !== "reserved") throw new Error("expected reserved");
        expect(admitted.admission.plan.identity.jobId).toBe(plan.identity.jobId);
      } finally {
        await opened?.close();
        await f.close();
      }
    },
  );

  it.each([...SANDBOX_EXECUTION_BACKEND_REFS])(
    "[R2-P2] authorizes deadline result recovery for %s from its own persisted evidence",
    async (backendRef) => {
      const run =
        backendRef === SRT_BACKEND_REF
          ? await strandedOneShotDeadlineRun()
          : await strandedResidentRun(true, PARITY_DEADLINE_AT);
      const { f, reopened, record } = run;
      try {
        if (backendRef !== SRT_BACKEND_REF) linkResidentEnvironmentCall(f, record);
        const journal = reopened.sandboxExecutionJournal(OWNER_ID, AGENT_ID);
        await expect(
          journal.readResultRecovery({
            identity: record.plan.identity,
            authority: SERVICE_AUTHORITY,
            now: PARITY_RECOVERY_NOW,
            recoveryPurpose: "deadline_failure",
          }),
        ).resolves.toMatchObject({
          receipt: { receiptRef: record.plan.identity.receiptRef },
        });
      } finally {
        await reopened.close();
        await f.close();
      }
    },
  );

  it("[R2-P2] imports a resident task environment's deadline failure from its release evidence", async () => {
    const { f, reopened, record, stream } = await strandedResidentRun(true, PARITY_DEADLINE_AT);
    try {
      linkResidentEnvironmentCall(f, record);
      const saved = await stream.recover(record);
      if (!saved) throw new Error("missing resident stream");
      const payload = await f.protector.protect({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        ref: "resident-deadline-output",
        dataClassification: "private",
        contentType: "application/octet-stream",
        plaintext: saved.bytes,
        createdAt: T1,
      });
      const facts = sandboxExecutionFactsSchema.parse({
        ...record.facts,
        effect: { kind: "not_applicable" },
        result: {
          schemaVersion: "sandbox-execution.v2",
          identity: record.plan.identity,
          environmentId: record.plan.environmentId,
          policyDigest: record.facts.environment.policyDigest,
          contract: {
            ref: record.plan.operationContract.ref,
            version: record.plan.operationContract.version,
          },
          occurredAt: PARITY_RECOVERY_NOW,
          kind: "error",
          reasonCode: "SANDBOX_TOOL_DEADLINE_EXCEEDED",
          termination: { type: "failure" },
          output: {
            ref: payload.ref,
            digest: saved.source.digest,
            byteLength: saved.source.byteLength,
          },
        },
      });
      const journal = reopened.sandboxExecutionJournal(OWNER_ID, AGENT_ID);
      const imported = await journal.importResult({
        identity: record.plan.identity,
        expectedSequence: record.facts.resource.sequence,
        expectedOperationRevision: record.operationRevision,
        authority: SERVICE_AUTHORITY,
        now: PARITY_RECOVERY_NOW,
        recoveryPurpose: "deadline_failure",
        facts,
        context: { ...context(record, facts), releaseReceipt: record.releaseReceipt ?? null },
        payload,
        source: saved.source,
      });
      expect(imported.record.facts.result).toMatchObject({
        kind: "error",
        reasonCode: "SANDBOX_TOOL_DEADLINE_EXCEEDED",
      });
    } finally {
      await reopened.close();
      await f.close();
    }
  });
});
