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

const MIGRATION = "20261212052420";
const OWNER = "owner-charged-migration";
const AGENT = "agent-charged-migration";
const T0 = "2026-12-10T09:00:00.000Z";
const T1 = "2026-12-10T11:26:13.645Z";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

type Database = ReturnType<typeof openQualifiedDatabase>;

function batch(database: Database, id: string, kind: string, status: string, attempts: number) {
  database
    .prepare(
      `INSERT INTO memory_change_batches (id, owner_id, agent_id, kind, status, attempts,
        started_at, finished_at, source_through_at, source_through_message_id, error_code)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AI_GATEWAY_AUTH_REJECTED')`,
    )
    .run(
      id,
      OWNER,
      AGENT,
      kind,
      status,
      attempts,
      T0,
      T1,
      kind === "dream" ? T1 : null,
      kind === "dream" ? "message-9" : null,
    );
}

function usage(database: Database, invocationId: string) {
  database
    .prepare(
      `INSERT INTO model_usage_observations (owner_id, agent_id, run_id, invocation_id, purpose,
        source, provider, model, input_tokens, output_tokens, cache_read_tokens,
        cache_write_tokens, cache_reported, occurred_at)
       VALUES (?, ?, 'run-1', ?, 'memory-consolidation', 'model-port', 'opencode', 'deepseek',
        900, 40, 0, 0, 0, ?)`,
    )
    .run(OWNER, AGENT, invocationId, T0);
}

function identity(database: Database, slot: string, status: string, cost: number | null) {
  database
    .prepare(
      `INSERT INTO model_invocation_identities (owner_id, agent_id, run_id, logical_slot,
         sequence, invocation_id, model_ref, provider, model, data_classification, source,
         ordinal, pricing_input, pricing_output, pricing_cache_read, pricing_cache_write,
         pricing_fingerprint, estimated_cost_micros, budget_account_id, budget_operation_key,
         authority_lease_id, authority_deployment_id, authority_epoch, authority_fencing_token,
         execution_lease_id, execution_expected_lease_revision, execution_authority_lease_id,
         execution_authority_fencing_token, execution_deployment_id, execution_authority_epoch,
         execution_fencing_token, execution_consumer_id, status, reserved_at, started_at,
         observed_at, settled_at, released_at, actual_cost_micros, reason_code)
       VALUES (@owner, @agent, 'run-1', @slot, 1, @slot, 'm', 'opencode', 'deepseek',
         'private', 'model-port', 1, 1, 1, 1, 1, 'f', 10, 'run:run-1', @slot, 'lease',
         'deployment', 1, 1, 'exec', 0, 'lease', 1, 'deployment', 1, 1, 'consumer', @status,
         @at, @at, @observed, @settled, NULL, @cost, @reason)`,
    )
    .run({
      owner: OWNER,
      agent: AGENT,
      slot,
      status,
      at: T0,
      observed: status === "unknown" ? T0 : null,
      settled: status === "settled" ? T0 : null,
      cost,
      reason: status === "unknown" ? "provider_unresolved" : null,
    });
}

async function beforeMigration() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-charged-migration-"));
  directories.push(directory);
  const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
  const migrations = await loadBundledMigrations();
  const target = migrations.find(({ id }) => id === MIGRATION);
  if (!target) throw new Error("MIGRATION_MISSING");
  applyMigrations(
    database,
    migrations.filter((migration) => migration.sequence < target.sequence),
  );
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT, OWNER);
  return {
    database,
    directory,
    migrations: migrations.filter(({ sequence }) => sequence <= target.sequence),
  };
}

describe("memory batches that gave up without spending reopen once the charged count exists", () => {
  it("reopens dream and cascade batches whose three tries spent nothing, and keeps the ones that spent", async () => {
    const { database, directory, migrations } = await beforeMigration();
    database.pragma("foreign_keys = OFF");
    batch(database, "dream:refused", "dream", "gave_up", 3);
    for (const attempt of [1, 2, 3])
      identity(database, `dream:refused:${attempt}`, "unknown", null);
    batch(database, "dream:spent-usage", "dream", "gave_up", 3);
    usage(database, "dream:spent-usage:2");
    batch(database, "dream:spent-identity", "dream", "gave_up", 3);
    identity(database, "dream:spent-identity:1", "settled", 420);
    batch(database, "dream:failed-spent", "dream", "failed", 2);
    usage(database, "dream:failed-spent:1");
    batch(database, "dream:failed-refused", "dream", "failed", 2);
    batch(database, "dream:refused-lookalike", "dream", "gave_up", 3);
    usage(database, "dream:refused-lookalike-other:1");
    batch(database, "cascade:7", "cascade", "gave_up", 3);
    batch(database, "cascade:8", "cascade", "gave_up", 3);
    usage(database, "cascade:8:3");
    database
      .prepare(
        `INSERT INTO memory_records (id, owner_id, agent_id, revision, status, content_ref,
          classification, inference, confidence_permille, policy_version, updated_at, category)
         VALUES (?, ?, ?, 2, 'active', ?, 'private', 0, 800, 'p', ?, 'identity')`,
      )
      .run("m-1", OWNER, AGENT, "payload-1", T0);
    const cascadeRequest = database.prepare(
      `INSERT INTO memory_cascade_requests (owner_id, agent_id, memory_id, before_revision,
        before_content_ref, after_revision, trashed, requested_at, batch_id, outcome, done_at)
       VALUES (?, ?, 'm-1', ?, 'payload-before', ?, 0, ?, ?, 'skipped', ?)`,
    );
    cascadeRequest.run(OWNER, AGENT, 0, 1, T0, "cascade:7", T1);
    cascadeRequest.run(OWNER, AGENT, 1, 2, T0, "cascade:8", T1);
    database.pragma("foreign_keys = ON");

    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "pre-migration.sqlite"),
    );
    applyMigrations(database, migrations, { snapshot });

    expect(
      database
        .prepare(
          `SELECT id, status, attempts, charged_attempts AS charged
           FROM memory_change_batches ORDER BY id`,
        )
        .all(),
    ).toEqual([
      { id: "cascade:7", status: "failed", attempts: 3, charged: 0 },
      { id: "cascade:8", status: "gave_up", attempts: 3, charged: 0 },
      { id: "dream:failed-refused", status: "failed", attempts: 2, charged: 0 },
      { id: "dream:failed-spent", status: "failed", attempts: 2, charged: 2 },
      { id: "dream:refused", status: "failed", attempts: 3, charged: 0 },
      { id: "dream:refused-lookalike", status: "failed", attempts: 3, charged: 0 },
      { id: "dream:spent-identity", status: "gave_up", attempts: 3, charged: 0 },
      { id: "dream:spent-usage", status: "gave_up", attempts: 3, charged: 0 },
    ]);
    expect(
      database
        .prepare(
          `SELECT batch_id AS batchId, outcome, done_at AS doneAt
           FROM memory_cascade_requests ORDER BY id`,
        )
        .all(),
    ).toEqual([
      { batchId: null, outcome: null, doneAt: null },
      { batchId: "cascade:8", outcome: "skipped", doneAt: T1 },
    ]);
    database.close();
  }, 30_000);
});
