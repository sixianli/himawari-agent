import { describe, expect, it } from "vitest";
import { type RunCheckpoint, recoveryDeadline } from "../src/ports/run-checkpoints.js";

const round = { startedAt: "2026-12-22T00:00:00.000Z", deadlineAt: "2026-12-22T00:05:00.000Z" };
const checkpoint: RunCheckpoint = {
  phase: "reconciling_external_result",
  contextRef: null,
  workerResults: {},
  runtimeEventCount: 0,
  lastTraceEventId: null,
  terminalStatus: null,
  output: null,
  diagnosticCode: "RUNTIME_ATTEMPT_INTERRUPTED",
};
const now = "2026-12-22T09:00:00.000Z";

describe("[ADR-0369] recoveryDeadline", () => {
  it.each([
    [
      "a step begun near the end of the first round",
      "2026-12-22T00:04:59.000Z",
      "2026-12-22T00:09:59.000Z",
    ],
    ["a run interrupted hours later", "2026-12-22T03:00:00.000Z", "2026-12-22T03:05:00.000Z"],
    ["a checkpoint without a save time", undefined, round.deadlineAt],
  ])("%s", (_name, savedAt, expected) => {
    expect(recoveryDeadline(round, { checkpoint, ...(savedAt ? { savedAt } : {}) }, now)).toBe(
      expected,
    );
  });

  it("still adds the time the owner took to answer to the first round", () => {
    const suspension = {
      version: "runtime-suspension.v1" as const,
      continuationRef: "continuation",
      approval: {
        approvalRequestId: "approval",
        semanticSnapshotHash: "snapshot",
        expiresAt: now,
      },
      suspendedAt: "2026-12-22T00:01:00.000Z",
      resumedAt: "2026-12-22T00:11:00.000Z",
    };
    expect(
      recoveryDeadline(
        round,
        { checkpoint: { ...checkpoint, suspension }, savedAt: "2026-12-22T00:01:00.000Z" },
        now,
      ),
    ).toBe("2026-12-22T00:15:00.000Z");
  });
});
