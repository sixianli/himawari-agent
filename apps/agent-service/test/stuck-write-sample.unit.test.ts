import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sampleStuckWrite } from "../src/stuck-write-sample.js";

let proc: string;

const file = (name: string, text: string) => {
  mkdirSync(path.dirname(path.join(proc, name)), { recursive: true });
  writeFileSync(path.join(proc, name), text);
};

const thread = (id: number, state: string, wchan: string) => {
  file(`self/task/${id}/stat`, `${id} (node (worker) x) ${state} 1 1 1`);
  file(`self/task/${id}/wchan`, wchan);
};

beforeEach(() => {
  proc = mkdtempSync(path.join(tmpdir(), "himawari-stuck-write-"));
});

afterEach(() => rmSync(proc, { recursive: true, force: true }));

describe("what the machine was doing while a write was stuck", () => {
  it("names where threads wait in the kernel, the disk pressure and the unwritten bytes, and leaves idle threads out", async () => {
    thread(10, "R", "0");
    thread(11, "S", "do_epoll_wait");
    thread(12, "S", "__futex_wait");
    thread(13, "D", "jbd2_log_wait_commit");
    thread(14, "D", "jbd2_log_wait_commit");
    thread(15, "S", "hrtimer_nanosleep");
    file(
      "pressure/io",
      "some avg10=42.50 avg60=3.10 avg300=0.50 total=9\nfull avg10=40.00 avg60=2.00 avg300=0.40 total=8\n",
    );
    file("meminfo", "MemTotal: 100 kB\nDirty:             15360 kB\nWriteback:          2048 kB\n");

    expect(await sampleStuckWrite(proc)).toEqual({
      waitingIn: ["D jbd2_log_wait_commit x2", "S hrtimer_nanosleep x1"],
      ioPressure10s: 42.5,
      dirtyKb: 15360,
      writebackKb: 2048,
    });
  });

  it("says what it could not read instead of failing on a machine without these files", async () => {
    expect(await sampleStuckWrite(path.join(proc, "missing"))).toEqual({
      waitingIn: [],
      ioPressure10s: "unknown",
      dirtyKb: "unknown",
      writebackKb: "unknown",
    });
  });
});
