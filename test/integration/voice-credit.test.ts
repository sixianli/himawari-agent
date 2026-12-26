import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { VoiceCredit, type VoiceSpending } from "@himawari-agent/application";
import { createAgentId, createOwnerId, createThreadId } from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { ManualClock } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";

const ownerId = createOwnerId("owner-voice-credit");
const agentId = createAgentId("agent-voice-credit");
const threadId = createThreadId("thread-voice-credit");
const scope = { ownerId, agentId };
const CREDIT = 30_000_000;
const HOURLY = 3_600_000;
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(copies = 1) {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-voice-credit-"));
  cleanups.push(() => rm(stateRoot, { recursive: true, force: true }));
  await mkdir(path.join(stateRoot, "data"));
  const file = path.join(stateRoot, "data", "product.sqlite");
  await copyMigratedDatabase(file);
  const at = "2026-11-30T23:00:00.000Z";
  const database = openQualifiedDatabase(file);
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(agentId, ownerId);
  database
    .prepare(
      `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
       VALUES (?, ?, ?, 0, 'open', ?, ?)`,
    )
    .run(threadId, ownerId, agentId, at, at);
  database.close();
  const clock = new ManualClock(at);
  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    databasePath: file,
    minimumFreeBytes: 0,
    now: () => clock.now(),
  });
  cleanups.push(() => repository.close());
  const store = repository.voiceCalls();
  const failures: string[] = [];
  let meter: () => Promise<VoiceSpending> = async () => ({ meteredMicros: 0, billedMicros: 0 });
  const asked: string[] = [];
  const credit = new VoiceCredit({
    scope,
    store,
    host: {
      spending: (since) => {
        asked.push(since);
        return meter();
      },
    },
    creditMicros: CREDIT,
    copies,
    clock,
    onMeterFailed: (error) => failures.push(String(error)),
  });
  const ask = (callId: string, askedAt: string) =>
    store.asked({ ...scope, callId, threadId, askedAt });
  const ready = (callId: string, readyAt: string) =>
    store.ready({ ...scope, callId, readyAt, hourlyMicros: HOURLY, idleSeconds: 120 });
  return {
    clock,
    store,
    credit,
    failures,
    asked,
    ask,
    ready,
    metered: (callId: string, meteredMicros: number) =>
      store.metered({ ...scope, callId, meteredMicros }),
    end: (callId: string, endedAt: string) =>
      store.ended({ ...scope, callId, endedAt, reason: "owner" }),
    modalSays: (spending: Partial<VoiceSpending>) => {
      meter = async () => ({ meteredMicros: 0, billedMicros: 0, ...spending });
    },
    modalFails: () => {
      meter = async () => {
        throw new Error("Modal is away");
      };
    },
  };
}

