import { describe, expect, it } from "vitest";
import {
  type ModelEgressContext,
  SensitiveInterceptionRecorder,
  type SensitiveInterceptionRecordInput,
  type SensitiveInterceptionStorePort,
} from "../src/index.js";

const context = {
  ownerId: "owner-1",
  agentId: "agent-1",
  threadId: "thread-1",
  source: "chat",
  purpose: "chat",
} as unknown as ModelEgressContext;

const sighting = (fingerprint: string) =>
  Object.freeze({
    part: "owner_message" as const,
    category: "password" as const,
    ruleId: "password-keyword" as const,
    fingerprint,
  });

function store(fail = false, saved: readonly string[] = []) {
  const reads: unknown[] = [];
  const writes: SensitiveInterceptionRecordInput[] = [];
  const port: SensitiveInterceptionStorePort = {
    record: async (input) => {
      if (fail) throw new Error("database unavailable");
      writes.push(input);
      return { recorded: input.observations.length, skipped: 0 };
    },
    list: async () => ({ items: [], next: null }),
    summarize: async () => ({ masked: 0, withheld: 0, not_saved: 0 }),
    passwordFingerprints: async (input) => {
      reads.push(input);
      if (fail) throw new Error("database unavailable");
      return saved;
    },
    clear: async () => ({ cleared: 0 }),
    threadOfRun: async () => null,
  };
  return { writes, reads, port };
}

const now = () => "2026-12-24T01:00:00.000Z";

describe("passwords seen earlier", () => {
  const saved = "a".repeat(32);
  const fresh = "b".repeat(32);

  it("reads the saved ones once and adds each new password at once, before it is written", async () => {
    const { reads, port } = store(false, [saved]);
    const recorder = new SensitiveInterceptionRecorder({ store: port, now });
    const seen = await recorder.passwordsSeen(context);
    expect([...seen]).toEqual([saved]);
    recorder.reportEgress(context, [sighting(fresh)]);
    expect([...(await recorder.passwordsSeen(context))]).toEqual([saved, fresh]);
    expect(reads).toEqual([{ ownerId: "owner-1", agentId: "agent-1" }]);
    await recorder.flush();
  });

  it("does not add a one-time code, which is only good for minutes", async () => {
    const { port } = store();
    const recorder = new SensitiveInterceptionRecorder({ store: port, now });
    recorder.reportEgress(context, [{ ...sighting(fresh), category: "verification-code" }]);
    expect((await recorder.passwordsSeen(context)).size).toBe(0);
    await recorder.flush();
  });

  it("keeps each agent's passwords apart", async () => {
    const { port } = store();
    const recorder = new SensitiveInterceptionRecorder({ store: port, now });
    recorder.reportEgress(context, [sighting(fresh)]);
    const other = { ...context, agentId: "agent-2" } as unknown as ModelEgressContext;
    expect((await recorder.passwordsSeen(other)).size).toBe(0);
    expect((await recorder.passwordsSeen(context)).size).toBe(1);
    await recorder.flush();
  });

  it("fails when the saved ones cannot be read, and reads them again the next time", async () => {
    const { reads, port } = store(true);
    const recorder = new SensitiveInterceptionRecorder({ store: port, now });
    await expect(recorder.passwordsSeen(context)).rejects.toThrow("database unavailable");
    await expect(recorder.passwordsSeen(context)).rejects.toThrow("database unavailable");
    expect(reads).toHaveLength(2);
  });
});

describe("sensitive interception recorder", () => {
  it("returns at once and writes each owner and agent's sightings together on flush", async () => {
    const { writes, port } = store();
    const times = ["2026-11-05T01:00:00.000Z", "2026-11-05T01:00:00.100Z"];
    const recorder = new SensitiveInterceptionRecorder({
      store: port,
      now: () => times.shift() ?? "",
    });
    recorder.reportEgress(context, [sighting("a".repeat(32))]);
    recorder.reportEgress(context, [sighting("a".repeat(32)), sighting("b".repeat(32))]);
    expect(writes).toEqual([]);
    await recorder.flush();
    expect(writes).toHaveLength(1);
    expect(writes[0]?.now).toBe("2026-11-05T01:00:00.100Z");
    expect(writes[0]?.observations).toEqual([
      expect.objectContaining({ fingerprint: "a".repeat(32), outcome: "masked", occurrences: 1 }),
      expect.objectContaining({ fingerprint: "a".repeat(32) }),
      expect.objectContaining({
        fingerprint: "b".repeat(32),
        threadId: "thread-1",
        source: "chat",
      }),
    ]);
  });

  it("keeps the withheld outcome of a request that was not sent", async () => {
    const { writes, port } = store();
    const recorder = new SensitiveInterceptionRecorder({
      store: port,
      now: () => "2026-11-07T01:00:00.000Z",
    });
    recorder.reportEgress(context, [{ ...sighting("c".repeat(32)), outcome: "withheld" }]);
    await recorder.flush();
    expect(writes[0]?.observations).toEqual([
      expect.objectContaining({ fingerprint: "c".repeat(32), outcome: "withheld" }),
    ]);
  });

  it("drops the oldest sightings beyond the queue limit and says how many", async () => {
    const { writes, port } = store();
    const dropped: number[] = [];
    const recorder = new SensitiveInterceptionRecorder({
      store: port,
      now: () => "2026-11-05T01:00:00.000Z",
      queueLimit: 2,
      onDropped: (count) => dropped.push(count),
    });
    recorder.reportEgress(
      context,
      ["1", "2", "3"].map((digit) => sighting(digit.repeat(16))),
    );
    await recorder.flush();
    expect(dropped).toEqual([1]);
    expect(recorder.dropped).toBe(1);
    expect(writes[0]?.observations.map(({ fingerprint }) => fingerprint[0])).toEqual(["2", "3"]);
  });

  it("still writes on its own when the overflow listener fails", async () => {
    const { writes, port } = store();
    const recorder = new SensitiveInterceptionRecorder({
      store: port,
      now: () => "2026-11-05T01:00:00.000Z",
      queueLimit: 1,
      onDropped: () => {
        throw new Error("log failed");
      },
    });
    recorder.reportEgress(context, [sighting("a".repeat(32)), sighting("b".repeat(32))]);
    await expect.poll(() => writes.length, { timeout: 2000 }).toBe(1);
    expect(writes[0]?.observations.map(({ fingerprint }) => fingerprint[0])).toEqual(["b"]);
  });

  it("never throws to the caller when the clock, the database or the failure listener fails", async () => {
    const failures: unknown[] = [];
    const broken = new SensitiveInterceptionRecorder({
      store: store(true).port,
      now: () => "2026-11-05T01:00:00.000Z",
      onWriteFailed: (error) => {
        failures.push(error);
        throw new Error("listener failed");
      },
    });
    expect(() => broken.reportEgress(context, [sighting("a".repeat(32))])).not.toThrow();
    await expect(broken.flush()).resolves.toBeUndefined();
    expect(failures).toHaveLength(1);
    const noClock = new SensitiveInterceptionRecorder({
      store: store().port,
      now: () => {
        throw new Error("clock failed");
      },
    });
    expect(() => noClock.reportEgress(context, [sighting("a".repeat(32))])).not.toThrow();
  });
});
