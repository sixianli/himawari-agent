import type { ThreadExecutionRecord } from "@himawari-agent/gateway-contracts";
import { describe, expect, it } from "vitest";
import type { RoundFacts } from "../src/ports/threads.js";
import { ExecutionLiveFeed } from "../src/services/execution-live-feed.js";
import { NO_LIVE_WORDS, roundProgress } from "../src/services/round-progress.js";
import { executionToolItemId } from "../src/services/thread-execution-projection.js";

const AT = "2027-01-02T06:00:00.000Z";
const RUN = "run-1";
const PHONE = "call:phone";

const facts = {
  messageId: "said",
  forMessageId: "said",
  receivedAt: AT,
  startedAt: AT,
  claimedAt: AT,
  waitedForRunId: null,
  setAside: false,
  receipt: null,
  foldedInto: null,
  answer: null,
} as RoundFacts;

const tool = (sequence: number, toolCallId: string, phase: string) =>
  ({
    sequence,
    kind: "tool",
    name: "device_action",
    itemId: executionToolItemId(toolCallId),
    phase,
    text: "",
    input: "",
    activity: "查最便宜的美式",
    activityIcon: "device-mobile",
    occurredAt: AT,
  }) as unknown as ThreadExecutionRecord;

const shown = (
  live: ExecutionLiveFeed,
  records: readonly ThreadExecutionRecord[],
  locale = "zh-CN",
) => {
  const { line } = roundProgress(
    { status: "running", background: null },
    facts,
    records,
    locale,
    AT,
    {
      ...NO_LIVE_WORDS,
      step: live.stepOf(RUN),
    },
  );
  return line.kind === "working" ? line.doing : undefined;
};

describe("[ADR-0453] what a long step says while it is being done", () => {
  it("says the step in hand, one after another, instead of the same sentence for minutes", () => {
    const changed: string[] = [];
    const live = new ExecutionLiveFeed();
    live.subscribe((event) => changed.push(event.kind));
    const records = [tool(1, PHONE, "started")];
    expect(shown(live, records)?.text).toBe("查最便宜的美式");
    live.stepSaid(RUN, PHONE, "点“搜索”");
    const first = live.revisionOf(RUN);
    expect(shown(live, records)).toMatchObject({ activity: "step", text: "点“搜索”" });
    live.stepSaid(RUN, PHONE, "看第二家的价格");
    expect(shown(live, records)?.text).toBe("看第二家的价格");
    expect(live.revisionOf(RUN)).toBeGreaterThan(first ?? 0);
    expect(changed).toEqual(["changed", "changed"]);
  });

  it("says who it waits for in the words of her language, and stops once the phone moves", () => {
    const live = new ExecutionLiveFeed();
    const records = [tool(1, PHONE, "started")];
    live.stepWaits(RUN, PHONE, "owner");
    expect(shown(live, records)?.text).toBe("等你点同意");
    live.stepWaits(RUN, PHONE, "device");
    expect(shown(live, records, "en")?.text).toBe("Waiting for you to open Himawari on your phone");
    live.stepWaits(RUN, PHONE, null);
    expect(shown(live, records)?.text).toBe("查最便宜的美式");
  });

  it("REVERSE: the words belong to one step, outlive nothing, and a wait over does not erase a step", () => {
    const live = new ExecutionLiveFeed();
    live.stepSaid(RUN, PHONE, "点“搜索”");
    live.stepWaits(RUN, PHONE, null);
    expect(shown(live, [tool(1, PHONE, "started")])?.text).toBe("点“搜索”");
    const next = [tool(1, PHONE, "completed"), tool(2, "call:other", "started")];
    expect(shown(live, next)?.text).toBe("查最便宜的美式");
    live.finished(RUN);
    expect(live.stepOf(RUN)).toBeNull();
    expect(live.revisionOf(RUN)).toBeNull();
  });
});
