import { describe, expect, it } from "vitest";
import { createProductionFileReadServices } from "../src/production-file-read-services.js";

type Options = Parameters<typeof createProductionFileReadServices>[0];

function options(computer: boolean): Options {
  const port = { available: true } as unknown as NonNullable<Options["workspaceSnapshotPort"]>;
  return {
    configuration: {
      ownerId: "owner-1",
      agentId: "agent-1",
    } as unknown as Options["configuration"],
    repository: {
      capabilityStore: () => ({}),
      authorizationStore: () => ({}),
      threadArtifacts: () => ({}),
    } as unknown as Options["repository"],
    authority: (() => ({})) as unknown as Options["authority"],
    clock: { now: () => "2026-11-30T00:00:00.000Z" } as unknown as Options["clock"],
    ids: { next: () => "id" } as unknown as Options["ids"],
    hostReadOnlyPort: port,
    workspaceSnapshotPort: port,
    ...(computer ? { computer: { files: {} } as unknown as NonNullable<Options["computer"]> } : {}),
  };
}

describe("startup sweep of files marked deleted", () => {
  it("runs against the host folder when tools run on the host", () => {
    expect(createProductionFileReadServices(options(false)).reconcileDeletedArtifacts).toBeTypeOf(
      "function",
    );
  });

  it("never runs when tools run in the owner's computer, whose files are not in the host folder", () => {
    expect(
      createProductionFileReadServices(options(true)).reconcileDeletedArtifacts,
    ).toBeUndefined();
  });
});
