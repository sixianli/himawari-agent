import { describe, expect, it } from "vitest";
import { ServiceSpeedBook } from "../src/service-speed.ts";

const answered = (totalMs: number) => ({
  method: "GET",
  path: "/api/device/v1/config",
  outcome: "answered" as const,
  statusCode: 200,
  totalMs,
  concurrentRequests: 1,
});

describe("ServiceSpeedBook", () => {
  it("adds up every database operation by lane and name, the most expensive first", () => {
    let clock = 0;
    const book = new ServiceSpeedBook(() => clock);
    book.database({ lane: "read", operation: "thread.read", queueWaitMs: 1, runMs: 0.25 });
    book.database({ lane: "read", operation: "thread.read", queueWaitMs: 4, runMs: 0.5 });
    book.database({ lane: "write", operation: "payload.put", queueWaitMs: 0, runMs: 3000 });
    clock = 300_000;
    expect(book.startOver()).toEqual({
      seconds: 300,
      database: [
        "write payload.put count=1 runMs=3000 longestRunMs=3000 waitMs=0 longestWaitMs=0",
        "read thread.read count=2 runMs=0.8 longestRunMs=0.5 waitMs=5 longestWaitMs=4",
      ],
      requests: [],
    });
  });

  it("says how long half, 95 in 100 and the slowest of the answered requests took", () => {
    const book = new ServiceSpeedBook();
    for (let milliseconds = 100; milliseconds >= 1; milliseconds -= 1)
      book.request(answered(milliseconds));
    book.request({ ...answered(9_000), outcome: "aborted" });
    book.request({
      ...answered(7),
      method: "POST",
      path: "/api/device/v1/gateway",
      operation: "thread.main",
    });
    expect(book.startOver().requests).toEqual([
      "GET /api/device/v1/config count=100 p50Ms=50 p95Ms=95 longestMs=100",
      "POST /api/device/v1/gateway thread.main count=1 p50Ms=7 p95Ms=7 longestMs=7",
    ]);
  });

  it("says how long the main thread was held up, and starts over each time", () => {
    let held = { percentile: () => 31_000_000, max: 412_345_678 };
    const book = new ServiceSpeedBook(() => 0, {
      percentile: (share) => (share === 99 ? held.percentile() : 0),
      get max() {
        return held.max;
      },
      reset: () => {
        held = { percentile: () => 11_000_000, max: 12_000_000 };
      },
    });
    expect(book.startOver().mainThread).toBe("p99Ms=31 longestMs=412.3");
    expect(book.startOver().mainThread).toBe("p99Ms=11 longestMs=12");
  });

  it("starts from nothing after each summary", () => {
    const book = new ServiceSpeedBook(() => 0);
    book.request(answered(5));
    book.startOver();
    expect(book.startOver()).toEqual({ seconds: 0, database: [], requests: [] });
  });
});
