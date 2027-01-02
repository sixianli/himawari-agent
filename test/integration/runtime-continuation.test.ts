import {
  RuntimeContinuationService,
  type RuntimeRequest,
  type ServiceStart,
} from "@himawari-agent/application";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { describe, expect, it, vi } from "vitest";

const request = {
  ownerId: "owner-continuation",
  agentId: "agent-continuation",
  runId: "run-continuation",
  sessionId: "session-continuation",
  threadId: "thread-continuation",
  modelRef: "model-controlled",
  systemInstructionRef: "system-ref",
  contextEnvelopeRef: "context-ref",
  budget: { cost: 1000 },
  correlationId: "correlation-continuation",
  executionDeadlineAt: "2026-09-07T12:00:00.000Z",
  dataClassification: "private",
  executionLease: Object.freeze({
    executionLeaseId: "lease-first",
    expectedLeaseRevision: 1,
    consumerId: "first",
  }),
} as unknown as RuntimeRequest;

const startedAs = (fencingToken: number): ServiceStart =>
  ({ deploymentId: "deployment-continuation", authorityEpoch: 1, fencingToken }) as ServiceStart;

function fixture() {
  const adapters = createReferenceAdapterSet({
    scope: { ownerId: request.ownerId, agentId: request.agentId },
  });
  const assertActive = vi.fn(async () => {});
  const dependencies = {
    artifacts: adapters.runPayloadArtifacts,
    payloads: adapters.payload,
    protector: adapters.payloadProtector,
    clock: { now: () => "2026-09-07T10:00:00.000Z" },
    ids: adapters.ids,
    assertActive,
    start: () => startedAs(1),
  };
  return { dependencies, assertActive, service: new RuntimeContinuationService(dependencies) };
}

describe("protected runtime continuation boundary", () => {
  it("restores the same task with a new service and execution lease", async () => {
    const f = fixture();
    const snapshot = { tool: "controlled-action", parameters: { recipient: "synthetic" } };
    const ref = await f.service.save(request, snapshot);
    const resumed = {
      ...request,
      continuationRef: ref,
      executionLease: Object.freeze({
        ...request.executionLease,
        consumerId: "second",
        expectedLeaseRevision: 3,
        executionLeaseId: "lease-second" as RuntimeRequest["executionLease"]["executionLeaseId"],
      }),
    };
    expect(await new RuntimeContinuationService(f.dependencies).load(resumed, ref)).toEqual(
      snapshot,
    );
    expect(f.assertActive).toHaveBeenCalledTimes(4);
  });

  it.each(["ownerId", "agentId", "runId", "threadId", "modelRef", "systemInstructionRef"] as const)(
    "rejects changed %s before returning the snapshot",
    async (field) => {
      const f = fixture();
      const ref = await f.service.save(request, { privateContent: "synthetic-only" });
      await expect(f.service.load({ ...request, [field]: "changed" }, ref)).rejects.toThrow(
        /RUNTIME_CONTINUATION/,
      );
    },
  );

  it("restores a task whose execution deadline moved later by the time spent waiting for approval", async () => {
    const f = fixture();
    const snapshot = { waitingToolCallId: "approval-call" };
    const ref = await f.service.save(request, snapshot);

    const restored = await f.service.load(
      { ...request, continuationRef: ref, executionDeadlineAt: "2026-09-07T12:40:00.000Z" },
      ref,
    );

    expect(restored).toEqual(snapshot);
  });

  it("checks cancellation before materializing content", async () => {
    const f = fixture();
    const ref = await f.service.save(request, { privateContent: "synthetic-only" });
    const unprotect = vi.spyOn(f.dependencies.protector, "unprotect");
    f.assertActive.mockRejectedValue(new Error("RUN_CANCELLED"));
    await expect(f.service.load(request, ref)).rejects.toThrow("RUN_CANCELLED");
    expect(unprotect).not.toHaveBeenCalled();
  });
});

it.each([0, 1, 3])(
  "[ADR 0448] continues the same task after %i restarts and preserves every semantic input",
  async (restarts) => {
    const f = fixture();
    const snapshot = { originalBatch: true };
    const ref = await f.service.save(request, snapshot);
    const service = new RuntimeContinuationService({
      ...f.dependencies,
      start: () => startedAs(1 + restarts),
    });
    const resumed = { ...request, continuationRef: ref };
    expect(await service.load(resumed, ref)).toEqual(snapshot);
    for (const mutation of [
      { budget: { cost: 2000 } },
      { contextEnvelopeRef: "another-context" },
      { modelRef: "another-model" },
    ]) {
      await expect(service.load({ ...resumed, ...mutation }, ref)).rejects.toThrow(
        "RUNTIME_CONTINUATION_CONTEXT_CHANGED",
      );
    }
  },
);
