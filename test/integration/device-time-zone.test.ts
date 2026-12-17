import path from "node:path";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ProductionInbox } from "../../apps/agent-service/src/production-inbox.ts";
import { ProductionTimeZoneInbox } from "../../apps/agent-service/src/production-time-zone-inbox.ts";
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

function tellMainConversation(h: Harness) {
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
