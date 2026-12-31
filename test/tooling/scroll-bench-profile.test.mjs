import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const summary = "clients/apple/scripts/sample-summary.py";
const bench = "clients/apple/scripts/scroll-bench.sh";

function summarize(file) {
  const result = spawnSync("python3", ["-I", summary, file], { encoding: "utf8" });
  expect(result.status).toBe(0);
  return result.stdout;
}

describe("scroll bench profile", () => {
  it("counts only the main thread and credits each frame once per stack", () => {
    const text = summarize("test/fixtures/scroll-bench/sample-call-graph.txt");
    expect(text).toContain("SAMPLE_PROFILE main-thread samples=100");
    expect(text).toMatch(/ 60\.0% {2}TranscriptCoordinator\.update\(_:\) {2}\(in Himawari\)/);
    expect(text).toMatch(/ 50\.0% {2}layout {2}\(in SwiftUI\)/);
    expect(text).not.toContain("worker");
  });

  it("lists frames by their own time and leaves out frames that only call others", () => {
    const own = summarize("test/fixtures/scroll-bench/sample-call-graph.txt").split("top self:")[1];
    expect(own).toMatch(/ 50\.0% {2}layout/);
    expect(own).toMatch(/ 40\.0% {2}mach_msg2_trap/);
    expect(own).toMatch(/ 10\.0% {2}TranscriptCoordinator\.update/);
    expect(own).not.toContain("main  (in Himawari)");
  });

  it("samples the app with the system sampler instead of an Instruments trace", () => {
    const script = readFileSync(bench, "utf8");
    expect(script).toContain('/usr/bin/sample "$pid"');
    expect(script).toContain("himawari-scroll-bench.started");
    const app = readFileSync("clients/apple/Sources/HimawariShell/ScrollBench.swift", "utf8");
    expect(app).toContain('"himawari-scroll-bench.started"');
    const measured = app.split("report.cpu.start()").slice(1);
    expect(measured.length).toBeGreaterThan(0);
    for (const afterStart of measured)
      expect(afterStart.split("\n").slice(0, 3).join("\n")).toContain("ScrollBench.markStarted()");
    expect(script).toContain("sample-summary.py");
    expect(script).not.toContain("xctrace");
  });
});
