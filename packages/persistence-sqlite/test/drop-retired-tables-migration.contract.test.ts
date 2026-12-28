import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
  schemaCatalog,
} from "../src/index.ts";

const directories: string[] = [];
const T0 = "2026-11-01T00:00:00.000Z";
const OWNER = "owner-retired-tables";
const AGENT = "agent-retired-tables";
const RETIRED = [
  "attention_decisions",
  "attention_policy_states",
  "built_in_accounts",
  "built_in_challenges",
  "built_in_session_credentials",
  "decision_prereviews",
  "decision_signals",
  "github_coverage_gaps",
  "github_history_policy_operations",
  "github_installations",
  "github_repository_monitors",
  "github_webhook_receipts",
  "inbox_deliveries",
  "ledger_observation_checks",
  "ledger_observation_start",
  "memory_capture_backlog",
  "observation_events",
  "owner_identity_bindings",
  "service_heartbeats",
  "thread_checkpoint_jobs",
  "thread_checkpoint_sources",
  "thread_derivative_candidates",
  "thread_derivative_provenance",
  "thread_summaries",
];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("drop retired tables migration", () => {
  it("drops every retired table and keeps each generation in write order with the projection jobs under it", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-retired-tables-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const index = migrations.findIndex(({ name }) => name === "drop_retired_tables");
    expect(index).toBeGreaterThan(0);
    applyMigrations(database, migrations.slice(0, index));
    database.exec(`
      INSERT INTO owners (id, revision) VALUES ('${OWNER}', 0);
      INSERT INTO agents (id, owner_id, revision) VALUES ('${AGENT}', '${OWNER}', 0);
      INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
        VALUES ('thread-1', '${OWNER}', '${AGENT}', 1, 'open', '${T0}', '${T0}');
      INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
        content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type)
        VALUES ('payload-1', '${OWNER}', '${AGENT}', 'private', 'sqlite_blob', X'00', 'sha256:x',
          'fixture', 'fixture-key', 'active', '${T0}', 'text/plain');
      INSERT INTO memory_records (id, owner_id, agent_id, revision, status, content_ref,
        classification, inference, confidence_permille, policy_version, updated_at)
        VALUES ('memory-1', '${OWNER}', '${AGENT}', 1, 'active', 'payload-1', 'private', 0, 900,
          'p', '${T0}');
    `);
    const job = database.prepare(
      `INSERT INTO thread_checkpoint_jobs (id, generation_id, owner_id, agent_id, thread_id,
        revision, source_watermark, policy_version, status, attempt_count, requested_at)
       VALUES (?, ?, ?, ?, 'thread-1', 1, ?, 'p', 'completed', 1, ?)`,
    );
    const generation = database.prepare(
      `INSERT INTO memory_generations (id, checkpoint_job_id, owner_id, agent_id, thread_id, status,
        model_descriptor_ref, policy_version, output_ref)
       VALUES (?, ?, ?, ?, ?, 'completed', 'model', 'p', NULL)`,
    );
    job.run("checkpoint-z", "generation-z", OWNER, AGENT, 1, T0);
    generation.run("generation-z", "checkpoint-z", OWNER, AGENT, "thread-1");
    job.run("checkpoint-a", "generation-a", OWNER, AGENT, 2, T0);
    generation.run("generation-a", "checkpoint-a", OWNER, AGENT, "thread-1");
    generation.run("generation-direct", null, OWNER, AGENT, null);
    database.exec(`
      INSERT INTO memory_projection_jobs (id, memory_id, memory_revision, generation_id, operation,
        status, attempt_count)
      VALUES ('projection-1', 'memory-1', 1, 'generation-z', 'upsert', 'completed', 1);
    `);
    database.exec(`
      INSERT INTO owner_identity_bindings (owner_id, external_subject_ref, bound_at, status)
        VALUES ('${OWNER}', 'subject', '${T0}', 'active');
      INSERT INTO decision_ledger (id, owner_id, agent_id, kind, scenario, verdict, checked_at, counts, reason_code,
        inputs, cost_micros, duration_ms)
      VALUES ('decision-1', '${OWNER}', '${AGENT}', 'proactive', 'gmail', 'silent', '${T0}', '{}', 'fixture', '{}', 0, 0);
      INSERT INTO decision_prereviews (id, owner_id, agent_id, decision_id, calibration_group, status,
        failure_code, model_ref, prompt_id, text_digest, data_classification, cost_micros,
        duration_ms, created_at)
      VALUES ('prereview-1', '${OWNER}', '${AGENT}', 'decision-1', 'proactive_silent', 'failed',
        'MODEL_FAILED', 'model', 'prompt', '${"a".repeat(64)}', 'private', 0, 0, '${T0}');
    `);
    database.exec(`
      INSERT INTO service_heartbeats (owner_id, agent_id, hour_start, first_seen_at, last_seen_at,
        service_revision)
      VALUES ('${OWNER}', '${AGENT}', '2026-11-01T00:00:00.000Z', '${T0}', '${T0}', 'release-1');
      INSERT INTO observation_events (id, owner_id, agent_id, kind, occurred_at, sequence, detail)
      VALUES ('event-1', '${OWNER}', '${AGENT}', 'state_snapshot', '${T0}', 1, '{}');
    `);
    const tables = () =>
      database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").pluck().all();
    expect(tables()).toEqual(expect.arrayContaining(RETIRED));
    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "snapshot.sqlite"),
    );
    const last = migrations.findIndex(({ name }) => name === "drop_observation_tables");
    applyMigrations(database, migrations.slice(0, last + 1), { snapshot });

    expect(
      database
        .prepare("SELECT id, thread_id AS threadId FROM memory_generations ORDER BY rowid")
        .all(),
    ).toEqual([
      { id: "generation-z", threadId: "thread-1" },
      { id: "generation-a", threadId: "thread-1" },
      { id: "generation-direct", threadId: null },
    ]);
    expect(
      database
        .prepare("SELECT id, generation_id AS generationId FROM memory_projection_jobs")
        .all(),
    ).toEqual([{ id: "projection-1", generationId: "generation-z" }]);
    expect(tables().filter((name) => RETIRED.includes(String(name)))).toEqual([]);
    expect(database.prepare("SELECT id FROM owners").pluck().all()).toEqual([OWNER]);
    expect(database.prepare("SELECT id FROM decision_ledger").pluck().all()).toEqual([
      "decision-1",
    ]);
    expect(schemaCatalog.filter(({ table }) => RETIRED.includes(table))).toEqual([]);
    expect(database.pragma("foreign_key_check")).toEqual([]);
    expect(database.pragma("foreign_keys", { simple: true })).toBe(1);
    database.close();
  }, 30_000);
});
