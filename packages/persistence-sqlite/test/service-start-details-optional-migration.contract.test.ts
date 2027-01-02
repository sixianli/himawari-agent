import path from "node:path";
import { expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  type openQualifiedDatabase,
} from "../src/index.ts";
import { databaseBuiltOnce } from "./support/database-built-once.ts";

const AT = "2027-01-02T00:00:00.000Z";
const LATER = "2027-01-02T01:00:00.000Z";

type Database = ReturnType<typeof openQualifiedDatabase>;
type Row = Record<string, string | number | Buffer | null>;

function insert(database: Database, table: string, row: Row) {
  const columns = Object.keys(row);
  database
    .prepare(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map((name) => `@${name}`).join(", ")})`,
    )
    .run(row);
}

const SCOPE = { owner_id: "owner", agent_id: "agent" };
const LEASE = {
  ...SCOPE,
  id: "start-1",
  deployment_id: "deployment",
  holder_id: "host",
  authority_epoch: 3,
  fencing_token: 7,
  acquired_at: AT,
  expires_at: LATER,
  released_at: null,
};
const RUN_LEASE = {
  ...SCOPE,
  run_id: "run",
  revision: 2,
  authority_lease_id: "start-1",
  deployment_id: "deployment",
  authority_epoch: 3,
  fencing_token: 7,
  consumer_id: "consumer",
  execution_lease_id: "execution",
  claimed_at: AT,
  initial_expires_at: LATER,
  expires_at: LATER,
  released_at: null,
};
const IDENTITY = {
  ...SCOPE,
  run_id: "run",
  logical_slot: "answer",
  sequence: 1,
  invocation_id: "invocation-1",
  model_ref: "model-ref",
  provider: "provider",
  model: "model",
  model_version: null,
  data_classification: "private",
  source: "agent-stream",
  ordinal: 1,
  pricing_input: 1.5,
  pricing_output: 2.5,
  pricing_cache_read: 0.1,
  pricing_cache_write: 0.2,
  pricing_fingerprint: "pricing",
  estimated_cost_micros: 10,
  budget_account_id: "run:run",
  budget_operation_key: "operation-1",
  authority_lease_id: "start-1",
  authority_deployment_id: "deployment",
  authority_epoch: 3,
  authority_fencing_token: 7,
  execution_lease_id: "execution",
  execution_expected_lease_revision: 2,
  execution_authority_lease_id: "start-1",
  execution_authority_fencing_token: 7,
  execution_deployment_id: "deployment",
  execution_authority_epoch: 3,
  execution_fencing_token: 7,
  execution_consumer_id: "consumer",
  status: "settled",
  reserved_at: AT,
  started_at: AT,
  observed_at: AT,
  settled_at: LATER,
  released_at: null,
  actual_cost_micros: 9,
  reason_code: null,
};
const COMMAND = {
  ...SCOPE,
  id: "command-1",
  idempotency_key: "key-1",
  command_type: "message",
  command_fingerprint: "fingerprint",
  deployment_id: "deployment",
  authority_epoch: 3,
  fencing_token: 7,
  result_ref: "result",
  state_key: "state",
  state_revision: 4,
  committed_at: AT,
};
const OCCURRENCE = {
  ...SCOPE,
  id: "occurrence-1",
  job_id: "job",
  stable_key: "first",
  status: "completed",
  deployment_id: "deployment",
  authority_epoch: 3,
  fencing_token: 7,
  attempt_count: 1,
  next_retry_at: null,
  deadline_at: LATER,
  run_id: "run",
  category: "reminder",
  spent_cost_micros: 5,
  record_json: '{"id":"occurrence-1"}',
};

const openBefore = databaseBuiltOnce("service-start-details", async ({ database }) => {
  const migrations = await loadBundledMigrations();
  const position = migrations.findIndex(({ name }) => name === "service_start_details_optional");
  expect(position).toBeGreaterThan(0);
  applyMigrations(database, migrations.slice(0, position));
  insert(database, "owners", { id: "owner", revision: 0 });
  insert(database, "agents", { id: "agent", owner_id: "owner", revision: 0 });
  insert(database, "deployments", {
    ...SCOPE,
    id: "deployment",
    revision: 1,
    status: "active",
    authority_epoch: 3,
    fencing_token: 7,
  });
  insert(database, "payloads", {
    ...SCOPE,
    ref: "payload",
    classification: "private",
    storage_kind: "sqlite_blob",
    ciphertext: Buffer.from("sealed"),
    content_digest: "digest",
    lifecycle_state: "active",
    created_at: AT,
  });
  insert(database, "triggers", {
    ...SCOPE,
    id: "trigger",
    idempotency_key: "trigger-key",
    source_type: "user_message",
    source_id: "message",
    payload_ref: "payload",
    source_proof_ref: "proof",
    occurred_at: AT,
  });
  insert(database, "runs", {
    ...SCOPE,
    id: "run",
    session_id: "session",
    trigger_id: "trigger",
    revision: 1,
    status: "completed",
    created_at: AT,
    updated_at: AT,
  });
  insert(database, "model_budget_accounts", {
    ...SCOPE,
    account_id: "run:run",
    parent_kind: "run",
    run_id: "run",
    data_classification: "private",
    reserved_cost_micros: 0,
    spent_cost_micros: 9,
    status: "active",
    revision: 1,
  });
  for (const operation of ["operation-1", "operation-2"])
    insert(database, "model_budget_allocations", {
      ...SCOPE,
      account_id: "run:run",
      operation_key: operation,
      model_ref: "model-ref",
      data_classification: "private",
      estimated_cost_micros: 10,
      actual_cost_micros: 9,
      status: "settled",
      reserved_at: AT,
      started_at: AT,
      settled_at: LATER,
    });
  insert(database, "scheduled_jobs", {
    ...SCOPE,
    id: "job",
    revision: 1,
    status: "active",
    authorization_ref: "authorization",
    definition_ref: "payload",
  });
  const rebuilt: readonly (readonly [string, Row])[] = [
    ["authority_leases", LEASE],
    ["run_execution_leases", RUN_LEASE],
    ["model_invocation_identities", IDENTITY],
    ["command_results", COMMAND],
    ["job_occurrences", OCCURRENCE],
  ];
  for (const [table, row] of rebuilt) insert(database, table, { ...row, rowid: 2 });
  return migrations.slice(0, position + 1);
});

const contents = (database: Database) =>
  Object.fromEntries(
    (
      database
        .prepare(
          `SELECT name, wr AS keyed FROM pragma_table_list
           WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%'
             AND name NOT IN ('schema_metadata', 'schema_migration_ledger') ORDER BY name`,
        )
        .all() as { name: string; keyed: number }[]
    ).map(({ name, keyed }) => [
      name,
      database.prepare(`SELECT ${keyed ? "" : "rowid AS row, "}* FROM "${name}"`).all(),
    ]),
  );

const migrate = async ({ database, directory, built }: Awaited<ReturnType<typeof openBefore>>) =>
  applyMigrations(database, built, {
    snapshot: await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "pre-migration.sqlite"),
    ),
  });

it("keeps every row of every other table, and every value of the five tables it rebuilds", async () => {
  const copy = await openBefore();
  const { authority_transfers: handovers, ...kept } = contents(copy.database);
  expect(handovers).toEqual([]);
  expect(kept).toMatchObject({ model_invocation_identities: [{ row: 2, ...IDENTITY }] });

  await migrate(copy);

  expect(contents(copy.database)).toEqual(kept);
  expect(copy.database.pragma("foreign_key_check")).toEqual([]);
  copy.database.close();
});

it("takes rows from the release before, which fills the details in, and from this one, which does not", async () => {
  const copy = await openBefore();
  await migrate(copy);
  const { database } = copy;

  insert(database, "authority_leases", { ...LEASE, id: "start-2", fencing_token: 8 });
  insert(database, "authority_leases", {
    ...LEASE,
    id: "start-3",
    fencing_token: 9,
    holder_id: null,
    expires_at: null,
  });
  insert(database, "command_results", { ...COMMAND, id: "command-2", idempotency_key: "key-2" });
  insert(database, "command_results", {
    ...COMMAND,
    id: "command-3",
    idempotency_key: "key-3",
    deployment_id: null,
    authority_epoch: null,
  });
  insert(database, "job_occurrences", {
    ...OCCURRENCE,
    id: "occurrence-2",
    stable_key: "second",
    deployment_id: null,
    authority_epoch: null,
  });
  insert(database, "model_invocation_identities", {
    ...IDENTITY,
    sequence: 2,
    invocation_id: "invocation-2",
    budget_operation_key: "operation-2",
    authority_deployment_id: null,
    authority_epoch: null,
    authority_fencing_token: null,
    execution_authority_lease_id: null,
    execution_authority_fencing_token: null,
    execution_deployment_id: null,
    execution_authority_epoch: null,
    execution_fencing_token: null,
  });
  database
    .prepare(
      "UPDATE run_execution_leases SET authority_lease_id = 'start-3', deployment_id = NULL, authority_epoch = NULL, fencing_token = NULL",
    )
    .run();

  expect(database.prepare("SELECT id FROM authority_leases ORDER BY id").pluck().all()).toEqual([
    "start-1",
    "start-2",
    "start-3",
  ]);
  expect(database.pragma("foreign_key_check")).toEqual([]);
  database.close();
});

it("stops and changes nothing when a handover between two servers was ever recorded", async () => {
  const copy = await openBefore();
  insert(copy.database, "authority_transfers", {
    ...SCOPE,
    id: "handover",
    source_deployment_id: "deployment",
    target_deployment_id: "other",
    authority_epoch: 3,
    status: "proposed",
  });
  const before = contents(copy.database);

  await expect(migrate(copy)).rejects.toThrow("dropped_tables_are_empty");

  expect(contents(copy.database)).toEqual(before);
  copy.database.close();
});
