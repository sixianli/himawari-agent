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

const directories: string[] = [];
const OWNER = "owner-drop-photo-perception";
const AGENT = "agent-drop-photo-perception";
const DEVICE = "dev_dropPhotoPercept0000";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("drop photo perception migration", () => {
  it("removes only the stored photo times and places, and leaves every other record alone", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-drop-photo-perception-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const sequence = migrations.findIndex(({ name }) => name === "drop_photo_perception");
    expect(sequence).toBeGreaterThan(0);
    applyMigrations(database, migrations.slice(0, sequence));
    database.pragma("foreign_keys = OFF");
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT, OWNER);
    const [talk, walk] = [`episode:${"a".repeat(32)}`, `episode:${"b".repeat(32)}`];
    const episode = database.prepare(
      `INSERT INTO perception_episodes
         (id, owner_id, agent_id, started_at_ms, ended_at_ms, local_day, record_count, status)
       VALUES (?, ?, ?, 0, 1000, '2026-12-28', ?, 'active')`,
    );
    episode.run(talk, OWNER, AGENT, 2);
    episode.run(walk, OWNER, AGENT, 1);
    const insert = database.prepare(
      `INSERT INTO perception_records
         (id, owner_id, agent_id, device_id, type, origin, capture_source, occurred_at_ms,
          received_at_ms, occurred_at_device, local_day, confidence, episode_id,
          data_classification, evidence, status)
       VALUES (?, ?, ?, ?, ?, 'other', 'system_api', 500, 1000, 'x', '2026-12-28', 1000, ?,
               'private', '{}', ?)`,
    );
    const rows: readonly (readonly [string, string | null, string])[] = [
      ["speech.utterance", talk, "active"],
      ["photo.asset", talk, "active"],
      ["photo.screenshot", walk, "active"],
      ["photo.asset", null, "deleted"],
      ["location.visit", null, "active"],
      ["clipboard.item", null, "active"],
      ["share.item", null, "active"],
    ];
    rows.forEach(([type, held, status], index) => {
      insert.run(
        `perception:${String(index).padStart(16, "0")}`,
        OWNER,
        AGENT,
        DEVICE,
        type,
        held,
        status,
      );
    });

    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "snapshot.sqlite"),
    );
    applyMigrations(database, migrations.slice(0, sequence + 1), { snapshot });

    expect(
      database.prepare("SELECT type FROM perception_records ORDER BY id").pluck().all(),
    ).toEqual(["speech.utterance", "location.visit", "clipboard.item", "share.item"]);
    expect(
      database
        .prepare("SELECT id, record_count AS count, status FROM perception_episodes ORDER BY id")
        .all(),
    ).toEqual([
      { id: talk, count: 1, status: "active" },
      { id: walk, count: 0, status: "deleted" },
    ]);
    database.close();
  }, 30_000);
});
