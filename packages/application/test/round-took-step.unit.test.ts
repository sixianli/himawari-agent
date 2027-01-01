import type { ThreadExecutionRecord } from "@himawari-agent/gateway-contracts";
import { describe, expect, it } from "vitest";
import type { RoundFacts } from "../src/ports/threads.js";
import { roundNeedsRecords, roundProgress } from "../src/services/round-progress.js";

const AT = "2026-12-31T01:43:23.000Z";
type Run = Parameters<typeof roundProgress>[0];

const facts = (patch: Partial<RoundFacts> = {}) =>
  ({
    messageId: "said",
    forMessageId: "said",
    receivedAt: AT,
    startedAt: AT,
    claimedAt: AT,
    waitedForRunId: null,
    setAside: true,
    receipt: null,
    foldedInto: null,
    answer: null,
    ...patch,
  }) as RoundFacts;

const run = (status: Run["status"]): Run => ({ status, background: null });

const record = (sequence: number, kind: "tool" | "status", name: string) =>
  ({
    sequence,
    kind,
    name,
    itemId: name,
    phase: "completed",
    text: "",
    input: "",
    activity: "",
    activityIcon: "",
    occurredAt: AT,
  }) as unknown as ThreadExecutionRecord;

const progress = (status: Run["status"], records: readonly ThreadExecutionRecord[] = []) =>
  roundProgress(run(status), facts(), records, "zh-CN", AT);

describe("[ADR-0434] whether a round did anything besides talk", () => {
  it("stays true after the step is over and the model is writing again", () => {
    const line = [record(1, "tool", "web_search"), record(2, "status", "runtime.text.started")];
    expect(progress("running", line)).toMatchObject({ inBackground: true, tookStep: true });
  });

  it("is true for a round that waits for the owner, because it waits with a step in hand", () => {
    expect(progress("awaiting_approval").tookStep).toBe(true);
  });

  it("REVERSE: thinking and answering are not steps", () => {
    const line = [
      record(1, "status", "runtime.thinking.started"),
      record(2, "status", "runtime.text.started"),
    ];
    expect(progress("running", line).tookStep).toBe(false);
    expect(progress("accepted").tookStep).toBe(false);
  });

  it("reads the records of a job moved aside that is in line, and not of a new question in line", () => {
    const inLine = { waitedForRunId: "other" as RoundFacts["waitedForRunId"] };
    expect(roundNeedsRecords(run("accepted"), facts(inLine))).toBe(true);
    expect(roundNeedsRecords(run("accepted"), facts({ ...inLine, setAside: false }))).toBe(false);
  });
});
