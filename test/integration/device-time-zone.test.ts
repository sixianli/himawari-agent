import path from "node:path";
import {
  DurableMemoryService,
  OwnerTimeZoneBook,
  type OwnerTimeZoneChange,
} from "@himawari-agent/application";
import { type Embedder, HybridMemoryProvider } from "@himawari-agent/memory-engine";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ProductionInbox } from "../../apps/agent-service/src/production-inbox.ts";
import {
  ProductionReminderTools,
  ProductionReminderWriter,
} from "../../apps/agent-service/src/production-reminder-writer.ts";
import {
  followOwnerTimeZone,
  ProductionTimeZoneInbox,
} from "../../apps/agent-service/src/production-time-zone-inbox.ts";
import {
  agentId,
  type Harness,
  harness,
  ownerId,
  type PairedClient,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  send,
  signedRequest,
} from "../fixtures/device-api-harness.ts";

afterEach(removeDeviceHarnessDirectories);

function report(h: Harness, client: PairedClient, body: unknown) {
  return send(
    h,
    signedRequest(h, client, {
      method: "POST",
      path: "/api/device/v1/time-zone",
      body: JSON.stringify(body),
    }),
  );
}

const embedder: Embedder = {
  model: "fixture-embedding",
  dimensions: 2,
  async embedQuery() {
    return new Float32Array([1, 0]);
  },
  async embedDocument() {
    return new Float32Array([1, 0]);
  },
};

function reminderWriter(h: Harness) {
  const memory = new DurableMemoryService({
    state: h.repository.productMemoryState(),
    jobs: h.repository.memoryProjectionJobs(),
    provider: new HybridMemoryProvider({
      index: h.repository.memoryIndex(),
      embedder,
      embeddableClassifications: ["public", "private", "sensitive"],
      minimumSimilarity: 0.45,
      now: () => h.clock.now(),
    }),
    content: {
      readText: async (ref: string) => {
        const text = await h.readText(ref);
        if (text === undefined) throw new Error("MEMORY_PAYLOAD_MISSING");
        return text;
      },
    },
    workerId: "time-zone-reminder-worker",
    now: () => h.clock.now(),
  });
  return new ProductionReminderWriter({
    configuration: { ownerId, agentId },
    memory,
    state: h.repository.productMemoryState(),
    book: h.repository.memoryBook(),
    reminders: h.repository.memoryReminders(),
    payloads: h.repository.payloadStore(ownerId, agentId),
    protector: h.protector,
    clock: h.clock,
    timeZone: h.timeZone,
  });
}

function tellMainConversation(h: Harness, reminders?: ProductionReminderWriter) {
  const failures: unknown[] = [];
  const inbox = new ProductionInbox({
    scope: { ownerId, agentId },
    store: h.repository.inbox(),
    payloads: h.repository.payloadStore(ownerId, agentId),
    protector: h.protector,
    clock: { now: () => h.clock.now() },
  });
  const timeZoneInbox = new ProductionTimeZoneInbox({
    timeZone: h.timeZone,
    deviceName: async (deviceId) => (await h.repository.pairedDevices().readDevice(deviceId))?.name,
    ...(reminders ? { reminders: (windowMs: number) => reminders.list(windowMs) } : {}),
    onFailure: (error) => failures.push(error),
  });
  timeZoneInbox.registerSource(inbox.sources);
  timeZoneInbox.attach(inbox);
  return {
    failures,
    summaries: async () => {
      const handle = openQualifiedDatabase(path.join(h.stateRoot, "product.sqlite"));
      const refs = handle
        .prepare(
          `SELECT summary_ref AS ref FROM inbox_events
           WHERE source_kind = 'time_zone_changed' ORDER BY created_at, rowid`,
        )
        .all() as { ref: string }[];
      handle.close();
      return Promise.all(refs.map(({ ref }) => h.readText(ref)));
    },
  };
}

