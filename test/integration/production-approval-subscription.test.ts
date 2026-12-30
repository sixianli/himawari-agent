import { createDeploymentId } from "@himawari-agent/domain";
import { rm } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createProductionApprovalGateway } from "../../apps/agent-service/src/production-approval-gateway.js";
import {
  AGENT_ID,
  OWNER_ID,
  T1,
  T2,
  grantApproval,
  openRepository,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

describe("production approval subscription", () => {
  it("distinguishes an uninstalled operation from a denied identity", async () => {
    const resource = await openRepository();
    let allowed = true;
    const authority = {
      deploymentId: createDeploymentId("deployment-test"),
      authorityEpoch: 1,
      fencingToken: 1,
    };
    const gateway = createProductionApprovalGateway({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      repository: resource.repository,
      access: { authorize: async () => ({ allowed, reasonCode: "TEST_OWNER" }) },
      recentAuthentication: {
        assertRecentAuthentication: async () => {
          throw new Error("unused");
        },
      },
      clock: { now: () => T1 },
      authority: () => authority,
    });
    const authentication = {
      ownerId: OWNER_ID,
      subjectId: OWNER_ID,
      deviceId: "device-test",
      authenticatedAt: T1,
      authenticationRef: "session-test",
    };
    const query = {
      schemaVersion: "gateway.v2" as const,
      kind: "query" as const,
      type: "home.read" as const,
      messageId: "home-query",
      correlationId: "home-query",
      causationId: null,
      dataClassification: "private" as const,
      risk: "low" as const,
      authorizationRef: null,
      scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
      authority,
      actor: { actorType: "owner" as const, actorId: OWNER_ID },
      payload: { locale: "zh-CN" as const },
    };
    try {
      await expect(gateway.request(authentication, query)).rejects.toMatchObject({
        code: "PORT_OPERATION_NOT_INSTALLED",
      });
      allowed = false;
      await expect(gateway.request(authentication, query)).rejects.toMatchObject({
        code: "PORT_NOT_AUTHORITATIVE",
      });
    } finally {
      await resource.repository.close();
      await rm(resource.stateRoot, { recursive: true, force: true });
    }
  });

  it("tells the phone about a new approval at once, and reads all of memory only after something was stored", async () => {
    const resource = await openRepository();
    const controller = new AbortController();
    let memoryLooks = 0;
    const gateway = createProductionApprovalGateway({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      repository: resource.repository,
      access: { authorize: async () => ({ allowed: true, reasonCode: "TEST_OWNER" }) },
      recentAuthentication: {
        assertRecentAuthentication: async () => {
          throw new Error("unused");
        },
      },
      clock: { now: () => T1 },
      authority: () => ({
        deploymentId: createDeploymentId("deployment-test"),
        authorityEpoch: 1,
        fencingToken: 1,
      }),
      memoryControl: {
        revision: async () => {
          memoryLooks += 1;
          return "unchanged";
        },
      } as never,
    });
    const iterator = gateway
      .subscribe(
        {
          ownerId: OWNER_ID,
          subjectId: OWNER_ID,
          deviceId: "device-test",
          authenticatedAt: T1,
          authenticationRef: "session-test",
        },
        null,
        controller.signal,
      )
      [Symbol.asyncIterator]();
    try {
      expect(await iterator.next()).toMatchObject({ done: false });
      const next = iterator.next();
      await new Promise((resolve) => setTimeout(resolve, 2_200));
      expect(memoryLooks).toBe(1);
      const storedAt = performance.now();
      await resource.repository.authorizationStore().createApproval(grantApproval());
      expect(await next).toMatchObject({ done: false, value: { kind: "snapshot_required" } });
      expect(performance.now() - storedAt).toBeLessThan(500);
      expect(memoryLooks).toBe(2);
    } finally {
      controller.abort();
      await iterator.return?.();
      await resource.repository.close();
      await rm(resource.stateRoot, { recursive: true, force: true });
    }
  });

  it("stays idle without ending, invalidates after persisted changes, and cancels promptly", async () => {
    const resource = await openRepository();
    const controller = new AbortController();
    let allowed = true;
    const startedAt = performance.now();
    const now = () =>
      new Date(Date.parse(T2) - 2_500 + (performance.now() - startedAt)).toISOString();
    const gateway = createProductionApprovalGateway({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      repository: resource.repository,
      access: { authorize: async () => ({ allowed, reasonCode: "TEST_OWNER" }) },
      recentAuthentication: {
        assertRecentAuthentication: async () => {
          throw new Error("unused");
        },
      },
      clock: { now },
      authority: () => ({
        deploymentId: createDeploymentId("deployment-test"),
        authorityEpoch: 1,
        fencingToken: 1,
      }),
    });
    const iterator = gateway
      .subscribe(
        {
          ownerId: OWNER_ID,
          subjectId: OWNER_ID,
          deviceId: "device-test",
          authenticatedAt: T1,
          authenticationRef: "session-test",
        },
        "cursor-before-restart",
        controller.signal,
      )
      [Symbol.asyncIterator]();
    try {
      expect(await iterator.next()).toMatchObject({
        done: false,
        value: { kind: "snapshot_required", scope: { ownerId: OWNER_ID, agentId: AGENT_ID } },
      });
      let settled = false;
      const next = iterator.next().finally(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 1100));
      expect(settled).toBe(false);
      await resource.repository.authorizationStore().createApproval(grantApproval());
      expect(await next).toMatchObject({ done: false, value: { kind: "snapshot_required" } });
      expect(await iterator.next()).toMatchObject({
        done: false,
        value: { kind: "snapshot_required" },
      });
      const idle = iterator.next();
      controller.abort();
      expect(await idle).toEqual({ done: true, value: undefined });
      const revoked = gateway
        .subscribe(
          {
            ownerId: OWNER_ID,
            subjectId: OWNER_ID,
            deviceId: "device-test",
            authenticatedAt: T1,
            authenticationRef: "session-test",
          },
          null,
        )
        [Symbol.asyncIterator]();
      expect((await revoked.next()).done).toBe(false);
      allowed = false;
      const { intentSnapshot, ...approval } = grantApproval();
      await resource.repository.authorizationStore().createApproval({
        ...approval,
        id: "approval-after-revocation",
        intentId: "intent-after-revocation",
        intentSnapshot: { ...intentSnapshot, id: "intent-after-revocation" },
      });
      await expect(revoked.next()).rejects.toMatchObject({ code: "PORT_NOT_AUTHORITATIVE" });
    } finally {
      controller.abort();
      await iterator.return?.();
      await resource.repository.close();
      await rm(resource.stateRoot, { recursive: true, force: true });
    }
  });
});
