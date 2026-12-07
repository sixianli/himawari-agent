import type { CapabilityInvocationAuthority } from "../ports/capability-invocations.js";
import type { SandboxJobJournalPort } from "../ports/sandbox-execution.js";
import { SandboxJobLifecycleService } from "./sandbox-job-lifecycle-service.js";

export async function recoverSandboxJobsAtStartup(options: {
  readonly journal: SandboxJobJournalPort;
  readonly authority: () => CapabilityInvocationAuthority;
  readonly now: () => string;
}): Promise<{ readonly examined: number; readonly quarantined: number }> {
  const lifecycle = new SandboxJobLifecycleService({
    journal: options.journal,
    authority: options.authority,
    now: options.now,
    verify: async () => {
      throw new Error("SANDBOX_RECOVERY_CANNOT_START");
    },
    prepareHost: async () => {
      throw new Error("SANDBOX_RECOVERY_CANNOT_START");
    },
  });
  let afterJobId: string | null = null;
  let examined = 0;
  let quarantined = 0;
  for (;;) {
    const page = await options.journal.listPending({ afterJobId, limit: 100 });
    if (!page.length) return { examined, quarantined };
    for (const record of page) {
      if (afterJobId !== null && record.plan.identity.jobId <= afterJobId)
        throw new Error("SANDBOX_RECOVERY_CURSOR_INVALID");
      afterJobId = record.plan.identity.jobId;
      examined++;
      if (record.observation.state === "quarantined") continue;
      if (record.observation.state === "prepared") {
        const now = options.now();
        await options.journal.append({
          authority: options.authority(),
          now,
          observation: {
            ...record.observation,
            sequence: record.observation.sequence + 1,
            state: "stopping",
            occurredAt: now,
            reasonCode: "SANDBOX_PREVIOUS_BOOT_UNKNOWN",
          },
        });
      }
      const observation = await lifecycle.reconcile(record.plan.identity);
      if (observation.state !== "quarantined") throw new Error("SANDBOX_RECOVERY_INCOMPLETE");
      quarantined++;
    }
  }
}

export async function recoverSandboxExecutionsAtStartup(options: {
  readonly journal: import("../ports/sandbox-execution-journal.js").SandboxExecutionJournalPort;
  readonly preparations: import("../ports/sandbox-execution-journal.js").SandboxExecutionPreparationPort;
  readonly authority: () => CapabilityInvocationAuthority;
  readonly now: () => string;
}): Promise<{ readonly examined: number; readonly quarantined: number }> {
  let afterJobId: string | null = null;
  let examined = 0;
  let quarantined = 0;
  for (;;) {
    const page = await options.preparations.listAdmissions({ afterJobId, limit: 100 });
    if (!page.length) break;
    for (const admission of page) {
      const identity =
        admission.phase === "reserved" ? admission.plan.identity : admission.record.plan.identity;
      if (afterJobId !== null && identity.jobId <= afterJobId)
        throw new Error("SANDBOX_RECOVERY_CURSOR_INVALID");
      afterJobId = identity.jobId;
      if (admission.phase !== "reserved") continue;
      examined++;
      const result = await options.preparations.interruptReservation({
        identity,
        authority: options.authority(),
        now: options.now(),
        reasonCode: "SANDBOX_PREVIOUS_BOOT_UNKNOWN",
      });
      if (result.applied) quarantined++;
    }
  }
  afterJobId = null;
  for (;;) {
    const page = await options.journal.listPending({ afterJobId, limit: 100 });
    if (!page.length) return { examined, quarantined };
    for (const record of page) {
      if (afterJobId !== null && record.plan.identity.jobId <= afterJobId)
        throw new Error("SANDBOX_RECOVERY_CURSOR_INVALID");
      afterJobId = record.plan.identity.jobId;
      examined++;
      const previous = record.facts.resource;
      await options.journal.interruptRecovery({
        identity: record.plan.identity,
        expectedSequence: previous.sequence,
        authority: options.authority(),
        now: options.now(),
      });
      if (previous.supervision === "lost" || previous.supervision === "released") continue;
      const now = options.now();
      const { supervision: _state, cleanup: _cleanup, ...fields } = previous;
      const {
        evidence: _evidence,
        reasonCode: _reason,
        ...common
      } = fields as typeof fields & {
        readonly evidence?: unknown;
        readonly reasonCode?: string;
      };
      const facts = {
        ...record.facts,
        resource: {
          ...common,
          sequence: previous.sequence + 1,
          occurredAt: now,
          status:
            previous.status.kind === "task"
              ? { kind: "task" as const, state: "unknown" as const }
              : previous.status.kind === "service"
                ? { kind: "service" as const, readiness: "unavailable" as const }
                : previous.status,
          supervision: "lost" as const,
          cleanup: "unknown" as const,
          reasonCode: "SANDBOX_PREVIOUS_BOOT_UNKNOWN",
        },
      };
      const mutation = await options.journal.append({
        identity: record.plan.identity,
        expectedSequence: previous.sequence,
        expectedOperationRevision: record.operationRevision,
        facts,
        authority: options.authority(),
        now,
        context: {
          now,
          environment: record.facts.environment,
          operationContract: record.plan.operationContract,
          verification: null,
          currentResourceSequence: facts.resource.sequence,
          runState: "terminated",
          currentAuthority: false,
          currentFence: false,
          userDisclosureAllowed: false,
          modelDisclosureAllowed: false,
          conflictingWorkspaceRisk: true,
          pendingApprovalOrReconciliation: true,
          resultAlreadyDelivered: false,
        },
      });
      if (mutation.record.facts.resource.supervision !== "lost")
        throw new Error("SANDBOX_RECOVERY_INCOMPLETE");
      if (mutation.applied) quarantined++;
    }
  }
}
