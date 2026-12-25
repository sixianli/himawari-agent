import type {
  CoordinatedRunResult,
  ExecuteCoordinatedRunInput,
  ExecutionInterruptionResult,
  RunDispatchCandidate,
  RunDispatchPort,
  RunExecutionLease,
  RunExecutionLeaseReceipt,
  RunReconciliationCandidate,
} from "@himawari-agent/application";
import {
  ApplicationPortError,
  claimFromRunExecutionLease,
  createApplicationServiceIdentityFactory,
  PORT_ERROR_CODES,
  RunHandoverPausedError,
} from "@himawari-agent/application";
import { createBeefRestaurantFixture, createV02Fixture } from "@himawari-agent/testing";
import { describe, expect, it, vi } from "vitest";
import { FailureIsolation, type FailureSource } from "../src/production-failure-isolation.js";
import {
  ProductionRunDispatcher,
  type ProductionRunInputFactory,
  ProductionRunUnknownResultError,
} from "../src/production-run-dispatcher.js";
import { fixedRunRoom } from "./fixed-run-room.js";

const FIXTURE = createBeefRestaurantFixture();
const IDENTITY = createApplicationServiceIdentityFactory();
const OWNER_ID = FIXTURE.owner.id;
const AGENT_ID = FIXTURE.agent.id;
const RUN_ID = FIXTURE.runs.recommendation.id;
const SESSION_ID = FIXTURE.session.id;
const TRIGGER_ID = FIXTURE.runs.recommendation.triggerId;
const DEPLOYMENT_ID = createV02Fixture().scope.authority.deploymentId;
const AUTHORITY_LEASE_ID = IDENTITY.createAuthorityLease({
  ownerId: OWNER_ID,
  agentId: AGENT_ID,
  leaseId: "authority-production-dispatch",
  holderId: "holder-production-dispatch",
}).id;
const EXECUTION_LEASE_ID = IDENTITY.createExecutionLeaseId({
  instanceId: "production-dispatch-test",
  runId: RUN_ID,
  expectedLeaseRevision: 0,
});
const NOW = "2026-09-05T00:00:00.000Z";

function candidate(action: RunDispatchCandidate["action"] = "start"): RunDispatchCandidate {
  return Object.freeze({
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    runId: RUN_ID,
    sessionId: SESSION_ID,
    triggerId: TRIGGER_ID,
    threadId: FIXTURE.thread.id,
    runRevision: 1,
    runStatus: "accepted",
    checkpointPhase: null,
    leaseRevision: 0,
    action,
  });
}

function lease(candidate_: RunDispatchCandidate): RunExecutionLease {
  return Object.freeze({
    ownerId: candidate_.ownerId,
    agentId: candidate_.agentId,
    runId: candidate_.runId,
    authorityLeaseId: AUTHORITY_LEASE_ID,
    deploymentId: DEPLOYMENT_ID,
    authorityEpoch: 3,
    fencingToken: 9,
    consumerId: "consumer-production-dispatch",
    executionLeaseId: EXECUTION_LEASE_ID,
    revision: candidate_.leaseRevision + 1,
    claimedAt: NOW,
    expiresAt: "2026-09-05T00:01:00.000Z",
    releasedAt: null,
  });
}

class DispatchFixture implements RunDispatchPort {
  readonly candidates: RunDispatchCandidate[];
  readonly reconciliation: RunReconciliationCandidate[] = [];
  readonly claims: RunExecutionLease[] = [];
  readonly renewals: RunExecutionLeaseReceipt[] = [];
  readonly releases: RunExecutionLeaseReceipt[] = [];
  readonly renewAttempted: Promise<void>;
  private resolveRenewAttempt!: () => void;
  private renewAttemptWasObserved = false;
  renewError: unknown;

  constructor(candidates: readonly RunDispatchCandidate[]) {
    this.candidates = [...candidates];
    this.renewAttempted = new Promise<void>((resolve) => {
      this.resolveRenewAttempt = resolve;
    });
  }

