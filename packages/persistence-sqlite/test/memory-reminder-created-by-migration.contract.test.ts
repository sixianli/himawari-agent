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
const T0 = "2026-12-17T23:00:00.000Z";
const OWNER = "owner-reminder-creator";
const AGENT = "agent-reminder-creator";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("memory reminder created-by migration", () => {
  it("[I-261218] marks reminders set by runs the owner did not start as Himawari's own and keeps the rest as the owner's", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-reminder-creator-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const sequence = migrations.findIndex(({ name }) => name === "memory_reminder_created_by");
    expect(sequence).toBeGreaterThan(0);
    applyMigrations(database, migrations.slice(0, sequence));
    database.pragma("foreign_keys = OFF");
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT, OWNER);
    const trigger = database.prepare(
      `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
        source_id, payload_ref, source_proof_ref, occurred_at)
       VALUES (?, ?, ?, NULL, ?, ?, 'source', 'payload', 'proof', ?)`,
    );
    const run = database.prepare(
      `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
        status, created_at, updated_at)
       VALUES (?, ?, ?, NULL, 'session', ?, 1, 'completed', ?, ?)`,
    );
    for (const [runId, sourceType] of [
      ["run:inbox:review", "external_event"],
      ["run:owner", "user_message"],
      ["run:timer", "schedule"],
    ] as const) {
      trigger.run(`trigger-${runId}`, OWNER, AGENT, `key-${runId}`, sourceType, T0);
      run.run(runId, OWNER, AGENT, `trigger-${runId}`, T0, T0);
    }
    const memory = database.prepare(
      `INSERT INTO memory_records (id, owner_id, agent_id, revision, status, content_ref,
        classification, inference, confidence_permille, policy_version, updated_at)
       VALUES (?, ?, ?, 1, 'active', 'payload-x', 'private', 0, 1000, 'p', ?)`,
    );
    const reminder = database.prepare(
      `INSERT INTO memory_reminders (id, owner_id, agent_id, memory_id, due_at, remind_at,
        repeat, status, dismissed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'none', 'scheduled', NULL, ?, ?)`,
    );
    const rows = {
      "reminder:memory:reminder:run:inbox:review:call-1": "self",
      "reminder:memory:reminder:run:owner:call-1": "owner",
      "reminder:memory:reminder:run:timer:call-1": "self",
      "reminder:memory:reminder:run:inbox:reviewer:call-1": "owner",
      "reminder:memory:reminder:owner:page-key": "owner",
      "reminder:memory:42:1": "owner",
    } as const;
    for (const id of Object.keys(rows)) {
      const memoryId = id.slice("reminder:".length);
      memory.run(memoryId, OWNER, AGENT, T0);
      reminder.run(id, OWNER, AGENT, memoryId, T0, T0, T0, T0);
    }

    database.pragma("foreign_keys = ON");
    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "snapshot.sqlite"),
    );
    applyMigrations(database, migrations, { snapshot });

    const stored = database
      .prepare("SELECT id, created_by AS createdBy FROM memory_reminders")
      .all() as { id: string; createdBy: string }[];
    expect(Object.fromEntries(stored.map(({ id, createdBy }) => [id, createdBy]))).toEqual(rows);
    expect(() =>
      database.prepare("UPDATE memory_reminders SET created_by = 'agreed'").run(),
    ).toThrow();
    expect(database.pragma("foreign_key_check(memory_reminders)")).toEqual([]);
    database.close();
  }, 30_000);
});