describe("[ADR 0335] the owner's time zone follows the device in their hand", () => {
  it("moves the owner to the zone of the device used most recently and keeps past days in the old zone", async () => {
    const h = await harness();
    const moves: { from: string | null; to: string; deviceId: string | null }[] = [];
    h.timeZone.onMove((move) => moves.push(move));
    const told = tellMainConversation(h);
    const iphone = await pairAndConfirm(h, "Andy 的 iPhone", "iphone");
    const mac = await pairAndConfirm(h, "家里的 Mac", "mac");
    const beforeTrip = h.clock.now();
    h.clock.advance(60_000);

    const landed = await report(h, iphone, {
      timeZone: "Europe/London",
      usedAt: h.clock.now(),
    });
    expect(landed.statusCode, landed.body).toBe(200);
    expect(landed.json()).toEqual({ timeZone: "Europe/London" });
    expect(h.timeZone.current()).toBe("Europe/London");
    expect(h.timeZone.at(beforeTrip)).toBe("Asia/Tokyo");
    expect(moves).toEqual([
      expect.objectContaining({
        from: "Asia/Tokyo",
        to: "Europe/London",
        deviceId: iphone.deviceId,
      }),
    ]);

    const homeMacInBackground = await report(h, mac, {
      timeZone: "Asia/Tokyo",
      usedAt: beforeTrip,
    });
    expect(homeMacInBackground.statusCode, homeMacInBackground.body).toBe(200);
    expect(homeMacInBackground.json()).toEqual({ timeZone: "Europe/London" });
    expect(moves).toHaveLength(1);

    h.clock.advance(60_000);
    const backHome = await report(h, mac, { timeZone: "Asia/Tokyo", usedAt: h.clock.now() });
    expect(backHome.json()).toEqual({ timeZone: "Asia/Tokyo" });
    expect(moves.map((move) => move.to)).toEqual(["Europe/London", "Asia/Tokyo"]);
    await expect.poll(() => told.summaries().then((all) => all.length)).toBe(2);
    expect(told.failures).toEqual([]);
    const [toLondon, toTokyo] = await told.summaries();
    expect(toLondon).toContain("从 Asia/Tokyo 变成 Europe/London（Andy 的 iPhone，当地时间 ");
    expect(toLondon).toContain("+00:00");
    expect(toTokyo).toContain("从 Europe/London 变成 Asia/Tokyo（家里的 Mac，当地时间 ");
    expect(toTokyo).toContain("+09:00");
  });

  it("[I-261226-1m67][reverse] learning the zone for the first time is not a move, so Himawari is not woken up", async () => {
    const h = await harness();
    const changes: OwnerTimeZoneChange[] = [];
    const book = await OwnerTimeZoneBook.open({
      store: {
        changes: async () => [],
        report: async ({ timeZone, deviceId, usedAt }) => {
          const previous = changes.at(-1) ?? null;
          const change = { timeZone, deviceId, effectiveFrom: usedAt } as OwnerTimeZoneChange;
          changes.push(change);
          return { change, previous };
        },
      },
      scope: { ownerId, agentId },
    });
    const told = tellMainConversation({ ...h, timeZone: book });
    const reported = (timeZone: string) => {
      h.clock.advance(60_000);
      const at = h.clock.now();
      return book.report({ deviceId: "first-phone", timeZone, usedAt: at, reportedAt: at });
    };
    await reported("Asia/Tokyo");
    expect(book.current()).toBe("Asia/Tokyo");
    await reported("Europe/London");
    await expect.poll(() => told.summaries().then((all) => all.length)).toBeGreaterThan(0);
    const summaries = await told.summaries();
    expect(told.failures).toEqual([]);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toContain("从 Asia/Tokyo 变成 Europe/London");
  });

  it("[ADR-0392] remembers the screen of the device used last, for the shape of the pages in the browser", async () => {
    const h = await harness();
    const iphone = await pairAndConfirm(h, "Andy 的 iPhone", "iphone");
    const mac = await pairAndConfirm(h, "家里的 Mac", "mac");
    const phone = { width: 402, height: 720, scale: 3, mobile: true };
    const desk = { width: 1280, height: 800, scale: 2, mobile: false };
    const before = h.clock.now();
    h.clock.advance(60_000);
    const zone = { timeZone: "Asia/Tokyo" };

    await report(h, iphone, { ...zone, usedAt: h.clock.now(), screen: phone });
    expect(h.screens.current()).toEqual(phone);
    await report(h, mac, { ...zone, usedAt: before, screen: desk });
    expect(h.screens.current()).toEqual(phone);
    h.clock.advance(60_000);
    await report(h, mac, { ...zone, usedAt: h.clock.now(), screen: desk });
    expect(h.screens.current()).toEqual(desk);

    for (const screen of [
      null,
      { ...phone, width: 0 },
      { ...phone, scale: 9 },
      { ...phone, name: "x" },
    ])
      expect((await report(h, iphone, { ...zone, usedAt: h.clock.now(), screen })).statusCode).toBe(
        400,
      );
    expect(h.screens.current()).toEqual(desk);
  });

  it("rejects a zone the server does not know and extra fields without moving the owner", async () => {
    const h = await harness();
    const iphone = await pairAndConfirm(h, "Andy 的 iPhone", "iphone");
    for (const body of [
      { timeZone: "Mars/Olympus", usedAt: h.clock.now() },
      { timeZone: "Europe/London", usedAt: "yesterday" },
      { timeZone: "Europe/London", usedAt: h.clock.now(), offset: 0 },
    ]) {
      const rejected = await report(h, iphone, body);
      expect(rejected.statusCode, JSON.stringify(body)).toBe(400);
    }
    expect(h.timeZone.current()).toBe("Asia/Tokyo");
  });
});