  async noteWaitingFor() {}

  async listSetAside() {
    return [];
  }

  async listClaimable(): Promise<readonly RunDispatchCandidate[]> {
    return this.candidates.splice(0);
  }

  async listReconciliationRequired(): Promise<readonly RunReconciliationCandidate[]> {
    return this.reconciliation.splice(0);
  }

  async claim(input: {
    readonly runId: RunDispatchCandidate["runId"];
    readonly expectedRunRevision: number;
    readonly expectedLeaseRevision: number;
    readonly executionLeaseId: RunExecutionLease["executionLeaseId"];
    readonly claimedAt: string;
    readonly expiresAt: string;
  }): Promise<RunExecutionLeaseReceipt> {
    const found = candidate();
    if (found.runId !== input.runId || found.runRevision !== input.expectedRunRevision)
      throw new Error("UNEXPECTED_CLAIM");
    const claimed = Object.freeze({
      ...lease(found),
      executionLeaseId: input.executionLeaseId,
      claimedAt: input.claimedAt,
      expiresAt: input.expiresAt,
    });
    this.claims.push(claimed);
    return Object.freeze({ ...claimed, replayed: false });
  }

  async renew(input: {
    readonly runId: RunDispatchCandidate["runId"];
    readonly expectedLeaseRevision: number;
    readonly executionLeaseId: RunExecutionLease["executionLeaseId"];
    readonly renewedAt: string;
    readonly expiresAt: string;
  }): Promise<RunExecutionLeaseReceipt> {
    if (!this.renewAttemptWasObserved) {
      this.renewAttemptWasObserved = true;
      this.resolveRenewAttempt();
    }
    if (this.renewError) throw this.renewError;
    const current = this.claims.find(
      (claim) => claim.runId === input.runId && claim.executionLeaseId === input.executionLeaseId,
    );
    if (!current || current.revision !== input.expectedLeaseRevision)
      throw new Error("UNEXPECTED_RENEW");
    const renewed = Object.freeze({ ...current, expiresAt: input.expiresAt });
    const result = Object.freeze({ ...renewed, replayed: false });
    this.renewals.push(result);
    this.claims.splice(this.claims.indexOf(current), 1, renewed);
    return result;
  }

  async release(input: {
    readonly runId: RunDispatchCandidate["runId"];
    readonly expectedLeaseRevision: number;
    readonly executionLeaseId: RunExecutionLease["executionLeaseId"];
    readonly releasedAt: string;
  }): Promise<RunExecutionLeaseReceipt> {
    const current = this.claims.find(
      (claim) => claim.runId === input.runId && claim.executionLeaseId === input.executionLeaseId,
    );
    if (!current) throw new Error("UNEXPECTED_RELEASE");
    const released = Object.freeze({ ...current, releasedAt: input.releasedAt });
    const result = Object.freeze({ ...released, replayed: false });
    this.releases.push(result);
    return result;
  }

  async assertHeld(): Promise<RunExecutionLease> {
    throw new Error("not used");
  }
}

function inputFor(
  current: RunDispatchCandidate,
  currentLease: RunExecutionLease,
): ExecuteCoordinatedRunInput {
  return {
    ownerId: current.ownerId,
    agentId: current.agentId,
    runId: current.runId,
    authority: {
      leaseId: currentLease.authorityLeaseId,
      fencingToken: currentLease.fencingToken,
    },
    executionLease: claimFromRunExecutionLease(currentLease),
    context: {} as ExecuteCoordinatedRunInput["context"],
    runtime: {} as ExecuteCoordinatedRunInput["runtime"],
    workers: [],
    delegableCapabilityHandleRefs: [],
    delegableContextRefs: [],
    commands: {} as ExecuteCoordinatedRunInput["commands"],
  };
}

type RunStatus = CoordinatedRunResult["run"]["run"]["status"];

interface ExecutionInterruptInput {
  readonly runId: RunDispatchCandidate["runId"];
  readonly executionLeaseId: RunExecutionLease["executionLeaseId"];
  readonly reasonCode: string;
}

