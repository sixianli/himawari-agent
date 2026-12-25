import { describe, expect, it } from "vitest";
import { PiToolProgressGuard } from "../src/pi-tool-progress-guard.js";

describe("provider-independent tool progress guard", () => {
  it("recognizes reordered JSON arguments without retaining tool data", () => {
    const guard = new PiToolProgressGuard();
    for (let i = 0; i < 3; i++)
      guard.observe("read", { path: "private-file", offset: 1 }, "private output", false);
    expect(guard.blocked).toBe(false);
    expect(guard.refuses("read", { path: "private-file", offset: 1 })).toBe(false);
    guard.observe("read", { offset: 1, path: "private-file" }, "private output", false);
    expect(guard.blocked).toBe(false);
    expect(guard.refuses("read", { path: "private-file", offset: 1 })).toBe(true);
    expect(JSON.stringify(guard.snapshot())).not.toContain("private");
  });
  it.each([2, 4])("detects a rotating %i-call loop despite changing output", (count) => {
    const guard = new PiToolProgressGuard();
    const limit = count === 2 ? 12 : 16;
    for (let i = 0; i < limit - 1; i++)
      guard.observe(`tool-${i % count}`, { path: "same" }, `timestamp-${i}`, false);
    expect(guard.blocked).toBe(false);
    expect(guard.refuses("tool-0", { path: "same" })).toBe(false);
    guard.observe(`tool-${(limit - 1) % count}`, { path: "same" }, "last timestamp", false);
    expect(guard.blocked).toBe(false);
    expect(guard.refuses("tool-0", { path: "same" })).toBe(true);
    expect(guard.refuses("tool-1", { path: "same" })).toBe(true);
    expect(guard.refuses("tool-0", { path: "another" })).toBe(false);
  });
  it("allows a batch that makes progress and starts new Runs with fresh state", () => {
    const guard = new PiToolProgressGuard();
    for (let i = 0; i < 100; i++)
      guard.observe("read", { path: `file-${i}` }, "same content", false);
    expect(guard.blocked).toBe(false);
    expect(guard.snapshot().recent).toHaveLength(16);
    const fresh = new PiToolProgressGuard();
    fresh.observe("read", { path: "file-99" }, "same content", false);
    expect(fresh.blocked).toBe(false);
  });
  it("restores approval state without sharing mutable arrays", () => {
    const guard = new PiToolProgressGuard();
    for (let i = 0; i < 3; i++) guard.observe("read", {}, "same", false);
    const saved = guard.snapshot();
    const resumed = new PiToolProgressGuard(saved);
    resumed.observe("read", {}, "same", false);
    expect(resumed.refuses("read", {})).toBe(true);
    expect(guard.refuses("read", {})).toBe(false);
    expect(saved.recent).toHaveLength(3);
    expect(() => new PiToolProgressGuard({ ...saved, recent: ["untrusted"] })).toThrow(
      "PI_TOOL_PROGRESS_STATE_INVALID",
    );
  });
});

it("bounds file conflicts across changing content, intervening reads, and approval restoration", () => {
  let guard = new PiToolProgressGuard();
  const conflict = (i: number) => {
    guard.observe("write", { path: "note", content: i }, "conflict", true, "FILE_VERSION_CONFLICT");
    const asked = guard.takeDetour();
    guard.observe("read", { path: "note", offset: i }, `latest ${i}`, false);
    guard = new PiToolProgressGuard(guard.snapshot());
    return asked;
  };
  expect([0, 1, 2, 3].map(conflict)).toEqual([false, false, false, true]);
  expect(guard.blocked).toBe(false);
  expect([4, 5, 6].map(conflict)).toEqual([false, false, false]);
  expect(guard.blocked).toBe(false);
  conflict(7);
  expect(guard.blocked).toBe(true);
});

it("[ADR-0257] stops after the configured refusals in a row or in total, and keeps the count across approval restoration", () => {
  const limits = { consecutive: 3, total: 5 };
  let guard = new PiToolProgressGuard(undefined, limits);
  for (let i = 0; i < 2; i++)
    guard.observe(
      "reminder_create",
      { text: `a${i}` },
      "refused",
      true,
      "action_rule_refused",
      true,
    );
  guard = new PiToolProgressGuard(guard.snapshot(), limits);
  expect(guard.blocked).toBe(false);
  guard.observe("reminder_create", { text: "a2" }, "refused", true, "action_rule_refused", true);
  expect(guard.blocked).toBe(true);

  const total = new PiToolProgressGuard(undefined, limits);
  for (let i = 0; i < 4; i++) {
    total.observe("memory_create", { text: `r${i}` }, "refused", true, undefined, true);
    total.observe("read", { path: `file-${i}` }, `content ${i}`, false);
  }
  expect(total.blocked).toBe(false);
  total.observe("memory_create", { text: "r4" }, "refused", true, undefined, true);
  expect(total.blocked).toBe(true);

  const untouched = new PiToolProgressGuard(undefined, limits);
  for (let i = 0; i < 10; i++)
    untouched.observe("read", { path: `file-${i}` }, "failed", true, "FILE_NOT_FOUND");
  expect(untouched.blocked).toBe(false);
  expect(() => new PiToolProgressGuard(undefined, { consecutive: 0, total: 5 })).toThrow(
    "PI_TOOL_REFUSAL_LIMITS_INVALID",
  );
  expect(() => new PiToolProgressGuard({ ...untouched.snapshot(), refusals: -1 }, limits)).toThrow(
    "PI_TOOL_PROGRESS_STATE_INVALID",
  );
});