describe("[ADR 0335] reminders follow the owner unless they belong to a place", () => {
  it("keeps a floating reminder at the same local hour after a move and leaves pinned and older ones where they were", async () => {
    const h = await harness();
    const iphone = await pairAndConfirm(h, "Andy 的 iPhone", "iphone");
    const writer = reminderWriter(h);
    const failures: unknown[] = [];
    const follow = followOwnerTimeZone(h.timeZone, [() => writer.followOwnerTimeZone()], (error) =>
      failures.push(error),
    );
    const told = tellMainConversation(h, writer);
    const wakeUp = await writer.create({
      createdBy: "owner",
      title: null,
      key: "wake-up",
      text: "起床",
      due: "2026-11-14T08:00",
      repeat: "none",
    });
    const meeting = await writer.create({
      createdBy: "owner",
      title: null,
      key: "tokyo-meeting",
      text: "和东京团队开会",
      due: "2026-11-14T15:00",
      repeat: "none",
      pinnedTimeZone: "Asia/Tokyo",
    });
    expect(wakeUp).toMatchObject({
      dueAt: "2026-11-13T23:00:00.000Z",
      floating: true,
      timeZone: "Asia/Tokyo",
    });
    expect(meeting).toMatchObject({
      dueAt: "2026-11-14T06:00:00.000Z",
      floating: false,
      timeZone: "Asia/Tokyo",
    });
    const older = await writer.create({
      createdBy: "owner",
      title: null,
      key: "older",
      text: "交房租",
      due: "2026-11-15T10:00",
      repeat: "none",
    });
    const handle = openQualifiedDatabase(path.join(h.stateRoot, "product.sqlite"));
    handle
      .prepare("UPDATE memory_reminders SET floating = 0, time_zone = NULL WHERE id = ?")
      .run(older.reminderId);
    handle.close();

    h.clock.advance(60_000);
    const landed = await report(h, iphone, { timeZone: "Europe/London", usedAt: h.clock.now() });
    expect(landed.statusCode, landed.body).toBe(200);
    await follow();
    expect(failures).toEqual([]);
    const reminders = h.repository.memoryReminders();
    expect(await reminders.read(wakeUp.reminderId)).toMatchObject({
      dueAt: "2026-11-14T08:00:00.000Z",
      remindAt: "2026-11-14T08:00:00.000Z",
      timeZone: "Europe/London",
    });
    expect(await reminders.read(meeting.reminderId)).toMatchObject({
      dueAt: "2026-11-14T06:00:00.000Z",
      timeZone: "Asia/Tokyo",
    });
    expect(await reminders.read(older.reminderId)).toMatchObject({
      dueAt: "2026-11-15T01:00:00.000Z",
      floating: false,
      timeZone: null,
    });

    await expect.poll(() => told.summaries().then((all) => all.length)).toBe(1);
    const [event] = await told.summaries();
    expect(event).toContain(
      "和东京团队开会：2026-11-14T15:00:00+09:00（Asia/Tokyo）（用户这边 2026-11-14T06:00:00+00:00）",
    );
    expect(event).toContain(
      "交房租：2026-11-15T10:00:00+09:00（Asia/Tokyo）（用户这边 2026-11-15T01:00:00+00:00）",
    );
    expect(event).not.toContain("起床");

    h.clock.advance(60_000);
    await report(h, iphone, { timeZone: "Asia/Tokyo", usedAt: h.clock.now() });
    await follow();
    expect(await reminders.read(wakeUp.reminderId)).toMatchObject({
      dueAt: "2026-11-13T23:00:00.000Z",
      timeZone: "Asia/Tokyo",
    });
    await expect.poll(() => told.summaries().then((all) => all.length)).toBe(2);
  });

  it("lets the model pin a reminder to a real zone and refuses a made-up one", async () => {
    const h = await harness();
    const writer = reminderWriter(h);
    const tools = new ProductionReminderTools({
      writer,
      timeZone: h.timeZone,
      runSources: h.repository.runExecutionSource(ownerId, agentId),
    });
    const call = (toolCallId: string, args: Record<string, unknown>) =>
      tools.run({
        runId: "run-time-zone-reminder",
        toolCallId,
        capabilityRef: "reminder.set",
        arguments: args,
        dataClassification: "private",
        context: { threadId: null },
      } as never);
    expect(
      await call("call-flight", {
        text: "航班从希思罗起飞",
        due: "2026-11-20T18:40",
        timeZone: "Europe/London",
      }),
    ).toMatchObject({
      created: true,
      due: "2026-11-21 03:40（Asia/Tokyo）",
      timeZone: "Europe/London",
      dueThere: "2026-11-20 18:40（Europe/London）",
    });
    await expect(
      call("call-mars", { text: "火星日出", due: "2026-11-20T06:00", timeZone: "Mars/Olympus" }),
    ).rejects.toMatchObject({ code: "REMINDER_INPUT_INVALID" });
  });
});
