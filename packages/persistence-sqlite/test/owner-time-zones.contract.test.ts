import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";

const OWNER = "owner-time-zones";
const AGENT = "agent-time-zones";
const NOW = "2026-12-15T00:00:00.000Z";
const PHONE = "dev_phone00000000000000000";
const MAC = "dev_mac0000000000000000000";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function store() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-time-zones-"));
  directories.push(directory);
  const databasePath = path.join(directory, "product.sqlite");
  const database = openQualifiedDatabase(databasePath);
  applyMigrations(database, await loadBundledMigrations());
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT, OWNER);
  database.close();
  const repository = await SqliteProductStateRepository.open({
    stateRoot: directory,
    databasePath,
    minimumFreeBytes: 0,
    now: () => NOW,
  });
  return { repository, databasePath };
}

const scope = { ownerId: createOwnerId(OWNER), agentId: createAgentId(AGENT) };

async function signIn(
  repository: SqliteProductStateRepository,
  id: string,
  kind: "iphone" | "mac",
  first: boolean,
) {
  const suffix = id.slice(4, 10);
  const result = await repository.pairedDevices().signInDevice({
    ...scope,
    now: NOW,
    passkey: first
      ? {
          kind: "created",
          setupCodeHash: "a".repeat(64),
          credentialId: "credential-owner-time-zone",
          publicKey: "public-key-owner-time-zone",
          signCount: 0,
          transports: [],
          backedUp: true,
        }
      : { kind: "used", credentialId: "credential-owner-time-zone", signCount: 1, backedUp: true },
    device: {
      id,
      kind,
      name: kind,
      releaseChannel: "direct",
      devicePublicKey: `device-${suffix}`,
      confirmPublicKey: `confirm-${suffix}`,
      webDeviceId: `web-device-${suffix}`,
      webSessionId: `web-session-${suffix}`,
      webAuthenticationRef: `sha256:${(first ? "b" : "c").repeat(64)}`,
    },
  });
  expect(result.kind).toBe("signed_in");
}

describe("[ADR 0335] the owner's time zone follows the device used last", () => {
  it("starts at the first report, switches only to the most recently used device and never rewrites history", async () => {
    const { repository, databasePath } = await store();
    const zones = repository.ownerTimeZones();
    try {
      await signIn(repository, PHONE, "iphone", true);
      await signIn(repository, MAC, "mac", false);
      expect(await zones.changes(scope)).toEqual([]);
      const first = await zones.report({
        ...scope,
        deviceId: MAC,
        timeZone: "Asia/Tokyo",
        usedAt: "2026-12-15T00:30:00.000Z",
        reportedAt: "2026-12-15T00:30:01.000Z",
      });
      expect(first.previous).toBeNull();
      expect(first.change).toMatchObject({
        sequence: 1,
        timeZone: "Asia/Tokyo",
        effectiveFrom: "2026-12-15T00:30:00.000Z",
        deviceId: MAC,
      });

      const same = await zones.report({
        ...scope,
        deviceId: MAC,
        timeZone: "Asia/Tokyo",
        usedAt: "2026-12-15T01:00:00.000Z",
        reportedAt: "2026-12-15T01:00:01.000Z",
      });
      expect(same.change).toBeNull();

      const moved = await zones.report({
        ...scope,
        deviceId: PHONE,
        timeZone: "Europe/London",
        usedAt: "2026-12-15T10:00:00.000Z",
        reportedAt: "2026-12-15T10:00:02.000Z",
      });
      expect(moved.previous?.timeZone).toBe("Asia/Tokyo");
      expect(moved.change).toMatchObject({
        sequence: 2,
        timeZone: "Europe/London",
        effectiveFrom: "2026-12-15T10:00:00.000Z",
        deviceId: PHONE,
      });

      const homeMacInBackground = await zones.report({
        ...scope,
        deviceId: MAC,
        timeZone: "Asia/Tokyo",
        usedAt: "2026-12-15T01:00:00.000Z",
        reportedAt: "2026-12-15T11:00:00.000Z",
      });
      expect(homeMacInBackground.change).toBeNull();

      const futureClaim = await zones.report({
        ...scope,
        deviceId: PHONE,
        timeZone: "Europe/London",
        usedAt: "2027-01-01T00:00:00.000Z",
        reportedAt: "2026-12-15T12:00:00.000Z",
      });
      expect(futureClaim.change).toBeNull();

      const macUsedLater = await zones.report({
        ...scope,
        deviceId: MAC,
        timeZone: "Asia/Tokyo",
        usedAt: "2026-12-15T12:30:00.000Z",
        reportedAt: "2026-12-15T12:30:00.000Z",
      });
      expect(macUsedLater.change).toMatchObject({ sequence: 3, timeZone: "Asia/Tokyo" });

      const staleFromSameMac = await zones.report({
        ...scope,
        deviceId: MAC,
        timeZone: "Europe/London",
        usedAt: "2026-12-15T12:00:00.000Z",
        reportedAt: "2026-12-15T12:31:00.000Z",
      });
      expect(staleFromSameMac.change).toBeNull();
      const macAfterStale = await zones.report({
        ...scope,
        deviceId: PHONE,
        timeZone: "Europe/London",
        usedAt: "2026-12-15T11:00:00.000Z",
        reportedAt: "2026-12-15T12:32:00.000Z",
      });
      expect(macAfterStale.change).toBeNull();

      await expect(
        zones.report({
          ...scope,
          deviceId: PHONE,
          timeZone: "Mars/Olympus",
          usedAt: NOW,
          reportedAt: NOW,
        }),
      ).rejects.toMatchObject({ code: "PORT_INVALID_OPERATION" });
      await expect(
        zones.report({
          ...scope,
          deviceId: "dev_unknown000000000000000",
          timeZone: "UTC",
          usedAt: NOW,
          reportedAt: NOW,
        }),
      ).rejects.toMatchObject({ code: "PORT_NOT_FOUND" });

      expect((await zones.changes(scope)).map((change) => change.timeZone)).toEqual([
        "Asia/Tokyo",
        "Europe/London",
        "Asia/Tokyo",
      ]);
    } finally {
      await repository.close();
    }
    const database = openQualifiedDatabase(databasePath);
    try {
      expect(() =>
        database.prepare("UPDATE owner_time_zone_changes SET time_zone = 'UTC'").run(),
      ).toThrow(/append-only/u);
      database.prepare("DELETE FROM agents WHERE id = ?").run(AGENT);
      expect(
        database.prepare("SELECT count(*) AS rows FROM owner_time_zone_changes").get(),
      ).toEqual({ rows: 0 });
      expect(database.prepare("SELECT count(*) AS rows FROM device_time_zones").get()).toEqual({
        rows: 0,
      });
    } finally {
      database.close();
    }
    expect(schemaCatalog.map((entry) => entry.table)).toEqual(
      expect.arrayContaining(["device_time_zones", "owner_time_zone_changes"]),
    );
  });
});
