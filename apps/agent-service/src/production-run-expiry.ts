import { createHash } from "node:crypto";
import type {
  ClockPort,
  IdGeneratorPort,
  PayloadProtectorPort,
  PayloadRef,
  RunReconciliationCandidate,
  RuntimeRequest,
} from "@himawari-agent/application";
import {
  createApplicationServiceIdentityFactory,
  recoveryDeadline,
  runArtifactKey,
} from "@himawari-agent/application";
import { canonicalAuthorizationSnapshot } from "@himawari-agent/application/action-intent-snapshot";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";

export function createProductionRunExpiry(options: {
  repository: SqliteProductStateRepository;
  protector: PayloadProtectorPort;
  clock: ClockPort;
  ids: IdGeneratorPort;
  scope: Parameters<SqliteProductStateRepository["runReconciliation"]>;
  executionLeaseDurationMs: number;
  failedAnswer?: (
    runId: RuntimeRequest["runId"],
    threadId: NonNullable<RuntimeRequest["threadId"]>,
  ) => Promise<PayloadRef | null>;
}) {
  const [ownerId, agentId, authority] = options.scope;
  const identities = createApplicationServiceIdentityFactory();
  const artifacts = options.repository.runPayloadArtifactPort(ownerId, agentId, {
    product: authority,
    lease: options.scope[3],
  });
  const payloads = options.repository.payloadStore(ownerId, agentId);
  const checkpoints = options.repository.runCheckpointStore(ownerId, agentId, authority);
  const recovery = options.repository.runReconciliation(...options.scope);
  return async (candidate: RunReconciliationCandidate): Promise<boolean> => {
    if (candidate.ownerId !== ownerId || candidate.agentId !== agentId)
      throw new Error("RUN_EXPIRY_SCOPE_CHANGED");
    const saved = await checkpoints.read(candidate.runId);
    if (
      saved?.checkpoint.phase !== "reconciling_external_result" ||
      saved.checkpoint.terminalStatus !== null ||
      saved.checkpoint.output !== null
    )
      return false;
    const artifact = await artifacts.lookup({
      runId: candidate.runId,
      purpose: "context",
      operationKey: runArtifactKey("run-execution-input", "v1"),
    });
    if (!artifact) {
      const failed = await recovery.failUnstarted({
        runId: candidate.runId,
        expectedRunRevision: candidate.runRevision,
        expectedLeaseRevision: candidate.leaseRevision,
        reasonCode: saved.checkpoint.diagnosticCode ?? "RUN_EXECUTION_FAILED_WITHOUT_RESULT",
        at: options.clock.now(),
      });
      return failed.settled;
    }
    const payload = await payloads.get(artifact.payloadRef);
    if (
      !payload ||
      payload.contentType !== "application/json" ||
      payload.contentDigest !== artifact.contentDigest
    )
      throw new Error("RUN_EXPIRY_INPUT_CHANGED");
    const bytes = await options.protector.unprotect({ ownerId, agentId, payload });
    if (`sha256:${createHash("sha256").update(bytes).digest("hex")}` !== artifact.contentDigest)
      throw new Error("RUN_EXPIRY_INPUT_CHANGED");
    const frozen = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes));
    const source = await options.repository
      .runExecutionSource(ownerId, agentId)
      .read(candidate.runId);
    if (
      !source ||
      frozen?.version !== "run-execution-input.v2" ||
      canonicalAuthorizationSnapshot(frozen.source) !== canonicalAuthorizationSnapshot(source) ||
      typeof frozen.deadlineAt !== "string" ||
      !Number.isFinite(Date.parse(frozen.deadlineAt)) ||
      typeof frozen.startedAt !== "string" ||
      !Number.isFinite(Date.parse(frozen.startedAt)) ||
      Date.parse(frozen.deadlineAt) <= Date.parse(frozen.startedAt) ||
      Date.parse(frozen.deadlineAt) - Date.parse(frozen.startedAt) > 86_400_000
    )
      throw new Error("RUN_EXPIRY_INPUT_INVALID");
    const at = options.clock.now();
    const projectLine =
      source.threadId !== null &&
      (await options.repository
        .projects()
        .readLine({ ownerId, agentId, threadId: source.threadId })) !== undefined;
    const deadlineAt = projectLine ? at : recoveryDeadline(frozen, saved, at);
    if (at < deadlineAt && saved.checkpoint.diagnosticCode !== "RUNTIME_TOOL_RESULT_UNKNOWN")
      return false;
    const stoppedAnswerRef =
      source.threadId === null
        ? null
        : ((await options.failedAnswer?.(candidate.runId, source.threadId)) ?? null);
    const result = await recovery.settleExpired({
      ...(stoppedAnswerRef ? { stoppedAnswerRef } : {}),
      runId: candidate.runId,
      expectedRunRevision: candidate.runRevision,
      expectedCheckpointRevision: saved.revision,
      expectedLeaseRevision: candidate.leaseRevision,
      executionLeaseId: identities.createExecutionLeaseId({
        instanceId: options.ids.next("run-expiry-lease"),
        runId: candidate.runId,
        expectedLeaseRevision: candidate.leaseRevision + 1,
      }),
      frozenInputRef: artifact.payloadRef,
      frozenInputDigest: artifact.contentDigest,
      originalDeadlineAt: deadlineAt,
      at,
      leaseExpiresAt: new Date(Date.parse(at) + options.executionLeaseDurationMs).toISOString(),
    });
    return result.settled;
  };
}