describe("[ADR-0400] closing only the path that leads nowhere", () => {
  const sameFailure = (guard: PiToolProgressGuard, times: number, path = "stuck") => {
    for (let i = 0; i < times; i++) guard.observe("open", { path }, "captcha", true);
  };

  it("asks for another way once, and stops only when the other ways lead nowhere too", () => {
    const guard = new PiToolProgressGuard();
    sameFailure(guard, 4);
    expect(guard.takeDetour()).toBe(true);
    expect(guard.takeDetour()).toBe(false);
    expect(guard.refuses("open", { path: "elsewhere" })).toBe(false);
    sameFailure(guard, 3, "elsewhere");
    expect(guard.blocked).toBe(false);
    sameFailure(guard, 1, "elsewhere");
    expect(guard.blocked).toBe(true);
    expect(guard.takeDetour()).toBe(false);
  });

  it("keeps going when another way brought something new, and closes the next dead end by itself", () => {
    const guard = new PiToolProgressGuard();
    sameFailure(guard, 4);
    guard.takeDetour();
    guard.observe("search", { query: "news" }, "three results", false);
    sameFailure(guard, 4, "elsewhere");
    expect(guard.blocked).toBe(false);
    expect(guard.takeDetour()).toBe(true);
    expect(guard.refuses("open", { path: "elsewhere" })).toBe(true);
  });

  it("lets the closed step be tried once more after something changed, and closes it again at the same result", () => {
    const guard = new PiToolProgressGuard();
    for (let i = 0; i < 4; i++) guard.observe("bash", { command: "test" }, "1 failed", true);
    guard.takeDetour();
    expect(guard.refuses("bash", { command: "test" })).toBe(true);
    guard.observe("edit", { path: "game" }, "changed", false);
    expect(guard.refuses("bash", { command: "test" })).toBe(false);
    guard.observe("bash", { command: "test" }, "1 failed", true);
    expect(guard.takeDetour()).toBe(true);
    expect(guard.blocked).toBe(false);
    expect(guard.refuses("bash", { command: "test" })).toBe(true);
    guard.observe("edit", { path: "game", again: true }, "changed", false);
    guard.observe("bash", { command: "test" }, "all passed", false);
    expect(guard.takeDetour()).toBe(false);
    expect(guard.refuses("bash", { command: "test" })).toBe(false);
  });

  it("stops when the model keeps asking for the closed step instead of another way", () => {
    let guard = new PiToolProgressGuard();
    sameFailure(guard, 4);
    guard.takeDetour();
    for (let i = 0; i < 3; i++) expect(guard.refuses("open", { path: "stuck" })).toBe(true);
    guard = new PiToolProgressGuard(guard.snapshot());
    expect(guard.blocked).toBe(false);
    expect(guard.refuses("open", { path: "stuck" })).toBe(true);
    expect(guard.blocked).toBe(true);
  });

  it("does not stop because of the same step still running when the path was closed", () => {
    const guard = new PiToolProgressGuard();
    sameFailure(guard, 9);
    expect(guard.blocked).toBe(false);
    expect(guard.takeDetour()).toBe(true);
    expect(guard.refuses("open", { path: "stuck" })).toBe(true);
  });

  it("does not take repeating an old answer or another failure for something new", () => {
    const guard = new PiToolProgressGuard();
    guard.observe("read", { path: "note" }, "old", false);
    sameFailure(guard, 4);
    guard.takeDetour();
    guard.observe("read", { path: "note" }, "old", false);
    guard.observe("open", { path: "third" }, "refused", true);
    sameFailure(guard, 4, "elsewhere");
    expect(guard.blocked).toBe(true);
  });

  it("restores the closed steps after a wait and rejects a damaged record", () => {
    const guard = new PiToolProgressGuard();
    sameFailure(guard, 4);
    const saved = guard.snapshot();
    const resumed = new PiToolProgressGuard(saved);
    expect(resumed.refuses("open", { path: "stuck" })).toBe(true);
    sameFailure(resumed, 4, "elsewhere");
    expect(resumed.blocked).toBe(true);
    const { deadEnds, ...damaged } = saved;
    expect(deadEnds).toHaveLength(1);
    expect(
      () => new PiToolProgressGuard({ ...damaged, deadEnds: [{ call: "x", result: "y" }] }),
    ).toThrow("PI_TOOL_PROGRESS_STATE_INVALID");
  });
});