interface TestCoordinator {
  execute(input: ExecuteCoordinatedRunInput): Promise<CoordinatedRunResult>;
  recoverCompleted?(input: ExecuteCoordinatedRunInput): Promise<CoordinatedRunResult>;
  interruptExecution?(
    input: ExecutionInterruptInput,
  ): Promise<ExecutionInterruptionResult | undefined>;
}

function result(status: RunStatus): CoordinatedRunResult {
  return {
    run: {
      revision: 2,
      run: {
        id: RUN_ID,
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        sessionId: SESSION_ID,
        triggerId: TRIGGER_ID,
        status,
      },
    },
    checkpoint: {
      phase: status === "completed" ? "completed" : "reconciling_external_result",
      contextRef: null,
      workerResults: {},
      runtimeEventCount: 0,
      lastTraceEventId: null,
      terminalStatus: status === "completed" ? "completed" : null,
      output: null,
      diagnosticCode: null,
    },
    workerResultRefs: [],
    resumed: false,
  };
}

function dispatcher(
  dispatch: DispatchFixture,
  coordinator: TestCoordinator,
  reconcile: (input: {
    readonly candidate: RunReconciliationCandidate;
    readonly reasonCode: string;
  }) => Promise<void>,
  options: {
    readonly clock?: { readonly now: () => string };
    readonly executionLeaseDurationMs?: number;
    readonly executionLeaseRenewalIntervalMs?: number;
    readonly input?: ProductionRunInputFactory;
    readonly prepareToolResultRecovery?: (candidate: RunDispatchCandidate) => Promise<undefined>;
    readonly background?: {
      adopt(lease: RunExecutionLease): void;
      recover(): Promise<number>;
    };
    readonly isolation?: FailureIsolation;
  } = {},
): ProductionRunDispatcher {
  const boundCoordinator = {
    execute: coordinator.execute,
    recoverCompleted:
      coordinator.recoverCompleted ??
      (async () => {
        throw new Error("Unexpected completion recovery");
      }),
    interruptExecution: coordinator.interruptExecution ?? (async () => undefined),
  };
  return new ProductionRunDispatcher({
    authority: {
      assertActive: async () => undefined,
      isAccepting: () => true,
    },
    dispatch,
    coordinator: boundCoordinator,
    input:
      options.input ??
      (async ({ candidate: current, lease: currentLease }) => inputFor(current, currentLease)),
    reconcile,
    clock: options.clock ?? { now: () => NOW },
    executionLeaseDurationMs: options.executionLeaseDurationMs ?? 60_000,
    ...(options.executionLeaseRenewalIntervalMs === undefined
      ? {}
      : { executionLeaseRenewalIntervalMs: options.executionLeaseRenewalIntervalMs }),
    room: fixedRunRoom(4),
    recoveryPageSize: 4,
    instanceId: "production-dispatch-test",
    nextExecutionLeaseId: () => EXECUTION_LEASE_ID,
    ...(options.prepareToolResultRecovery
      ? { prepareToolResultRecovery: options.prepareToolResultRecovery }
      : {}),
    ...(options.background ? { background: options.background } : {}),
    ...(options.isolation
      ? {
          isolateFailure: (error: unknown, source: FailureSource) =>
            options.isolation?.isolate(error, source) ?? Promise.reject(error),
        }
      : {}),
  });
}

function isolation(healthy: () => boolean = () => true, maximumFailures = 10): FailureIsolation {
  return new FailureIsolation({
    sharedResourcesHealthy: async () => {
      if (!healthy()) throw new Error("AGENT_AUTHORITY_LOST");
    },
    maximumFailures,
    windowMs: 60_000,
    nowMs: () => Date.parse(NOW),
  });
}

