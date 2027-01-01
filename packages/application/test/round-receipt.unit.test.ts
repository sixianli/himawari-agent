import { describe, expect, it } from "vitest";
import type { RoundFacts } from "../src/ports/threads.js";
import { roundProgress } from "../src/services/round-progress.js";

const AT = "2026-12-28T07:00:00.000Z";
type Words = NonNullable<RoundFacts["receipt"]>;

const progress = (
  words: Partial<Words> | null,
  status: "running" | "completed" | "failed" | "cancelled" = "completed",
) =>
  roundProgress(
    { status } as unknown as Parameters<typeof roundProgress>[0],
    {
      messageId: "said",
      forMessageId: "said",
      receivedAt: AT,
      startedAt: AT,
      waitedForRunId: null,
      foldedInto: null,
      receipt: words && {
        meant: "this_job",
        jobRunId: "job",
        jobMessageId: "asked",
        jobStatus: "running",
        saidAt: AT,
        heldAt: null,
        heardAt: null,
        ...words,
      },
    } as unknown as RoundFacts,
    [],
    "zh-CN",
    AT,
  );
const shown = (...words: Parameters<typeof progress>) => progress(...words).receipt;

describe("[ADR-0418] what the line under a sentence says", () => {
  it("says joined only once the job's own request carried the sentence", () => {
    expect(shown({})).toMatchObject({ kind: "sending", heardAt: null });
    expect(shown({ heldAt: AT })).toMatchObject({ kind: "waiting_for_step", heardAt: null });
    expect(shown({ heldAt: AT, heardAt: AT })).toEqual({
      kind: "joined",
      jobRunId: "job",
      jobMessageId: "asked",
      heardAt: AT,
    });
  });

  it("says the job had just finished, or that it is another matter", () => {
    expect(shown({ meant: "job_done", jobStatus: "completed" })).toMatchObject({
      kind: "job_done",
    });
    expect(shown({ meant: "something_else" })).toMatchObject({ kind: "separate" });
    expect(shown({ meant: "not_sure" })).toMatchObject({ kind: "separate" });
  });

  it("[ADR-0437-D4] puts urging that was taken back with its job, and does not call it stopped", () => {
    const urge = { meant: "same_job", heardAt: AT } as const;
    expect(progress(urge, "cancelled")).toMatchObject({
      line: { kind: "done" },
      foldedInto: "asked",
      receipt: { kind: "separate" },
    });
    expect(progress({ meant: "same_job" }, "cancelled")).toMatchObject({
      line: { kind: "stopped" },
      foldedInto: null,
    });
  });

  it("REVERSE: claims nothing for an ordinary message, an undecided one, or a job that gave up unheard", () => {
    expect(shown(null)).toBeNull();
    expect(shown({ meant: "not_sure" }, "running")).toBeNull();
    expect(shown({ jobStatus: "failed" })).toBeNull();
  });
});
