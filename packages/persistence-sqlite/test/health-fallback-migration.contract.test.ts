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
const OWNER = "owner-health-fallback";
const AGENT = "agent-health-fallback";
const DEVICE = "dev_healthFallback000000";
const NOW = Date.now();

const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString().slice(0, 10);

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("health fallback migration", () => {
  it("moves the last 30 days into one figure per kind per day, removes every stored health record, and leaves other records alone", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-health-fallback-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const sequence = migrations.findIndex(({ name }) => name === "health_fallback");
    expect(sequence).toBeGreaterThan(0);
    applyMigrations(database, migrations.slice(0, sequence));
    database.pragma("foreign_keys = OFF");
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT, OWNER);
    const talk = `episode:${"a".repeat(32)}`;
    database
      .prepare(
        `INSERT INTO perception_episodes
           (id, owner_id, agent_id, started_at_ms, ended_at_ms, local_day, record_count, status)
         VALUES (?, ?, ?, 0, 1000, ?, 2, 'active')`,
      )
      .run(talk, OWNER, AGENT, daysAgo(1));
    const insert = database.prepare(
      `INSERT INTO perception_records
         (id, owner_id, agent_id, device_id, type, origin, capture_source, occurred_at_ms,
          received_at_ms, occurred_at_device, local_day, confidence, episode_id,
          data_classification, evidence, status)
       VALUES (?, ?, ?, ?, ?, 'other', 'device_sensor', 500, ?, 'x', ?, 1000, ?, 'private', ?, ?)`,
    );
    let sequenceNumber = 0;
    const record = (
      type: string,
      day: string,
      evidence: Record<string, unknown>,
      options: { receivedAt?: number; episode?: string; status?: string } = {},
    ) => {
      sequenceNumber += 1;
      insert.run(
        `perception:${String(sequenceNumber).padStart(16, "0")}`,
        OWNER,
        AGENT,
        DEVICE,
        type,
        options.receivedAt ?? 1000,
        day,
        options.episode ?? null,
        JSON.stringify(evidence),
        options.status ?? "active",
      );
    };
    record("speech.utterance", daysAgo(1), {}, { episode: talk });
    record("health.day", daysAgo(1), { steps: 100 }, { receivedAt: 2000 });
    record(
      "health.day",
      daysAgo(1),
      { steps: 900, asleepMinutes: 420, restingHeartRate: 58 },
      { receivedAt: 3000, episode: talk },
    );
    const workout = { subtype: "workout", unit: "min", workoutType: "running" };
    record("health.sample", daysAgo(1), { ...workout, value: 30 });
    record("health.sample", daysAgo(1), { ...workout, value: 12 });
    record("health.day", daysAgo(2), { steps: 5 }, { receivedAt: 9000, status: "deleted" });
    record("health.day", daysAgo(29), { steps: 2900 });
    record("health.day", daysAgo(30), { steps: 3000 });
    record("health.day", daysAgo(200), { steps: 1 });

    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "snapshot.sqlite"),
    );
    applyMigrations(database, migrations.slice(0, sequence + 1), { snapshot });

    const days = database
      .prepare("SELECT day, figures FROM health_fallback_days ORDER BY day DESC")
      .all() as { day: string; figures: string }[];
    expect(days.map(({ day, figures }) => [day, JSON.parse(figures)])).toEqual([
      [
        daysAgo(1),
        {
          sleepAnalysis: { value: 420, unit: "min" },
          stepCount: { value: 900, unit: "count" },
          restingHeartRate: { value: 58, unit: "count/min" },
          workout: { value: 42, unit: "min" },
        },
      ],
      [daysAgo(29), { stepCount: { value: 2900, unit: "count" } }],
    ]);
    expect(
      database.prepare("SELECT switched_on AS on_, as_of_ms AS asOf FROM health_fallback").all(),
    ).toEqual([{ on_: 1, asOf: 3000 }]);
    expect(database.prepare("SELECT type FROM perception_records").pluck().all()).toEqual([
      "speech.utterance",
    ]);
    expect(
      database.prepare("SELECT record_count AS count, status FROM perception_episodes").all(),
    ).toEqual([{ count: 1, status: "active" }]);
    const created = database
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'health%'")
      .pluck()
      .all();
    expect(
      schemaCatalog.map(({ table }) => table).filter((table) => table.startsWith("health")),
    ).toEqual(created);
    database.close();
  }, 30_000);
});
