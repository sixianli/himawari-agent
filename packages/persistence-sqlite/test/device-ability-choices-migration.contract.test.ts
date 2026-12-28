import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
} from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";

const directories: string[] = [];
const T0 = "2026-12-21T00:00:00.000Z";
const OWNER = "owner-device-abilities-migration";
const AGENT = "agent-device-abilities-migration";
const PHONE = "dev_abilitiesphone00000000";
const TABLET = "dev_abilitiestablet0000000";
const MIGRATION = "20261222003013";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("device ability choices migration", () => {
  it("[ADR 0370] carries every ability the owner had turned off over as not allowed, and leaves the rest unanswered", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-device-abilities-migration-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const added = migrations.findIndex(({ id }) => id === MIGRATION);
    expect(added).toBeGreaterThan(0);
    const before = migrations.slice(0, added);
    applyMigrations(database, before);
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT, OWNER);
    for (const [id, blocked] of [
      [PHONE, ["calendar.create", "home.control"]],
      [TABLET, []],
    ] as const) {
      database
        .prepare(
          `INSERT INTO paired_devices (id, owner_id, agent_id, revision, kind, name,
             release_channel, device_public_key, confirm_public_key, status, supported_actions,
             paired_at, last_seen_at)
           VALUES (?, ?, ?, 0, 'iphone', 'iPhone', 'direct', ?, ?, 'pending', '[]', ?, ?)`,
        )
        .run(id, OWNER, AGENT, `device-${id}`, `confirm-${id}`, T0, T0);
      database
        .prepare(
          `INSERT INTO device_policies (device_id, owner_id, agent_id, revision, blocked_actions,
             updated_at) VALUES (?, ?, ?, 4, ?, ?)`,
        )
        .run(id, OWNER, AGENT, JSON.stringify(blocked), T0);
    }
    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "snapshot.sqlite"),
    );
    applyMigrations(database, migrations, { snapshot });
    expect(
      database
        .prepare("SELECT * FROM device_ability_choices ORDER BY device_id, action")
        .all()
        .map((row) => ({ ...(row as object) })),
    ).toEqual(
      ["calendar.create", "home.control"].map((action) => ({
        device_id: PHONE,
        action,
        owner_id: OWNER,
        agent_id: AGENT,
        revision: 1,
        choice: "never",
        updated_at: T0,
      })),
    );
    expect(
      database.prepare("SELECT name FROM sqlite_master WHERE name = 'device_policies'").all(),
    ).toEqual([]);
    expect(schemaCatalog.map(({ table }) => table)).not.toContain("device_policies");
    expect(() =>
      database.prepare("UPDATE device_ability_choices SET choice = 'sometimes'").run(),
    ).toThrow();
    expect(schemaCatalog.find(({ table }) => table === "device_ability_choices")).toMatchObject({
      productPort: "DeviceActionStorePort",
      encryption: "metadata_only",
      deletion: "cascade with the device, Owner or Agent deletion",
    });
    database.prepare("DELETE FROM paired_devices WHERE id = ?").run(PHONE);
    expect(
      database.prepare("SELECT COUNT(*) AS kept FROM device_ability_choices").get(),
    ).toMatchObject({ kept: 0 });
    database.close();
  }, 30_000);
});
