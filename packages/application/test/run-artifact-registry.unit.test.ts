import { describe, expect, it } from "vitest";
import {
  RUN_ARTIFACT_KINDS,
  type RunArtifactKind,
  runArtifactKey,
  runArtifactKind,
  storedRunArtifactKey,
} from "../src/ports/run-artifact-registry.js";
import { toolDisplayImageKey } from "../src/ports/run-payload-artifacts.js";

describe("[ADR-0329] every run artifact kind is registered with a reader and a retention", () => {
  it("builds each kind's key so that it resolves back to the same kind", () => {
    for (const [kind, entry] of Object.entries(RUN_ARTIFACT_KINDS) as [
      RunArtifactKind,
      (typeof RUN_ARTIFACT_KINDS)[RunArtifactKind],
    ][]) {
      expect(entry.reader.trim().length).toBeGreaterThan(0);
      expect(runArtifactKind(entry.purpose, runArtifactKey(kind, "x"))).toBe(kind);
    }
  });

  it("keeps the conversation, final answers and thread-level records out of run-log expiry", () => {
    expect(RUN_ARTIFACT_KINDS["conversation-message"].retention).toBe("permanent");
    expect(RUN_ARTIFACT_KINDS["final-answer"].retention).toBe("permanent");
    expect(RUN_ARTIFACT_KINDS["thread-prompt-bundle-pin"].retention).toBe("permanent");
    expect(RUN_ARTIFACT_KINDS["context-external-content"].retention).toBe("permanent");
  });

  it("registers the step screenshots as run-log records that expire with the run", () => {
    const key = toolDisplayImageKey("run-1", "call-1");
    expect(runArtifactKind("trace", key)).toBe("runtime-tool-display-image");
    expect(RUN_ARTIFACT_KINDS["runtime-tool-display-image"].retention).toBe("run_log");
  });

  it("picks the longest matching prefix", () => {
    expect(runArtifactKind("trace", "runtime-background-command-label:abc")).toBe(
      "runtime-background-command-label",
    );
    expect(runArtifactKind("trace", "runtime-background-command:abc")).toBe(
      "runtime-background-command",
    );
  });

  it("REVERSE: refuses a stored key no kind registers, and a known prefix under the wrong purpose", () => {
    expect(runArtifactKind("trace", "unregistered-kind:abc")).toBeNull();
    expect(runArtifactKind("context", "runtime-tool-result:abc")).toBeNull();
    expect(() => storedRunArtifactKey("trace", "unregistered-kind:abc")).toThrow(
      "RUN_ARTIFACT_UNREGISTERED",
    );
  });

  it("REVERSE: does not compile a key for a kind that is not registered", () => {
    // @ts-expect-error an unregistered kind must not type-check
    expect(() => runArtifactKey("unregistered-kind", "abc")).toThrow(TypeError);
  });
});
