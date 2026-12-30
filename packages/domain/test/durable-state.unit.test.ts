import { describe, expect, it } from "vitest";

import {
  activateDeployment,
  createAgentId,
  createBackupId,
  createDeploymentId,
  createDeviceId,
  createHealthSnapshotId,
  createJobId,
  createMemoryId,
  createMessageId,
  createOccurrenceId,
  createOwnerId,
  createSessionId,
  createTransferId,
  type DeploymentAuthorityState,
  DomainError,
  evaluateDeploymentHealth,
  retireDeployment,
} from "../src/index.ts";

const ownerId = createOwnerId("owner-01");
const agentId = createAgentId("agent-01");
const deploymentId = createDeploymentId("deployment-mac-01");

describe("stable product identifiers", () => {
  it("creates product IDs independently from provider and storage identifiers", () => {
    expect(createMessageId("message-01")).toBe("message-01");
    expect(createSessionId("session-01")).toBe("session-01");
    expect(createDeviceId("device-01")).toBe("device-01");
    expect(createJobId("job-01")).toBe("job-01");
    expect(createOccurrenceId("occurrence-01")).toBe("occurrence-01");
    expect(createMemoryId("memory-01")).toBe("memory-01");
    expect(createBackupId("backup-01")).toBe("backup-01");
    expect(createTransferId("transfer-01")).toBe("transfer-01");
  });
});

describe("deployment authority and fencing", () => {
  const inactive: DeploymentAuthorityState = {
    id: deploymentId,
    ownerId,
    agentId,
    revision: 0,
    status: "inactive_ready",
    authorityEpoch: 7,
    fencingToken: 0,
    transferId: createTransferId("transfer-in-01"),
  };

  it("activates only with a higher epoch and positive fence", () => {
    const active = activateDeployment(inactive, { authorityEpoch: 8, fencingToken: 1 });

    expect(active).toMatchObject({ status: "active", authorityEpoch: 8, fencingToken: 1 });
    expect(() => activateDeployment(inactive, { authorityEpoch: 7, fencingToken: 1 })).toThrow(
      DomainError,
    );
    expect(() => activateDeployment(inactive, { authorityEpoch: 8, fencingToken: 0 })).toThrow(
      DomainError,
    );
  });

  it("keeps retired deployments permanently non-authoritative", () => {
    const active = activateDeployment(inactive, { authorityEpoch: 8, fencingToken: 1 });
    const retired = retireDeployment(
      retireDeployment(active, "retired_pending_transfer"),
      "retired",
    );

    expect(retired.status).toBe("retired");
    expect(() => activateDeployment(retired, { authorityEpoch: 9, fencingToken: 2 })).toThrow(
      DomainError,
    );
  });
});

describe("backup, transfer and health state", () => {
  it("keeps readiness false for a failed critical dependency and only degrades optional reachability", () => {
    expect(
      evaluateDeploymentHealth({
        live: true,
        authorityActive: true,
        snapshotId: createHealthSnapshotId("health-snapshot-01"),
        dependencies: [
          { name: "sqlite", required: true, status: "unavailable", reasonCode: "SQLITE_DOWN" },
        ],
      }).ready,
    ).toBe(false);
    expect(
      evaluateDeploymentHealth({
        live: true,
        authorityActive: true,
        snapshotId: createHealthSnapshotId("health-snapshot-02"),
        dependencies: [
          { name: "model-provider", required: false, status: "unavailable", reasonCode: "TIMEOUT" },
        ],
      }),
    ).toMatchObject({ ready: true, status: "degraded" });
  });
});
