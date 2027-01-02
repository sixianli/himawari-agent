import { describe, expect, it } from "vitest";

import {
  createBackupId,
  createDeviceId,
  createHealthSnapshotId,
  createJobId,
  createMemoryId,
  createMessageId,
  createOccurrenceId,
  createSessionId,
  evaluateDeploymentHealth,
} from "../src/index.ts";

describe("stable product identifiers", () => {
  it("creates product IDs independently from provider and storage identifiers", () => {
    expect(createMessageId("message-01")).toBe("message-01");
    expect(createSessionId("session-01")).toBe("session-01");
    expect(createDeviceId("device-01")).toBe("device-01");
    expect(createJobId("job-01")).toBe("job-01");
    expect(createOccurrenceId("occurrence-01")).toBe("occurrence-01");
    expect(createMemoryId("memory-01")).toBe("memory-01");
    expect(createBackupId("backup-01")).toBe("backup-01");
  });
});

describe("health state", () => {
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
