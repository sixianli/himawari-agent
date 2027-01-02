import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAgentId, createDeploymentId, createOwnerId } from "@himawari-agent/domain";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openQualifiedDatabase } from "../src/migration-engine.js";
import { SqliteProductStateRepository } from "../src/product-state-repository.js";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const OWNER = createOwnerId("owner-left-behind");
const AGENT = createAgentId("agent-left-behind");
const DEPLOYMENT = createDeploymentId("deployment-left-behind");
const KILLED_AT = "2027-01-02T00:00:00.000Z";
const STARTED_AT = "2027-01-02T00:00:01.000Z";
const HOURS_LATER = "2027-01-02T06:00:00.000Z";

let stateRoot: string;
let databasePath: string;

function leaveBehind(statements: readonly (readonly [string, ...unknown[]])[]): void {
  const database = openQualifiedDatabase(databasePath);
  for (const [sql, ...values] of statements) database.prepare(sql).run(...values);
  database.close();
}

function read(sql: string): unknown {
  const database = openQualifiedDatabase(databasePath);
  try {
    return database.prepare(sql).get();
  } finally {
    database.close();
  }
}

async function startAgain() {
  const repository = await SqliteProductStateRepository.open({
    stateRoot,
    databasePath,
    minimumFreeBytes: 0,
    now: () => STARTED_AT,
  });
  const recovery = await repository.startupRecovery();
  return { repository, recovery };
}

