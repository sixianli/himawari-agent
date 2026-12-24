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
const OWNER = "owner-body-migration";
const AGENT = "agent-body-migration";
const DEVICE = "dev_bodyMigration0000000";
const DAY = "2026-12-01";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("drop raw body perception migration", () => {
  it("deletes hourly health samples and motion, keeps workouts out of conversations, and recounts", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-body-migration-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const sequence = migrations.findIndex(({ name }) => name === "drop_raw_body_perception");
    expect(sequence).toBeGreaterThan(0);
    applyMigrations(database, migrations.slice(0, sequence));
    database.pragma("foreign_keys = OFF");
    const insertEpisode = database.prepare(
      `INSERT INTO perception_episodes
         (id, owner_id, agent_id, started_at_ms, ended_at_ms, local_day, record_count, status)
       VALUES (?, ?, ?, 0, 1000, ?, ?, 'active')`,
    );
    const talk = `episode:${"a".repeat(32)}`;
    const walk = `episode:${"b".repeat(32)}`;
    insertEpisode.run(talk, OWNER, AGENT, DAY, 4);
    insertEpisode.run(walk, OWNER, AGENT, DAY, 1);
    const insertRecord = database.prepare(
      `INSERT INTO perception_records
         (id, owner_id, agent_id, device_id, type, origin, capture_source, occurred_at_ms,
          received_at_ms, occurred_at_device, local_day, confidence, episode_id,
          data_classification, evidence, status)
       VALUES (?, ?, ?, ?, ?, 'other', 'device_sensor', 500, 500, 'x', ?, 1000, ?, 'private', ?, 'active')`,
    );
    const id = (name: string) => `perception:${name.padEnd(16, "0")}`;
    insertRecord.run(id("speech"), OWNER, AGENT, DEVICE, "speech.utterance", DAY, talk, "{}");
    insertRecord.run(
      id("steps"),
      OWNER,
      AGENT,
      DEVICE,
      "health.sample",
      DAY,
      talk,
      JSON.stringify({ subtype: "steps", value: 120, unit: "count" }),
    );
    insertRecord.run(
      id("heart"),
      OWNER,
      AGENT,
      DEVICE,
      "health.sample",
      DAY,
      talk,
      JSON.stringify({ subtype: "heart_rate", value: 70, unit: "count/min" }),
    );
    insertRecord.run(
      id("workout"),
      OWNER,
      AGENT,
      DEVICE,
      "health.sample",
      DAY,
      talk,
      JSON.stringify({ subtype: "workout", value: 30, unit: "min", workoutType: "running" }),
    );
    insertRecord.run(
      id("sleep"),
      OWNER,
      AGENT,
      DEVICE,
      "health.sample",
      DAY,
      null,
      JSON.stringify({ subtype: "sleep", value: 400, unit: "min" }),
    );
    insertRecord.run(
      id("motion"),
      OWNER,
      AGENT,
      DEVICE,
      "motion.activity",
      DAY,
      walk,
      JSON.stringify({ activity: "stationary" }),
    );

    database.pragma("foreign_keys = ON");
    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "snapshot.sqlite"),
    );
    applyMigrations(database, migrations.slice(0, sequence + 1), { snapshot });

    expect(
      database
        .prepare("SELECT id, episode_id AS episodeId FROM perception_records ORDER BY id")
        .all(),
    ).toEqual([
      { id: id("speech"), episodeId: talk },
      { id: id("workout"), episodeId: null },
    ]);
    expect(
      database
        .prepare(
          "SELECT id, record_count AS recordCount, status FROM perception_episodes ORDER BY id",
        )
        .all(),
    ).toEqual([
      { id: talk, recordCount: 1, status: "active" },
      { id: walk, recordCount: 0, status: "deleted" },
    ]);
  }, 30_000);
});
