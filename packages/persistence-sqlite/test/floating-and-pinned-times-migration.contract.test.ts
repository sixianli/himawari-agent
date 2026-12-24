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

const MIGRATION = "20261215101637";
const T0 = "2026-12-10T09:00:00.000Z";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("[ADR 0335] floating and pinned times migration", () => {
  it("keeps every existing reminder pinned to its instant and lets every existing daily task follow the owner", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-floating-migration-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const target = migrations.find(({ id }) => id === MIGRATION);
    if (!target) throw new Error("MIGRATION_MISSING");
    applyMigrations(
      database,
      migrations.filter((migration) => migration.sequence < target.sequence),
    );
    database.pragma("foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO memory_reminders (id, owner_id, agent_id, memory_id, due_at, remind_at, repeat,
          status, dismissed_at, created_at, updated_at)
         VALUES ('reminder-rent', 'owner', 'agent', 'memory-rent', ?, ?, 'yearly', 'scheduled', NULL, ?, ?)`,
      )
      .run(T0, T0, T0, T0);
    const timer = database.prepare(
      `INSERT INTO subthread_timers (id, owner_id, agent_id, thread_id, schedule, task_ref,
        owner_words_ref, created_by, status, next_at, last_scheduled_at, run_count,
        run_budget_micros, created_at, updated_at)
       VALUES (?, 'owner', 'agent', 'thread', ?, 'task', NULL, 'owner', 'active', ?, NULL, 0, 1000, ?, ?)`,
    );
    timer.run(
      "timer-daily",
      JSON.stringify({
        kind: "daily",
        timeZone: "Asia/Tokyo",
        hour: 9,
        minute: 0,
        misfireGraceMs: 60000,
      }),
      T0,
      T0,
      T0,
    );
    timer.run(
      "timer-once",
      JSON.stringify({ kind: "one_shot", at: T0, misfireGraceMs: 60000, timeZone: "Asia/Tokyo" }),
      T0,
      T0,
      T0,
    );
    database.pragma("foreign_keys = ON");
    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "pre-migration.sqlite"),
    );
    database.pragma("foreign_keys = OFF");
    applyMigrations(database, migrations, { snapshot });

    expect(
      database
        .prepare("SELECT due_at AS dueAt, floating, time_zone AS timeZone FROM memory_reminders")
        .all(),
    ).toEqual([{ dueAt: T0, floating: 0, timeZone: null }]);
    const schedules = Object.fromEntries(
      (
        database.prepare("SELECT id, schedule FROM subthread_timers ORDER BY id").all() as {
          id: string;
          schedule: string;
        }[]
      ).map(({ id, schedule }) => [id, JSON.parse(schedule)]),
    );
    expect(schedules["timer-daily"]).toEqual({
      kind: "daily",
      hour: 9,
      minute: 0,
      misfireGraceMs: 60000,
    });
    expect(schedules["timer-once"]).toMatchObject({ timeZone: "Asia/Tokyo" });
    expect(() =>
      database.prepare("UPDATE memory_reminders SET floating = 1 WHERE id = 'reminder-rent'").run(),
    ).toThrow(/CHECK/u);
    database.close();
  }, 30_000);
});
