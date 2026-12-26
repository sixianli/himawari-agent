import { readFile } from "node:fs/promises";
import {
  ApprovalService,
  type AutomaticActionReviewPort,
  type GovernedApprovalRequest,
  type HostDirectoryGrant,
  hostDirectoryGrantStateKey,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import { parseProductConfiguration } from "@himawari-agent/platform-node";
import {
  InMemoryAuthorizationStore,
  InMemoryCapabilityRegistryStore,
} from "@himawari-agent/testing";
import { describe, expect, it, vi } from "vitest";
import { executeProductionCodingRequest } from "../src/production-coding-workflow.js";
import type { ProductionComputerTools } from "../src/production-computer-tools.js";
import { createProductionFileReadServices } from "../src/production-file-read-services.js";
import { invocation, now, runtimeToolFixture } from "./runtime-tools.fixture.js";

type Context = NonNullable<RuntimeToolInvocation["context"]>;
type Repository = Parameters<typeof createProductionFileReadServices>[0]["repository"];

const ROUTE = {
  hostId: "mac:test",
  grantId: "directory:test",
  capabilityRef: "coding:test",
  capabilityVersion: "1.0.0",
  maximumBytes: 4096,
  enabledTools: ["read"] as const,
};

async function fixture(automaticReview?: AutomaticActionReviewPort) {
  const base = runtimeToolFixture();
  const { ownerId, agentId } = base.options;
  const parsed = parseProductConfiguration(
    JSON.parse(
      await readFile(
        new URL(
          "../../../test/integration/fixtures/file-summary/configuration.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
    now,
  );
  const model = parsed.modelDescriptors.find(({ role }) => role === "primary");
  if (!model || !parsed.runPolicy) throw new Error("missing test config");
  let grant: HostDirectoryGrant = {
    id: ROUTE.grantId,
    revision: 1,
    hostId: ROUTE.hostId,
    canonicalRootId: "1:2",
    displayPath: "/Users/test/Work",
    operations: ["read"],
    dataClassification: "private",
    disclosure: "model",
    pathPolicy: "same_filesystem_no_links",
    mountPolicy: "fixed_device",
    authorizationRef: "directory-approval:test",
    revokedAt: null,
    expiresAt: "2026-09-06T01:00:00.000Z",
  };
  const store = new InMemoryAuthorizationStore();
  const clock = { now: () => now };
  const authority = base.options.authority();
  const call = {
    ...invocation,
    capabilityHandleRef: null,
    capabilityRef: `${ROUTE.capabilityRef}.read`,
    arguments: { path: "note.txt" },
    executionDeadlineAt: "2026-09-06T00:01:00.000Z",
    context: {
      threadId: "thread:test" as NonNullable<Context["threadId"]>,
      modelRef: model.ref,
      executionLease: {
        executionLeaseId: "execution:test" as Context["executionLease"]["executionLeaseId"],
        expectedLeaseRevision: 1,
        authorityLeaseId: authority.lease.leaseId,
        authorityFencingToken: authority.lease.fencingToken,
        ...authority.product,
        consumerId: "consumer:test",
      },
    },
  } satisfies RuntimeToolInvocation;
  const assertHeld = vi.fn(async () => ({}));
  const readSource = vi.fn(async () => ({
    ownerId,
    agentId,
    runId: call.runId,
    threadId: call.context.threadId as string,
  }));
  const services = createProductionFileReadServices({
    configuration: {
      ...parsed,
      ownerId,
      agentId,
      runPolicy: {
        ...parsed.runPolicy,
        coding: { ...ROUTE, workerInstanceId: authority.workerInstanceId },
      },
    },
    repository: {
      readScopedState: async (_ownerId: string, _agentId: string, key: string) =>
        key === hostDirectoryGrantStateKey(grant.id)
          ? { key, revision: grant.revision, value: grant }
          : undefined,
      capabilityStore: () => new InMemoryCapabilityRegistryStore(undefined, store),
      authorizationStore: () => store,
      runExecutionSource: () => ({ read: readSource }),
      runDispatch: () => ({ assertHeld }),
    } as unknown as Repository,
    authority: base.options.authority,
    clock,
    ids: base.options.ids,
    threadTitle: async () => "周五去大阪",
    ...(automaticReview ? { automaticReview } : {}),
  });
  const execute = vi.fn<ProductionComputerTools["execute"]>(async () => ({
    modelContent: "独有记录：蓝鹭 731",
    isError: false,
    errorCode: null,
  }));
  const saved = new Map<string, unknown>();
  const run = (signal?: AbortSignal) =>
    executeProductionCodingRequest(
      call,
      "read",
      { ...services, computer: { execute } as unknown as ProductionComputerTools },
      {
        ownerId,
        agentId,
        now: clock.now,
        authorityFence: () => authority.lease.fencingToken,
        workerInstanceId: () => authority.workerInstanceId,
        assertActive: async () => {},
        load: async (key) => saved.get(key),
        save: async (key, value) => {
          if (!saved.has(key)) saved.set(key, value);
          return { ref: `saved:${key}`, value: saved.get(key) };
        },
        ...(signal ? { signal } : {}),
      },
    );
  return {
    call,
    model,
    services,
    execute,
    run,
    assertHeld,
    readSource,
    approvals: () => store.listApprovals(ownerId, agentId),
    grants: () => store.listGrants(ownerId, agentId),
    deny: async (approval: GovernedApprovalRequest) =>
      new ApprovalService({ store, clock }).respond({
        approvalRequestId: approval.id,
        expectedRevision: approval.revision,
        semanticSnapshotHash: approval.semanticSnapshotHash,
        response: { decision: "denied" },
      }),
    setGrant: (change: Partial<HostDirectoryGrant>) => {
      grant = { ...grant, ...change };
    },
  };
}

describe("binding a coding tool call to the current owner authority", () => {
  it("binds the thread, model and current directory grant of the held run", async () => {
    const f = await fixture();

    expect(await f.services.binding(f.call)).toMatchObject({
      hostId: ROUTE.hostId,
      capabilityRef: ROUTE.capabilityRef,
      threadId: f.call.context.threadId,
      modelRef: f.model.ref,
      revision: 1,
      grant: { id: ROUTE.grantId },
    });
    expect(f.assertHeld).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: f.call.runId,
        executionLeaseId: f.call.context.executionLease.executionLeaseId,
        expectedLeaseRevision: 1,
      }),
    );
  });

  it("does not bind an unconfigured tool, model, host or another thread's run", async () => {
    const f = await fixture();

    expect(
      await f.services.binding({ ...f.call, capabilityRef: `${ROUTE.capabilityRef}.bash` }),
    ).toBeUndefined();
    expect(
      await f.services.binding({
        ...f.call,
        context: { ...f.call.context, modelRef: "unconfigured" },
      }),
    ).toBeUndefined();
    f.readSource.mockResolvedValueOnce({ ...(await f.readSource()), threadId: "wrong-thread" });
    expect(await f.services.binding(f.call)).toBeUndefined();
    f.setGrant({ hostId: "mac:other" });
    expect(await f.services.binding(f.call)).toBeUndefined();
  });

  it.each(["deploymentId", "authorityLeaseId", "authorityFencingToken"] as const)(
    "does not bind a run whose %s is no longer the active authority",
    async (field) => {
      const f = await fixture();
      const lease = f.call.context.executionLease;
      const stale = typeof lease[field] === "number" ? 99 : "stale";

      expect(
        await f.services.binding({
          ...f.call,
          context: {
            ...f.call.context,
            executionLease: { ...lease, [field]: stale } as typeof lease,
          },
        }),
      ).toBeUndefined();
      expect(f.assertHeld).not.toHaveBeenCalled();
    },
  );

  it("propagates a lost execution lease instead of binding", async () => {
    const f = await fixture();
    f.assertHeld.mockRejectedValueOnce(new Error("lease expired"));

    await expect(f.services.binding(f.call)).rejects.toThrow("lease expired");
  });
});

describe("asking the owner before a coding tool runs", () => {
  it("freezes the owner-readable display facts and runs nothing while waiting", async () => {
    const f = await fixture();

    expect(await f.run()).toMatchObject({ outcome: "awaiting_approval" });
    expect(
      (await f.approvals()).map((approval) => (approval as GovernedApprovalRequest).display),
    ).toEqual([
      {
        displayTitle: null,
        bodyPreview: "note.txt",
        askedBecause: { kind: "no_rule_allows" },
        origin: { threadId: f.call.context.threadId, threadTitle: "周五去大阪" },
      },
    ]);
    expect(f.execute).not.toHaveBeenCalled();
  });

  it("does not resume a waiting call after the directory grant changed", async () => {
    const f = await fixture();
    await f.run();
    f.setGrant({ revision: 2 });

    expect(await f.run()).toMatchObject({ errorCode: "CODING_CONTEXT_CHANGED" });
    expect(f.execute).not.toHaveBeenCalled();
  });

  it("keeps a denied approval terminal", async () => {
    const f = await fixture();
    await f.run();
    const [approval] = await f.approvals();
    if (!approval) throw new Error("approval missing");
    await f.deny(approval as GovernedApprovalRequest);

    expect(await f.run()).toMatchObject({ outcome: "failed", errorCode: "approval_denied" });
    expect(await f.approvals()).toHaveLength(1);
    expect(f.execute).not.toHaveBeenCalled();
  });

  it.each([{ revokedAt: now }, { expiresAt: now }, { dataClassification: "restricted" as const }])(
    "rejects unavailable directory authority without asking: %o",
    async (change) => {
      const f = await fixture();
      f.setGrant(change);

      expect((await f.run()).outcome).toBe("failed");
      expect(await f.approvals()).toEqual([]);
      expect(f.execute).not.toHaveBeenCalled();
    },
  );

  it("passes optional review through the production authority entry once", async () => {
    const review = vi.fn(async () => undefined);
    const f = await fixture({ maximumWaitMs: 1000, review });

    expect(await f.run()).toMatchObject({ outcome: "awaiting_approval" });
    expect(review.mock.calls).toMatchObject([
      [{ policyVersion: "file-read.v1", intent: { operation: "read" } }, expect.any(AbortSignal)],
    ]);
    expect(await f.run()).toMatchObject({ outcome: "awaiting_approval" });
    expect(review).toHaveBeenCalledTimes(1);
    expect(await f.approvals()).toHaveLength(1);
    expect(f.execute).not.toHaveBeenCalled();
  });

  it("cancels the review before opening a confirmation or running the tool", async () => {
    const controller = new AbortController();
    let forwarded = false;
    const f = await fixture({
      maximumWaitMs: 1000,
      review: async (_input, signal) => {
        controller.abort();
        forwarded = signal.aborted;
        return undefined;
      },
    });

    expect(await f.run(controller.signal)).toMatchObject({
      outcome: "failed",
      errorCode: "action_cancelled",
      resultRef: null,
    });
    expect(forwarded).toBe(true);
    expect(await f.approvals()).toEqual([]);
    expect(await f.grants()).toEqual([]);
    expect(f.execute).not.toHaveBeenCalled();
  });
});