describe("how much of the month's voice credit is left", () => {
  it("[ADR-0365] counts calls Modal has not billed yet, from asking for the card until it goes idle", async () => {
    const s = await setup();
    await s.ask("call-1", "2026-12-01T09:00:00.000Z");
    await s.metered("call-1", 1_000_000);
    await s.ready("call-1", "2026-12-01T09:00:20.000Z");
    await s.end("call-1", "2026-12-01T09:10:00.000Z");
    s.clock.set("2026-12-01T09:10:30.000Z");
    s.modalSays({ meteredMicros: 1_100_000 });
    const usedMicros = 1_000_000 + (12 / 60) * HOURLY;
    expect(await s.credit.state(await s.credit.spending())).toEqual({
      monthStart: "2026-12-01T00:00:00.000Z",
      nextMonthStart: "2027-01-01T00:00:00.000Z",
      usedMicros,
      creditMicros: CREDIT,
      spokenSeconds: 580,
      leftSeconds: Math.floor(((CREDIT - usedMicros) / HOURLY) * 3600) - 120,
      usedUp: false,
    });
    expect(s.asked).toEqual(["2026-12-01T00:00:00.000Z"]);
    s.modalSays({ meteredMicros: 9_000_000 });
    expect((await s.credit.state(await s.credit.spending())).usedMicros).toBe(9_000_000);
  });

  it("[ADR-0393] counts the second graphics card for as long as nobody had answered yet", async () => {
    const s = await setup(2);
    await s.ask("call-1", "2026-12-01T09:00:00.000Z");
    await s.metered("call-1", 0);
    await s.ready("call-1", "2026-12-01T09:00:30.000Z");
    await s.end("call-1", "2026-12-01T09:10:00.000Z");
    await s.ask("call-2", "2026-12-01T10:00:00.000Z");
    await s.end("call-2", "2026-12-01T10:01:00.000Z");
    s.clock.set("2026-12-01T10:30:00.000Z");
    const answeredSeconds = 600 + 30 + 120;
    const hungUpFirstSeconds = 60 + 60 + 120;
    expect((await s.credit.state(null)).usedMicros).toBe(
      (answeredSeconds + hungUpFirstSeconds) * (HOURLY / 3600),
    );
  });

  it("starts from nothing on the first of the month", async () => {
    const s = await setup();
    await s.ask("call-november", "2026-11-30T23:00:00.000Z");
    await s.metered("call-november", CREDIT);
    await s.end("call-november", "2026-11-30T23:30:00.000Z");
    expect((await s.credit.state(null)).usedUp).toBe(true);
    s.clock.set("2026-12-01T00:00:00.000Z");
    expect(await s.credit.state(null)).toMatchObject({
      usedMicros: 0,
      spokenSeconds: 0,
      leftSeconds: null,
      usedUp: false,
    });
  });

  it("is used up as soon as Modal bills any money, and while a running call eats the rest", async () => {
    const s = await setup();
    s.modalSays({ billedMicros: 1 });
    expect(await s.credit.state(await s.credit.spending())).toMatchObject({
      leftSeconds: 0,
      usedUp: true,
    });
    s.clock.set("2026-12-02T00:00:00.000Z");
    await s.ask("call-1", "2026-12-02T00:00:00.000Z");
    await s.metered("call-1", CREDIT - HOURLY);
    await s.ready("call-1", "2026-12-02T00:00:10.000Z");
    expect(await s.credit.state(null)).toMatchObject({ usedUp: false });
    s.clock.set("2026-12-02T00:58:00.000Z");
    expect(await s.credit.state(null)).toMatchObject({ usedUp: true });
  });

  it("keeps counting from its own notes when Modal cannot be asked", async () => {
    const s = await setup();
    s.modalFails();
    await s.ask("call-1", "2026-11-30T23:00:00.000Z");
    await s.metered("call-1", 2_000_000);
    const spending = await s.credit.spending();
    expect(spending).toBeNull();
    expect(s.failures).toEqual(["Error: Modal is away"]);
    expect((await s.credit.state(spending)).usedMicros).toBe(2_000_000);
  });

  it("closes calls a restart cut off, and never reopens or rewrites an ended call", async () => {
    const s = await setup();
    expect(await s.ask("call-1", "2026-11-30T23:00:00.000Z")).toEqual({
      fresh: true,
      endReason: null,
    });
    expect(await s.ask("call-1", "2026-11-30T23:00:05.000Z")).toEqual({
      fresh: false,
      endReason: null,
    });
    await s.ask("call-2", "2026-11-30T23:01:00.000Z");
    await s.end("call-2", "2026-11-30T23:02:00.000Z");
    const endedAt = "2026-11-30T23:05:00.000Z";
    expect(await s.store.endLeftOver({ ...scope, endedAt })).toBe(1);
    await s.end("call-1", "2026-11-30T23:09:00.000Z");
    expect(await s.ask("call-1", "2026-11-30T23:10:00.000Z")).toEqual({
      fresh: false,
      endReason: "restarted",
    });
    expect(await s.store.since({ ...scope, at: "2026-11-01T00:00:00.000Z" })).toMatchObject([
      { callId: "call-1", endedAt, endReason: "restarted" },
      { callId: "call-2", endedAt: "2026-11-30T23:02:00.000Z", endReason: "owner" },
    ]);
    await expect(s.end("call-3", endedAt)).rejects.toThrow("Voice call is missing");
  });
});