describe("[ADR-0448] a new start takes over at once what a killed process had in hand", () => {
  beforeEach(async () => {
    stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-left-behind-"));
    databasePath = path.join(stateRoot, "product.sqlite");
    await copyMigratedDatabase(databasePath);
    leaveBehind([
      ["INSERT INTO owners (id, revision) VALUES (?, 0)", OWNER],
      ["INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)", AGENT, OWNER],
      [
        `INSERT INTO deployments (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token)
         VALUES (?, ?, ?, 2, 'active', 1, 2)`,
        DEPLOYMENT,
        OWNER,
        AGENT,
      ],
      ...[1, 2].map(
        (start) =>
          [
            `INSERT INTO authority_leases (id, owner_id, agent_id, deployment_id, holder_id,
              authority_epoch, fencing_token, acquired_at, expires_at)
             VALUES (?, ?, ?, ?, 'test', 1, ?, ?, ?)`,
            `start-${start}`,
            OWNER,
            AGENT,
            DEPLOYMENT,
            start,
            KILLED_AT,
            HOURS_LATER,
          ] as const,
      ),
      [
        `INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
          content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at)
         VALUES ('words', ?, ?, 'private', 'sqlite_blob', X'00', 'sha256:x', 'test', 'test', 'active', ?)`,
        OWNER,
        AGENT,
        KILLED_AT,
      ],
      [
        `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
         VALUES ('thread', ?, ?, 0, 'open', ?, ?)`,
        OWNER,
        AGENT,
        KILLED_AT,
        KILLED_AT,
      ],
    ]);
  });

  afterEach(async () => {
    await rm(stateRoot, { recursive: true, force: true });
  });

  it("offers the run it was working on, hours before the old hold would have run out", async () => {
    leaveBehind([
      [
        `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
          source_id, payload_ref, source_proof_ref, occurred_at)
         VALUES ('trigger', ?, ?, 'thread', 'trigger', 'user_message', 'test', 'words', 'test', ?)`,
        OWNER,
        AGENT,
        KILLED_AT,
      ],
      [
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
          status, created_at, updated_at)
         VALUES ('run', ?, ?, 'thread', 'session', 'trigger', 1, 'accepted', ?, ?)`,
        OWNER,
        AGENT,
        KILLED_AT,
        KILLED_AT,
      ],
      [
        `INSERT INTO run_execution_leases (owner_id, agent_id, run_id, revision, authority_lease_id,
          deployment_id, authority_epoch, fencing_token, consumer_id, execution_lease_id,
          claimed_at, initial_expires_at, expires_at)
         VALUES (?, ?, 'run', 1, 'start-1', ?, 1, 1, 'killed', 'held', ?, ?, ?)`,
        OWNER,
        AGENT,
        DEPLOYMENT,
        KILLED_AT,
        HOURS_LATER,
        HOURS_LATER,
      ],
    ]);
    const { repository } = await startAgain();
    try {
      const offered = await repository
        .runDispatch(OWNER, AGENT, "new-process")
        .listClaimable({ now: STARTED_AT, limit: 10 });
      expect(offered.map(({ runId }) => runId)).toEqual(["run"]);
    } finally {
      await repository.close();
    }
  });

  it("publishes again the event it was sending", async () => {
    leaveBehind([
      [
        `INSERT INTO reliable_events (id, owner_id, agent_id, idempotency_key, topic, payload_ref,
          publication_state, claim_id, claim_expires_at, occurred_at)
         VALUES ('event', ?, ?, 'event', 'run.changed', 'words', 'claimed', 'killed', ?, ?)`,
        OWNER,
        AGENT,
        HOURS_LATER,
        KILLED_AT,
      ],
    ]);
    const { repository, recovery } = await startAgain();
    await repository.close();
    expect(recovery.recoveredExpiredClaimIds).toEqual(["event"]);
    expect(
      read("SELECT publication_state AS state, claim_id AS claim FROM reliable_events"),
    ).toEqual({ state: "pending", claim: null });
  });

  it("picks up the timed job it was doing", async () => {
    leaveBehind([
      [
        `INSERT INTO scheduled_jobs (id, owner_id, agent_id, revision, status, authorization_ref,
          definition_ref) VALUES ('job', ?, ?, 1, 'active', 'test', 'words')`,
        OWNER,
        AGENT,
      ],
      [
        `INSERT INTO job_occurrences (id, job_id, owner_id, agent_id, stable_key, status,
          deployment_id, authority_epoch, fencing_token, attempt_count, deadline_at,
          work_lease_id, work_lease_holder_id, work_lease_acquired_at, work_lease_expires_at)
         VALUES ('occurrence', 'job', ?, ?, 'key', 'running', ?, 1, 1, 1, ?, 'held', 'killed', ?, ?)`,
        OWNER,
        AGENT,
        DEPLOYMENT,
        HOURS_LATER,
        KILLED_AT,
        HOURS_LATER,
      ],
    ]);
    const { repository, recovery } = await startAgain();
    await repository.close();
    expect(recovery.retryableJobOccurrenceIds).toEqual(["occurrence"]);
    expect(recovery.expiredWorkLeaseOccurrenceIds).toEqual(["occurrence"]);
  });

  it("puts back the memory it was filing", async () => {
    leaveBehind([
      [
        `INSERT INTO memory_generations (id, owner_id, agent_id, status, model_descriptor_ref,
          policy_version) VALUES ('generation', ?, ?, 'completed', 'model', 'policy')`,
        OWNER,
        AGENT,
      ],
      [
        `INSERT INTO memory_records (id, owner_id, agent_id, revision, status, content_ref,
          classification, source_thread_id, inference, confidence_permille, policy_version, updated_at)
         VALUES ('memory', ?, ?, 1, 'active', 'words', 'private', 'thread', 0, 1000, 'policy', ?)`,
        OWNER,
        AGENT,
        KILLED_AT,
      ],
      [
        `INSERT INTO memory_projection_jobs (id, memory_id, memory_revision, generation_id, operation,
          status, attempt_count, claimed_by, claimed_at, claim_expires_at)
         VALUES ('filing', 'memory', 1, 'generation', 'upsert', 'claimed', 1, 'killed', ?, ?)`,
        KILLED_AT,
        HOURS_LATER,
      ],
    ]);
    const { repository } = await startAgain();
    await repository.close();
    expect(
      read(
        "SELECT status, claimed_by AS claimedBy, next_retry_at AS at FROM memory_projection_jobs",
      ),
    ).toEqual({ status: "retry_wait", claimedBy: null, at: STARTED_AT });
  });

  it("starts at once although the killed version's hold runs for hours, and counts on from it", async () => {
    const { repository } = await startAgain();
    try {
      const input = { ownerId: OWNER, agentId: AGENT, deploymentId: DEPLOYMENT };
      await expect(repository.startService(input)).resolves.toEqual({
        deploymentId: DEPLOYMENT,
        authorityEpoch: 1,
        fencingToken: 3,
      });
      await expect(repository.startService(input)).resolves.toMatchObject({ fencingToken: 4 });
    } finally {
      await repository.close();
    }
    expect(read("SELECT fencing_token AS start FROM deployments")).toEqual({ start: 4 });
  });

  it("leaves no hold that a version from before would have to wait for", async () => {
    const { repository } = await startAgain();
    await repository.startService({ ownerId: OWNER, agentId: AGENT, deploymentId: DEPLOYMENT });
    await repository.close();
    expect(
      read(
        "SELECT released_at AS releasedAt, expires_at AS expiresAt FROM authority_leases WHERE fencing_token = 3",
      ),
    ).toEqual({ releasedAt: STARTED_AT, expiresAt: STARTED_AT });
  });

  it("refuses to start on a database that belongs to another deployment", async () => {
    const { repository } = await startAgain();
    try {
      await expect(
        repository.startService({
          ownerId: OWNER,
          agentId: AGENT,
          deploymentId: createDeploymentId("deployment-elsewhere"),
        }),
      ).rejects.toMatchObject({ code: "PORT_NOT_AUTHORITATIVE" });
    } finally {
      await repository.close();
    }
    expect(read("SELECT fencing_token AS start FROM deployments")).toEqual({ start: 2 });
  });
});
