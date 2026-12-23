import { describe, expect, it } from "vitest";
import { calibrationGroup } from "../src/index.ts";

const row = (outcome: string | null) => ({
  kind: "memory_candidate",
  outcome,
  ownerRating: null,
});

describe("[P3-5] failed memory capture in the weekly check", () => {
  it.each(["capture_retrying", "capture_queued", "capture_gave_up"])(
    "puts %s in its own group instead of waiting for approval",
    (outcome) => {
      expect(calibrationGroup(row(outcome))).toBe("memory_capture_failed");
    },
  );

  it("[negative] leaves kept, skipped and pending memories where they were", () => {
    expect(calibrationGroup(row("kept"))).toBe("memory_kept");
    expect(calibrationGroup(row("discarded"))).toBe("memory_skipped");
    expect(calibrationGroup(row("pending_approval"))).toBe("memory_pending");
  });
});
