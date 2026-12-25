import { rm } from "node:fs/promises";
import path from "node:path";
import {
  actionIntentFingerprint,
  type GovernedActionIntent,
  type GovernedGrantRecord,
  PORT_ERROR_CODES,
} from "@himawari-agent/application";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { describe, expect, it } from "vitest";
import {
  OWNER_ID,
  AGENT_ID,
  T0,
  T1,
  T2,
  openRepository,
  grantApproval,
  grant,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

async function fixture(longTerm = false) {
  const resource = await openRepository();
  const store = resource.repository.authorizationStore();
  const base = grantApproval();
  const intent: GovernedActionIntent = {
    ...base.intentSnapshot,
    contractVersion: "authorization.v2",
    threadId: "thread-capability-invocation",
    capabilityVersion: "1.0.0",
    actionKind: "READ",
    targets: [{ type: "file", ref: "resource-capability-invocation" }],
    resourceRefs: [base.intentSnapshot.resourceRef],
    disclosure: "none",
    recipients: [],
    credentialOrAccessChange: false,
    expiresAt: T2,
    modelClassification: { actionKind: "READ", suggestedRisk: "LOW", reasonCode: "read" },
    deterministicFacts: [],
    finalRisk: "LOW",
  };
  const approved = {
    ...base,
    intentSnapshot: intent,
    semanticSnapshotHash: actionIntentFingerprint(intent),
  };
  const value: GovernedGrantRecord = {
    ...grant(),
    kind: longTerm ? "long_term" : "one_time",
    intentFingerprint: longTerm ? null : actionIntentFingerprint(intent),
    scope: {
      ...grant().scope,
      exactResourceRef: intent.resourceRef,
      capabilityVersion: "1.0.0",
      resourceIdentities: intent.resourceRefs,
      disclosure: "none",
      recipients: [],
      credentialOrAccessChange: false,
    },
  };
  await store.createApproval(approved);
  await store.resolveApproval({
    approvalRequestId: approved.id,
    expectedRevision: 1,
    semanticSnapshotHash: approved.semanticSnapshotHash,
    resolution: "approved",
    decidedAt: T0,
    grant: value,
  });
  if (!store.reserveAuthorization || !store.releaseAuthorization)
    throw new Error("Fixture requires reservation ports");
  return {
    ...resource,
    store: {
      ...store,
      reserveAuthorization: store.reserveAuthorization,
      releaseAuthorization: store.releaseAuthorization,
    },
    intent,
    grant: value,
    cleanup: async () => {
      await resource.repository.close();
      await rm(resource.stateRoot, { recursive: true });
    },
  };
}

describe("durable authorization quota lifecycle", () => {
  it("holds one quota through concurrent queue retries without consuming it", async () => {
    const f = await fixture(true);
    try {
      const request = { grantId: f.grant.id, intent: f.intent, now: T0 };
      const values = await Promise.all([
        f.store.reserveAuthorization(request),
        f.store.reserveAuthorization(request),
      ]);
      expect(values[0]).toEqual(values[1]);
      expect((await f.store.listGrants(OWNER_ID, AGENT_ID))[0]).toMatchObject({
        uses: 0,
        spentCostMicros: 0,
      });
      await expect(
        f.store.reserveAuthorization({ ...request, intent: { ...f.intent, id: "competing" } }),
      ).rejects.toMatchObject({ code: PORT_ERROR_CODES.CONFLICT });
      await expect(
        f.store.consumeGrant({
          grantId: f.grant.id,
          expectedRevision: 1,
          costMicros: 0,
          consumedAt: T0,
        }),
      ).rejects.toMatchObject({ code: PORT_ERROR_CODES.INVALID_OPERATION });
      await f.store.releaseAuthorization({
        reservationId: values[0].id,
        now: T1,
        reasonCode: "not_dispatched",
      });
      expect(
        await f.store.reserveAuthorization({
          ...request,
          intent: { ...f.intent, id: "next-operation" },
          now: T1,
        }),
      ).toMatchObject({ status: "reserved" });
    } finally {
      await f.cleanup();
    }
  });
  it("counts a use when a tool dispatches, once per dispatch, and never refunds it", async () => {
    const f = await fixture(true);
    const commit = f.repository.authorizationStore().commitAuthorization;
    if (!commit) throw new Error("Fixture requires the direct dispatch commit port");
    try {
      const request = { grantId: f.grant.id, intent: f.intent, now: T0 };
      const reservation = await f.store.reserveAuthorization(request);
      const input = { reservationId: reservation.id, dispatchRef: f.intent.id, now: T0 };
      expect(await commit(input)).toMatchObject({ status: "committed", reasonCode: "dispatched" });
      expect(await commit(input)).toMatchObject({ status: "committed" });
      await expect(commit({ ...input, dispatchRef: "another-dispatch" })).rejects.toMatchObject({
        code: PORT_ERROR_CODES.CONFLICT,
      });
      expect((await f.store.listGrants(OWNER_ID, AGENT_ID))[0]).toMatchObject({ uses: 1 });
      await expect(
        f.store.releaseAuthorization({ reservationId: reservation.id, now: T1, reasonCode: "x" }),
      ).rejects.toMatchObject({ code: PORT_ERROR_CODES.CONFLICT });
      await expect(
        f.store.reserveAuthorization({
          ...request,
          intent: { ...f.intent, id: "next-operation" },
          now: T1,
        }),
      ).rejects.toMatchObject({ code: PORT_ERROR_CODES.CONFLICT });
    } finally {
      await f.cleanup();
    }
  });
  it("refuses to commit a reservation after its grant is revoked", async () => {
    const f = await fixture();
    const commit = f.repository.authorizationStore().commitAuthorization;
    if (!commit) throw new Error("Fixture requires the direct dispatch commit port");
    try {
      const reservation = await f.store.reserveAuthorization({
        grantId: f.grant.id,
        intent: f.intent,
        now: T0,
      });
      await expect(
        f.store.reserveAuthorization({
          grantId: f.grant.id,
          intent: { ...f.intent, threadId: "another-thread" },
          now: T1,
        }),
      ).rejects.toMatchObject({ code: PORT_ERROR_CODES.CONFLICT });
      await f.store.revokeGrant(f.grant.id, T1, "owner_revoked");
      await expect(
        commit({ reservationId: reservation.id, dispatchRef: f.intent.id, now: T1 }),
      ).rejects.toThrow();
      expect((await f.store.listGrants(OWNER_ID, AGENT_ID))[0]).toMatchObject({ uses: 0 });
    } finally {
      await f.cleanup();
    }
  });
  it("keeps a dispatched use committed across a restart", async () => {
    const f = await fixture();
    const commit = f.repository.authorizationStore().commitAuthorization;
    if (!commit) throw new Error("Fixture requires the direct dispatch commit port");
    try {
      const reservation = await f.store.reserveAuthorization({
        grantId: f.grant.id,
        intent: f.intent,
        now: T0,
      });
      const input = { reservationId: reservation.id, dispatchRef: f.intent.id, now: T0 };
      await commit(input);
      await f.repository.close();
      const reopened = await SqliteProductStateRepository.open({
        stateRoot: f.stateRoot,
        minimumFreeBytes: 0,
        now: () => T1,
      });
      try {
        const store = reopened.authorizationStore();
        expect(await store.commitAuthorization?.(input)).toMatchObject({ status: "committed" });
        expect((await store.listGrants(OWNER_ID, AGENT_ID))[0]).toMatchObject({ uses: 1 });
        const db = openQualifiedDatabase(path.join(f.stateRoot, "product.sqlite"));
        try {
          expect(
            db
              .prepare("SELECT COUNT(*) AS count FROM authorization_usage WHERE grant_id=?")
              .get(f.grant.id),
          ).toEqual({ count: 1 });
        } finally {
          db.close();
        }
      } finally {
        await reopened.close();
      }
    } finally {
      await f.cleanup();
    }
  });
});