describe("ProductionRunDispatcher", () => {
  it("[BG-2] hands a parked Run's live lease to the background holder instead of releasing it", async () => {
    const dispatch = new DispatchFixture([candidate()]);
    const adopted: RunExecutionLease[] = [];
    let recovered = 0;
    const service = dispatcher(
      dispatch,
      { execute: async () => ({ ...result("running"), parked: true }) },
      async () => undefined,
      {
        background: {
          adopt: (current) => adopted.push(current),
          recover: async () => {
            recovered += 1;
            return 0;
          },
        },
      },
    );
    await expect(service.pump()).resolves.toMatchObject({ claimed: 1, settled: 1, unknown: 0 });
    expect(adopted).toEqual([expect.objectContaining({ runId: RUN_ID, releasedAt: null })]);
    expect(dispatch.releases).toEqual([]);
    expect(recovered).toBe(1);
  });

  it("claims one canonical Run, executes with that claim, and releases it after settlement", async () => {
    const dispatch = new DispatchFixture([candidate()]);
    const seen: ExecuteCoordinatedRunInput[] = [];
    const service = dispatcher(
      dispatch,
      {
        execute: async (input) => {
          seen.push(input);
          return result("completed");
        },
      },
      async () => undefined,
    );

    await expect(service.pump()).resolves.toMatchObject({
      claimed: 1,
      settled: 1,
      unknown: 0,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.executionLease).toMatchObject({
      executionLeaseId: EXECUTION_LEASE_ID,
      expectedLeaseRevision: 1,
      consumerId: "consumer-production-dispatch",
    });
    expect(dispatch.releases).toHaveLength(1);
    expect(dispatch.releases[0]?.releasedAt).toBe(NOW);
  });

  it("reconciles an unknown provider result and does not immediately retry execution", async () => {
    const dispatch = new DispatchFixture([candidate()]);
    const reconciled: string[] = [];
    let executions = 0;
    const service = dispatcher(
      dispatch,
      {
        execute: async () => {
          executions += 1;
          throw new ProductionRunUnknownResultError("PROVIDER_RESPONSE_UNKNOWN");
        },
      },
      async ({ reasonCode }) => {
        reconciled.push(reasonCode);
      },
    );

    await expect(service.pump()).resolves.toMatchObject({ claimed: 1, unknown: 1, settled: 0 });
    expect(executions).toBe(1);
    expect(reconciled).toEqual(["PROVIDER_RESPONSE_UNKNOWN"]);
    expect(dispatch.releases).toHaveLength(1);
  });

  it("[ADR-0351] releases a Run paused for the next service without quarantining it", async () => {
    const dispatch = new DispatchFixture([candidate()]);
    const reconciled: string[] = [];
    const service = dispatcher(
      dispatch,
      {
        execute: async (input) => {
          throw new RunHandoverPausedError(input.runId, "SERVICE_STOPPING");
        },
      },
      async ({ reasonCode }) => {
        reconciled.push(reasonCode);
      },
    );

    await expect(service.pump()).resolves.toMatchObject({ claimed: 1, unknown: 0, settled: 0 });
    expect(reconciled).toEqual([]);
    expect(dispatch.releases).toHaveLength(1);
  });

  it("quarantines an input failure before surfacing it instead of allowing a lease retry", async () => {
    const dispatch = new DispatchFixture([candidate()]);
    const calls: string[] = [];
    const service = dispatcher(
      dispatch,
      {
        execute: async () => {
          calls.push("execute");
          return result("completed");
        },
      },
      async ({ reasonCode }) => {
        calls.push(reasonCode);
      },
      {
        input: async () => {
          throw new Error("invalid persisted input");
        },
      },
    );
    await expect(service.pump()).rejects.toThrow("invalid persisted input");
    expect(calls).toEqual(["RUN_EXECUTION_FAILED_WITHOUT_RESULT"]);
    expect(dispatch.releases).toHaveLength(1);
  });

  it("processes persisted reconciliation before claiming safe work", async () => {
    const dispatch = new DispatchFixture([]);
    dispatch.reconciliation.push({ ...candidate("resume"), action: "reconcile" });
    const seen: string[] = [];
    const service = dispatcher(
      dispatch,
      {
        execute: async () => {
          seen.push("execute");
          return result("completed");
        },
      },
      async ({ reasonCode }) => {
        seen.push(reasonCode);
      },
    );

    await expect(service.pump()).resolves.toMatchObject({ reconciled: 1, claimed: 0 });
    expect(seen).toEqual(["PERSISTED_EXECUTION_RECONCILIATION_REQUIRED"]);
  });

  it("single-flights concurrent pumps for one service instance", async () => {
    const dispatch = new DispatchFixture([candidate()]);
    let executions = 0;
    let releaseExecution!: () => void;
    const executionReleased = new Promise<void>((resolve) => {
      releaseExecution = resolve;
    });
    const service = dispatcher(
      dispatch,
      {
        execute: async () => {
          executions += 1;
          await executionReleased;
          return result("completed");
        },
      },
      async () => undefined,
    );

    const first = service.pump();
    const second = service.pump();
    expect(first).toBe(second);
    releaseExecution();
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(executions).toBe(1);
    expect(dispatch.claims).toHaveLength(1);
  });

  it("renews a long-running claim with fresh clock time and the stable write revision", async () => {
    const dispatch = new DispatchFixture([candidate()]);
    const clockValues = [NOW, "2026-09-05T00:00:00.010Z", "2026-09-05T00:00:00.020Z"];
    const clock = { now: () => clockValues.shift() ?? NOW };
    let releaseExecution!: () => void;
    const executionReleased = new Promise<void>((resolve) => {
      releaseExecution = resolve;
    });
    const service = dispatcher(
      dispatch,
      {
        execute: async () => {
          await executionReleased;
          return result("completed");
        },
      },
      async () => undefined,
      {
        clock,
        executionLeaseDurationMs: 100,
        executionLeaseRenewalIntervalMs: 5,
      },
    );

    const operation = service.pump();
    await new Promise((resolve) => setTimeout(resolve, 15));
    releaseExecution();
    await expect(operation).resolves.toMatchObject({ settled: 1 });
    expect(dispatch.renewals.length).toBeGreaterThan(0);
    expect(dispatch.renewals.every(({ revision }) => revision === 1)).toBe(true);
    expect(dispatch.renewals[0]?.expiresAt).toBe("2026-09-05T00:00:00.100Z");
  });

  it("interrupts the claimed attempt once when its lease was taken and reconciles as unknown", async () => {
    const dispatch = new DispatchFixture([candidate()]);
    dispatch.renewError = new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "LEASE_TAKEN");
    const interruptions: string[] = [];
    const reconciled: string[] = [];
    let executions = 0;
    let releaseExecution!: () => void;
    const executionReleased = new Promise<void>((resolve) => {
      releaseExecution = resolve;
    });
    const service = dispatcher(
      dispatch,
      {
        execute: async () => {
          executions += 1;
          await executionReleased;
          return result("completed");
        },
        interruptExecution: async ({ runId, executionLeaseId, reasonCode }) => {
          interruptions.push(`${runId}:${executionLeaseId}:${reasonCode}`);
          return undefined;
        },
      },
      async ({ reasonCode }) => {
        reconciled.push(reasonCode);
      },
      { executionLeaseDurationMs: 100, executionLeaseRenewalIntervalMs: 5 },
    );

    const operation = service.pump();
    await dispatch.renewAttempted;
    releaseExecution();

    await expect(operation).resolves.toMatchObject({ claimed: 1, settled: 0, unknown: 1 });
    expect(executions).toBe(1);
    expect(interruptions).toEqual([
      `${RUN_ID}:${EXECUTION_LEASE_ID}:EXECUTION_LEASE_RENEWAL_FAILED`,
    ]);
    expect(reconciled).toEqual(["EXECUTION_LEASE_RENEWAL_FAILED"]);
  });

  it.each([
    ["the connection to the database broke", new Error("SQLITE_IOERR")],
    [
      "another process held the database",
      new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "busy", { sqliteCode: "SQLITE_BUSY" }),
    ],
  ])("keeps the job and renews again when %s", async (_reason, error) => {
    const dispatch = new DispatchFixture([candidate()]);
    dispatch.renewError = error;
    const interruptions: string[] = [];
    let releaseExecution!: () => void;
    const executionReleased = new Promise<void>((resolve) => {
      releaseExecution = resolve;
    });
    const service = dispatcher(
      dispatch,
      {
        execute: async () => {
          await executionReleased;
          return result("completed");
        },
        interruptExecution: async ({ reasonCode }) => {
          interruptions.push(reasonCode);
          return undefined;
        },
      },
      async () => {
        throw new Error("a job that still holds its lease must not be reconciled");
      },
      { executionLeaseDurationMs: 100, executionLeaseRenewalIntervalMs: 5 },
    );

    const operation = service.pump();
    await dispatch.renewAttempted;
    dispatch.renewError = undefined;
    await vi.waitFor(() => expect(dispatch.renewals.length).toBeGreaterThan(1));
    releaseExecution();

    await expect(operation).resolves.toMatchObject({ claimed: 1, settled: 1, unknown: 0 });
    expect(interruptions).toEqual([]);
  });

  it("does not start the coordinator after its lease was taken while input is waiting", async () => {
    const dispatch = new DispatchFixture([candidate()]);
    dispatch.renewError = new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "LEASE_TAKEN");
    const interruptions: string[] = [];
    let executions = 0;
    let inputStarted!: () => void;
    const inputReady = new Promise<void>((resolve) => {
      inputStarted = resolve;
    });
    let releaseInput!: () => void;
    const inputReleased = new Promise<void>((resolve) => {
      releaseInput = resolve;
    });
    const service = dispatcher(
      dispatch,
      {
        execute: async () => {
          executions += 1;
          return result("completed");
        },
        interruptExecution: async ({ executionLeaseId }) => {
          interruptions.push(executionLeaseId);
          return undefined;
        },
      },
      async () => undefined,
      {
        executionLeaseDurationMs: 100,
        executionLeaseRenewalIntervalMs: 5,
        input: async ({ candidate: current, lease: currentLease }) => {
          inputStarted();
          await inputReleased;
          return inputFor(current, currentLease);
        },
      },
    );

    const operation = service.pump();
    await inputReady;
    await dispatch.renewAttempted;
    releaseInput();

    await expect(operation).resolves.toMatchObject({ claimed: 1, settled: 0, unknown: 1 });
    expect(executions).toBe(0);
    expect(interruptions).toEqual([EXECUTION_LEASE_ID]);
  });
});

