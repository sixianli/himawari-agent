import {
  INBOX_SUBTHREAD_RESULTS_PREFACE,
  INBOX_UNTOLD_RESULTS_PREFACE,
} from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import { inboxEventsMessage } from "../src/production-inbox-delivery.js";

type Event = Parameters<typeof inboxEventsMessage>[0][number];

function event(id: string, sourceKind: string): Event {
  return {
    entry: { id, sourceKind } as Event["entry"],
    source: { kind: sourceKind, describe: sourceKind } as Event["source"],
    summary: "三个网站的价格都查到了",
  };
}

const untold = event("inbox:untold", "untold_results");
const subthread = event("inbox:subthread", "subthread");

describe("how a batch of inbox events opens when results are still untold", () => {
  it("does not call the results the owner's subthreads' when the subthread was Himawari's own idea", () => {
    const own = new Map([[subthread.entry.id, { basis: "上周说过想换耳机" }]]);
    expect(inboxEventsMessage([untold, subthread], true, own)).toMatch(
      new RegExp(`^${INBOX_UNTOLD_RESULTS_PREFACE.text}`),
    );
  });

  it("[reverse] keeps the subthread opening when the owner asked for that subthread", () => {
    expect(inboxEventsMessage([untold, subthread], true)).toMatch(
      new RegExp(`^${INBOX_SUBTHREAD_RESULTS_PREFACE.text}`),
    );
  });
});
