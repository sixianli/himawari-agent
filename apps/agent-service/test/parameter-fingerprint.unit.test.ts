import type { RuntimeToolInvocation } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { callAsFingerprinted, parameterFingerprint } from "../src/parameter-fingerprint.js";

const call = {
  runId: "run:one",
  toolCallId: "call:one",
  capabilityRef: "himawari.pi-coding",
  arguments: { path: "/notes.txt" },
  dataClassification: "private",
} as unknown as RuntimeToolInvocation;

describe("fingerprint of a tool call that waits for approval", () => {
  it("stays the one stored before the empty handle field was removed", () => {
    expect(parameterFingerprint(callAsFingerprinted(call))).toBe(
      parameterFingerprint({ ...call, capabilityHandleRef: null }),
    );
  });

  it("ignores the deadline and the batch, which change when the call resumes", () => {
    expect(
      callAsFingerprinted({
        ...call,
        executionDeadlineAt: "2026-12-29T01:00:00.000Z",
        toolBatchRef: "batch:one",
      } as RuntimeToolInvocation),
    ).toEqual(callAsFingerprinted(call));
  });

  it("changes when the arguments change", () => {
    expect(
      parameterFingerprint(callAsFingerprinted({ ...call, arguments: { path: "/other.txt" } })),
    ).not.toBe(parameterFingerprint(callAsFingerprinted(call)));
  });
});
