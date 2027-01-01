import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepeatingWork, WakeableSweep } from "../src/repeating-work.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open: () => open(), opened };
}

describe("RepeatingWork", () => {
  it("runs at once, then again only an interval after the last round ended", async () => {
    const slow = gate();
    const run = vi.fn(async () => {
      if (run.mock.calls.length === 1) await slow.opened;
    });
    const work = new RepeatingWork({ run, intervalMs: 1_000 });
    work.start();
    work.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledTimes(1);
    slow.open();
    await vi.advanceTimersByTimeAsync(999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    await work.stop();
  });

  it("reports a failed round and goes on, also when reporting fails", async () => {
    const reported: unknown[] = [];
    const run = vi.fn(async () => {
      throw new Error(`round ${run.mock.calls.length}`);
    });
    const work = new RepeatingWork({
      run,
      intervalMs: 1_000,
      onFailure: (error) => {
        reported.push((error as Error).message);
        throw new Error("log full");
      },
    });
    work.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reported).toEqual(["round 1", "round 2"]);
    await work.stop();
  });

  it("waits for the running round when stopped, runs no more, and can start again", async () => {
    const slow = gate();
    const run = vi.fn(() => slow.opened);
    const work = new RepeatingWork({ run, intervalMs: 1_000 });
    work.start();
    await vi.advanceTimersByTimeAsync(0);
    let stopped = false;
    const stopping = work.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(stopped).toBe(false);
    slow.open();
    await stopping;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledTimes(1);
    work.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
    await work.stop();
  });
});

describe("WakeableSweep", () => {
  it("rests until woken when the sweep names no next time, and returns after the time it names", async () => {
    const answers = [undefined, 500, undefined];
    const sweep = vi.fn(async () => answers.shift());
    const work = new WakeableSweep({ sweep, onFailure: vi.fn(), afterFailureMs: 9_000 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sweep).not.toHaveBeenCalled();
    work.wake();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sweep).toHaveBeenCalledTimes(1);
    work.wake();
    await vi.advanceTimersByTimeAsync(499);
    expect(sweep).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sweep).toHaveBeenCalledTimes(3);
    await work.close();
  });

  it("any number of wakes during a sweep lead to exactly one more", async () => {
    const slow = gate();
    const sweep = vi.fn(async () => {
      if (sweep.mock.calls.length === 1) await slow.opened;
      return undefined;
    });
    const work = new WakeableSweep({ sweep, onFailure: vi.fn(), afterFailureMs: 9_000 });
    work.wake();
    work.wake();
    work.wake();
    expect(sweep).toHaveBeenCalledTimes(1);
    slow.open();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sweep).toHaveBeenCalledTimes(2);
    await work.close();
  });

  it("reports a failed sweep and tries again after the named wait", async () => {
    const onFailure = vi.fn();
    const sweep = vi.fn(async () => {
      if (sweep.mock.calls.length === 1) throw new Error("store closed");
      return undefined;
    });
    const work = new WakeableSweep({ sweep, onFailure, afterFailureMs: 9_000 });
    work.wake();
    await vi.advanceTimersByTimeAsync(8_999);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(new Error("store closed"));
    expect(sweep).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sweep).toHaveBeenCalledTimes(2);
    await work.close();
  });

  it("lets others wait for the running sweep without stopping the work", async () => {
    const slow = gate();
    const sweep = vi.fn(async () => {
      await slow.opened;
      return undefined;
    });
    const work = new WakeableSweep({ sweep, onFailure: vi.fn(), afterFailureMs: 9_000 });
    await work.sweepEnded();
    work.wake();
    let ended = false;
    const waiting = work.sweepEnded().then(() => {
      ended = true;
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(ended).toBe(false);
    slow.open();
    await waiting;
    work.wake();
    expect(sweep).toHaveBeenCalledTimes(2);
    await work.close();
  });

  it("closing waits for the running sweep, tells it to leave off, and ignores later wakes", async () => {
    const slow = gate();
    const sweep = vi.fn(async () => {
      await slow.opened;
      return 1;
    });
    const work = new WakeableSweep({ sweep, onFailure: vi.fn(), afterFailureMs: 9_000 });
    work.wake();
    expect(work.stopped).toBe(false);
    let closed = false;
    const closing = work.close().then(() => {
      closed = true;
    });
    expect(work.stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(closed).toBe(false);
    slow.open();
    await closing;
    work.wake();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sweep).toHaveBeenCalledTimes(1);
  });
});