describe("[R2-P2] per-record failure isolation", () => {
  it("[R2-P2] isolates a Run failure it has never seen when the shared resources are healthy", async () => {
    const dispatch = new DispatchFixture([candidate()]);
    const quarantined: string[] = [];
    const service = dispatcher(
      dispatch,
      {
        execute: async () => {
          throw new ApplicationPortError(
            PORT_ERROR_CODES.DUPLICATE,
            "Payload memory-snapshot:run already exists",
          );
        },
      },
      async ({ reasonCode }) => {
        quarantined.push(reasonCode);
      },
      { isolation: isolation() },
    );
    await expect(service.pump()).resolves.toMatchObject({ claimed: 1, unknown: 1 });
    expect(quarantined).toEqual(["RUN_EXECUTION_FAILED_WITHOUT_RESULT"]);
  });

  it("[R2-P2] records a tool-result recovery failure without surfacing it as a service failure", async () => {
    const dispatch = new DispatchFixture([candidate("resume_tool_result")]);
    const quarantined: string[] = [];
    const service = dispatcher(
      dispatch,
      {
        execute: async () => result("completed"),
      },
      async ({ reasonCode }) => {
        quarantined.push(reasonCode);
      },
      {
        isolation: isolation(),
        prepareToolResultRecovery: async () => {
          throw new Error("SANDBOX_CONTROL_BINDING_UNAVAILABLE");
        },
      },
    );
    await expect(service.pump()).resolves.toMatchObject({ claimed: 0 });
    expect(quarantined).toEqual(["TOOL_RESULT_RECOVERY_FAILED"]);
  });

  it.each([
    [
      "a busy database",
      new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "SQLite writer remained busy", {
        sqliteCode: "SQLITE_BUSY",
      }),
    ],
    [
      "an authority fence",
      new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "Authority fence does not match",
      ),
    ],
    ["an unavailable host", new Error("SANDBOX_HOST_UNAVAILABLE")],
  ])(
    "[R2-P2] leaves %s failure to the service when the shared resources are no longer healthy",
    async (_name, failure) => {
      const dispatch = new DispatchFixture([candidate()]);
      const quarantined: string[] = [];
      const service = dispatcher(
        dispatch,
        {
          execute: async () => {
            throw failure;
          },
        },
        async ({ reasonCode }) => {
          quarantined.push(reasonCode);
        },
        { isolation: isolation(() => false) },
      );
      await expect(service.pump()).rejects.toBe(failure);
      expect(quarantined).toEqual(["RUN_EXECUTION_FAILED_WITHOUT_RESULT"]);
    },
  );

  it("[R2-P2] stops on every Run failure when no isolation is configured", async () => {
    const dispatch = new DispatchFixture([candidate()]);
    const service = dispatcher(
      dispatch,
      {
        execute: async () => {
          throw new Error("SANDBOX_CONTROL_BINDING_UNAVAILABLE");
        },
      },
      async () => undefined,
    );
    await expect(service.pump()).rejects.toThrow("SANDBOX_CONTROL_BINDING_UNAVAILABLE");
  });

  it("[R2-P2] stops once isolated failures exceed the budget", async () => {
    const dispatch = new DispatchFixture([candidate()]);
    const service = dispatcher(
      dispatch,
      {
        execute: async () => {
          throw new Error("RUN_INPUT_BROKEN");
        },
      },
      async () => undefined,
      { isolation: isolation(() => true, 1) },
    );
    await expect(service.pump()).resolves.toMatchObject({ unknown: 1 });
    dispatch.candidates.push(candidate());
    await expect(service.pump()).rejects.toMatchObject({
      code: "ISOLATED_FAILURE_BUDGET_EXHAUSTED",
    });
  });

  it("[R2-P2] sets a Run aside when recording its failure also fails, without stopping or retrying it", async () => {
    const dispatch = new DispatchFixture([]);
    dispatch.reconciliation.push({ ...candidate("resume"), action: "reconcile" });
    let calls = 0;
    const service = dispatcher(
      dispatch,
      {
        execute: async () => result("completed"),
      },
      async () => {
        calls += 1;
        throw new Error("RUN_EXPIRY_INPUT_UNAVAILABLE");
      },
      { isolation: isolation() },
    );
    await expect(service.pump()).resolves.toMatchObject({ claimed: 0 });
    expect(calls).toBe(2);
    dispatch.reconciliation.push({ ...candidate("resume"), action: "reconcile" });
    await expect(service.pump()).resolves.toMatchObject({ claimed: 0 });
    expect(calls).toBe(2);
  });

  it("[R2-P2] leaves the service failing when recording a failure fails and the shared resources are unhealthy", async () => {
    const dispatch = new DispatchFixture([]);
    dispatch.reconciliation.push({ ...candidate("resume"), action: "reconcile" });
    let calls = 0;
    const service = dispatcher(
      dispatch,
      {
        execute: async () => result("completed"),
      },
      async () => {
        calls += 1;
        if (calls === 1) throw new Error("SANDBOX_CONTROL_BINDING_UNAVAILABLE");
        throw new Error("PORT_CONFLICT");
      },
      { isolation: isolation(() => calls < 2) },
    );
    await expect(service.pump()).rejects.toThrow("PORT_CONFLICT");
  });
});
