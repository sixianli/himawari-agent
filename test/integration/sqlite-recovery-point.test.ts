import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createAgentId,
  createBackupId,
  createDeploymentId,
  createOwnerId,
} from "@himawari-agent/domain";
import {
  acquireStateRootLock,
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  RECOVERY_POINT_ERROR_CODES,
  RecoveryPointError,
  type RecoveryPointFaultStage,
  SqliteRecoveryPointAdapter,
} from "@himawari-agent/persistence-sqlite";
import {
  ContentAddressedCiphertextStore,
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";

const OWNER_ID = createOwnerId("owner-recovery-point");
const AGENT_ID = createAgentId("agent-recovery-point");
const DEPLOYMENT_ID = createDeploymentId("deployment-recovery-point");
const BACKUP_KEY = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
const PAYLOAD_KEY = Uint8Array.from({ length: 32 }, (_, index) => 255 - index);
const CREATED_AT = "2026-08-01T00:00:00.000Z";
const PLAINTEXT = new TextEncoder().encode("只允许恢复到经过验证的同机 state root");
const temporaryRoots: string[] = [];

interface Fixture {
  readonly stateRoot: string;
  readonly databasePath: string;
  readonly payloadRelativePath: string;
  readonly keys: InMemoryDevelopmentSecretSource;
  readonly protector: EnvelopePayloadProtector;
  readonly adapter: SqliteRecoveryPointAdapter;
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true })));
});

async function fixture(
  options: {
    readonly fault?: (
      stage: RecoveryPointFaultStage,
      context: Readonly<{ temporaryRoot: string | null }>,
    ) => void | Promise<void>;
    readonly expectedSchemaSequence?: number;
  } = {},
): Promise<Fixture> {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-recovery-point-"));
  temporaryRoots.push(stateRoot);
  await Promise.all(
    ["data", "runtime", "cache"].map((name) =>
      mkdir(path.join(stateRoot, name), { recursive: true, mode: 0o700 }),
    ),
  );
  await writeFile(path.join(stateRoot, "runtime", "must-not-copy.sock"), "runtime-secret", {
    mode: 0o600,
  });
  await writeFile(path.join(stateRoot, "cache", "must-not-copy.cache"), "cache-secret", {
    mode: 0o600,
  });
  const databasePath = path.join(stateRoot, "data", "product.sqlite");
  const database = openQualifiedDatabase(databasePath);
  applyMigrations(database, await loadBundledMigrations());
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT_ID, OWNER_ID);
  database
    .prepare(
      `INSERT INTO deployments (
        id, owner_id, agent_id, revision, status, authority_epoch, fencing_token
      ) VALUES (?, ?, ?, 0, 'active', 1, 1)`,
    )
    .run(DEPLOYMENT_ID, OWNER_ID, AGENT_ID);

  const keys = new InMemoryDevelopmentSecretSource({
    "backup-kek@v1": BACKUP_KEY,
    "payload-kek@v1": PAYLOAD_KEY,
  });
  const protector = new EnvelopePayloadProtector({
    keys,
    activeKey: { keyRef: "payload-kek", kekVersion: "v1", dekVersion: "dek-v1" },
  });
  const protectedPayload = await protector.protect({
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    ref: "payload-recovery-point",
    dataClassification: "restricted",
    contentType: "text/plain",
    plaintext: PLAINTEXT,
    createdAt: CREATED_AT,
  });
  const ciphertextFiles = new ContentAddressedCiphertextStore(
    path.join(stateRoot, "data", "payload-ciphertext"),
  );
  await ciphertextFiles.initialize();
  const fileReference = await ciphertextFiles.put(protectedPayload.ciphertext);
  database
    .prepare(
      `INSERT INTO payloads (
        ref, owner_id, agent_id, classification, storage_kind, ciphertext,
        ciphertext_path, content_digest, encryption_algorithm, key_ref,
        lifecycle_state, created_at, content_type, encryption_metadata_json
      ) VALUES (?, ?, ?, ?, 'ciphertext_file', NULL, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    )
    .run(
      protectedPayload.ref,
      OWNER_ID,
      AGENT_ID,
      protectedPayload.dataClassification,
      fileReference.relativePath,
      protectedPayload.contentDigest,
      protectedPayload.encryption.algorithm,
      protectedPayload.encryption.keyRef,
      protectedPayload.createdAt,
      protectedPayload.contentType,
      JSON.stringify(protectedPayload.encryption),
    );
  database
    .prepare(
      `INSERT INTO reliable_events (
        id, owner_id, agent_id, idempotency_key, topic, payload_ref,
        publication_state, occurred_at
      ) VALUES ('event-recovery-point', ?, ?, 'recovery-point', 'test', ?, 'pending', ?)`,
    )
    .run(OWNER_ID, AGENT_ID, protectedPayload.ref, CREATED_AT);
  database
    .prepare(
      `INSERT INTO gateway_read_model_metadata (key, value, updated_at)
      VALUES ('restore-proof', 'before-backup', ?)`,
    )
    .run(CREATED_AT);
  database.close();

  const adapter = new SqliteRecoveryPointAdapter({
    stateRoot,
    databasePath,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    deploymentId: DEPLOYMENT_ID,
    authorityEpoch: 1,
    keys,
    backupKey: { ref: "backup-kek", version: "v1" },
    payloadProtector: protector,
    now: () => CREATED_AT,
    ...(options.expectedSchemaSequence === undefined
      ? {}
      : { expectedSchemaSequence: options.expectedSchemaSequence }),
    ...(options.fault ? { fault: options.fault } : {}),
  });
  return {
    stateRoot,
    databasePath,
    payloadRelativePath: fileReference.relativePath,
    keys,
    protector,
    adapter,
  };
}

function recoveryState(backupId: string) {
  return Object.freeze({
    id: createBackupId(backupId),
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    status: "creating" as const,
    manifestRef: null,
  });
}

async function seedRuntimeCheckpoint(
  databasePath: string,
  protector: EnvelopePayloadProtector,
): Promise<void> {
  const protectedContext = await protector.protect({
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    ref: "payload-recovery-point",
    dataClassification: "restricted",
    contentType: "text/plain",
    plaintext: PLAINTEXT,
    createdAt: CREATED_AT,
  });
  const protectedAnswer = await protector.protect({
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    ref: "payload-recovery-answer",
    dataClassification: "private",
    contentType: "text/plain",
    plaintext: new TextEncoder().encode("restored answer"),
    createdAt: CREATED_AT,
  });
  const protectedWorker = await protector.protect({
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    ref: "payload-recovery-worker",
    dataClassification: "private",
    contentType: "text/plain",
    plaintext: new TextEncoder().encode("worker result"),
    createdAt: CREATED_AT,
  });
  const database = openQualifiedDatabase(databasePath);
  database
    .prepare(
      `INSERT INTO payloads (
        ref, owner_id, agent_id, classification, storage_kind, ciphertext,
        content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at,
        content_type, encryption_metadata_json
      ) VALUES (?, ?, ?, ?, 'sqlite_blob', ?, ?, ?, ?, 'active', ?, ?, ?)`,
    )
    .run(
      protectedWorker.ref,
      OWNER_ID,
      AGENT_ID,
      protectedWorker.dataClassification,
      protectedWorker.ciphertext,
      protectedWorker.contentDigest,
      protectedWorker.encryption.algorithm,
      protectedWorker.encryption.keyRef,
      protectedWorker.createdAt,
      protectedWorker.contentType,
      JSON.stringify(protectedWorker.encryption),
    );
  database
    .prepare(
      `INSERT INTO payloads (
        ref, owner_id, agent_id, classification, storage_kind, ciphertext, content_digest,
        encryption_algorithm, key_ref, lifecycle_state, created_at, content_type,
        encryption_metadata_json
      ) VALUES (?, ?, ?, ?, 'sqlite_blob', ?, ?, ?, ?, 'active', ?, ?, ?)`,
    )
    .run(
      protectedAnswer.ref,
      OWNER_ID,
      AGENT_ID,
      protectedAnswer.dataClassification,
      protectedAnswer.ciphertext,
      protectedAnswer.contentDigest,
      protectedAnswer.encryption.algorithm,
      protectedAnswer.encryption.keyRef,
      protectedAnswer.createdAt,
      protectedAnswer.contentType,
      JSON.stringify(protectedAnswer.encryption),
    );
  database
    .prepare(
      `INSERT INTO threads (
        id, owner_id, agent_id, revision, status, created_at, updated_at
      ) VALUES ('thread-recovery-checkpoint', ?, ?, 0, 'open', ?, ?)`,
    )
    .run(OWNER_ID, AGENT_ID, CREATED_AT, CREATED_AT);
  database
    .prepare(
      `INSERT INTO triggers (
        id, owner_id, agent_id, thread_id, idempotency_key, source_type,
        source_id, payload_ref, source_proof_ref, occurred_at
      ) VALUES ('trigger-recovery-checkpoint', ?, ?, 'thread-recovery-checkpoint',
        'trigger-recovery-checkpoint', 'user_message', 'fixture', ?, 'fixture-proof', ?)`,
    )
    .run(OWNER_ID, AGENT_ID, "payload-recovery-point", CREATED_AT);
  database
    .prepare(
      `INSERT INTO runs (
        id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
        status, created_at, updated_at
      ) VALUES ('run-recovery-checkpoint', ?, ?, 'thread-recovery-checkpoint',
        'session-recovery-checkpoint', 'trigger-recovery-checkpoint', 1, 'running', ?, ?)`,
    )
    .run(OWNER_ID, AGENT_ID, CREATED_AT, CREATED_AT);
  database
    .prepare(
      `INSERT INTO run_coordination_checkpoints (
        run_id, owner_id, agent_id, revision, phase, context_ref,
        runtime_event_count, last_trace_event_id, terminal_status,
        output_kind, final_answer_ref, diagnostic_code, updated_at
      ) VALUES ('run-recovery-checkpoint', ?, ?, 1, 'runtime_settled', ?,
        3, NULL, 'completed', 'assistant-answer', ?, NULL, ?)`,
    )
    .run(OWNER_ID, AGENT_ID, "payload-recovery-point", "payload-recovery-answer", CREATED_AT);
  database
    .prepare(
      `INSERT INTO run_coordination_worker_results (
        run_id, owner_id, agent_id, worker_run_id, result_ref
      ) VALUES ('run-recovery-checkpoint', ?, ?, '__proto__', ?)`,
    )
    .run(OWNER_ID, AGENT_ID, "payload-recovery-worker");
  database
    .prepare(
      `INSERT INTO run_payload_artifacts (
        owner_id, agent_id, run_id, purpose, operation_key, payload_ref,
        content_digest, content_type, classification, created_at
      ) VALUES
        (?, ?, 'run-recovery-checkpoint', 'context', 'context-recovery',
          'payload-recovery-point', ?, 'text/plain', 'restricted', ?),
        (?, ?, 'run-recovery-checkpoint', 'final_answer', 'answer-recovery',
          'payload-recovery-answer', ?, 'text/plain', 'private', ?),
        (?, ?, 'run-recovery-checkpoint', 'worker_result', '__proto__',
          'payload-recovery-worker', ?, 'text/plain', 'private', ?)`,
    )
    .run(
      OWNER_ID,
      AGENT_ID,
      protectedContext.contentDigest,
      CREATED_AT,
      OWNER_ID,
      AGENT_ID,
      protectedAnswer.contentDigest,
      CREATED_AT,
      OWNER_ID,
      AGENT_ID,
      protectedWorker.contentDigest,
      CREATED_AT,
    );
  database
    .prepare(
      `INSERT INTO model_budget_accounts (
        owner_id, agent_id, account_id, parent_kind, run_id, occurrence_id,
        data_classification, reserved_cost_micros, spent_cost_micros,
        status, revision
      ) VALUES (?, ?, 'run:run-recovery-checkpoint', 'run',
        'run-recovery-checkpoint', NULL, 'private', 0, 12, 'active', 2)`,
    )
    .run(OWNER_ID, AGENT_ID);
  database
    .prepare(
      `INSERT INTO model_budget_allocations (
        owner_id, agent_id, account_id, operation_key, model_ref,
        data_classification, estimated_cost_micros, actual_cost_micros,
        status, reserved_at, started_at, observed_at, settled_at, reason_code
      ) VALUES (?, ?, 'run:run-recovery-checkpoint', 'model-call-recovery',
        'approved-model-v1', 'private', 12, 12, 'settled', ?, ?, NULL, ?, NULL)`,
    )
    .run(OWNER_ID, AGENT_ID, CREATED_AT, CREATED_AT, CREATED_AT);
  database.close();
}

async function expectRecoveryCode(action: Promise<unknown>, code: string) {
  try {
    await action;
    throw new Error("expected RecoveryPointError");
  } catch (error) {
    expect(error).toBeInstanceOf(RecoveryPointError);
    expect((error as RecoveryPointError).code).toBe(code);
  }
}

function readProof(databasePath: string): string {
  const database = openQualifiedDatabase(databasePath);
  try {
    return database
      .prepare("SELECT value FROM gateway_read_model_metadata WHERE key = 'restore-proof'")
      .pluck()
      .get() as string;
  } finally {
    database.close();
  }
}

function updateProof(databasePath: string, value: string): void {
  const database = openQualifiedDatabase(databasePath);
  try {
    database
      .prepare("UPDATE gateway_read_model_metadata SET value = ? WHERE key = 'restore-proof'")
      .run(value);
  } finally {
    database.close();
  }
}

function adapterWith(
  source: Fixture,
  options: {
    readonly keys?: InMemoryDevelopmentSecretSource;
    readonly expectedSchemaSequence?: number;
    readonly expectedSchemaFingerprint?: string;
    readonly fault?: (
      stage: RecoveryPointFaultStage,
      context: Readonly<{ temporaryRoot: string | null }>,
    ) => void | Promise<void>;
  },
) {
  return new SqliteRecoveryPointAdapter({
    stateRoot: source.stateRoot,
    databasePath: source.databasePath,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    deploymentId: DEPLOYMENT_ID,
    authorityEpoch: 1,
    keys: options.keys ?? source.keys,
    backupKey: { ref: "backup-kek", version: "v1" },
    payloadProtector: source.protector,
    now: () => CREATED_AT,
    ...(options.expectedSchemaSequence === undefined
      ? {}
      : { expectedSchemaSequence: options.expectedSchemaSequence }),
    ...(options.expectedSchemaFingerprint === undefined
      ? {}
      : { expectedSchemaFingerprint: options.expectedSchemaFingerprint }),
    ...(options.fault ? { fault: options.fault } : {}),
  });
}

describe("encrypted same-host SQLite recovery points", () => {
  it("backs up and restores empty durable metadata alongside encrypted content", async () => {
    const { adapter, databasePath, stateRoot } = await fixture();
    const database = openQualifiedDatabase(databasePath);
    database
      .prepare(`INSERT INTO payloads (
      ref, owner_id, agent_id, classification, storage_kind, ciphertext,
      content_digest, lifecycle_state, created_at, content_type
    ) VALUES (?, ?, ?, 'private', 'sqlite_blob', X'', ?, 'active', ?,
      'application/x-himawari-metadata')`)
      .run(
        "metadata:approval-intent:test",
        OWNER_ID,
        AGENT_ID,
        "metadata:metadata:approval-intent:test",
        CREATED_AT,
      );
    database.close();
    const report = await adapter.createNamed("metadata-backup");
    expect(report.payloadCount).toBe(2);
    expect((await adapter.verifyNamed("metadata-backup")).fullIntegrityCheck).toBe("ok");
    await adapter.restoreNamed("metadata-backup", stateRoot);
    const restored = openQualifiedDatabase(databasePath);
    try {
      expect(
        restored
          .prepare("SELECT content_digest, length(ciphertext) AS bytes FROM payloads WHERE ref = ?")
          .get("metadata:approval-intent:test"),
      ).toEqual({
        content_digest: "metadata:metadata:approval-intent:test",
        bytes: 0,
      });
    } finally {
      restored.close();
    }
  });

  it.each([
    ["body", "UPDATE payloads SET ciphertext = X'01' WHERE ref LIKE 'metadata:%'"],
    ["digest", "UPDATE payloads SET content_digest = 'changed' WHERE ref LIKE 'metadata:%'"],
    ["type", "UPDATE payloads SET content_type = 'text/plain' WHERE ref LIKE 'metadata:%'"],
    ["key", "UPDATE payloads SET key_ref = 'unexpected-key' WHERE ref LIKE 'metadata:%'"],
  ])("rejects a malformed metadata placeholder: %s", async (_name, mutation) => {
    const { adapter, databasePath } = await fixture();
    const database = openQualifiedDatabase(databasePath);
    database
      .prepare(`INSERT INTO payloads (
      ref, owner_id, agent_id, classification, storage_kind, ciphertext,
      content_digest, lifecycle_state, created_at, content_type
    ) VALUES ('metadata:test', ?, ?, 'private', 'sqlite_blob', X'',
      'metadata:metadata:test', 'active', ?, 'application/x-himawari-metadata')`)
      .run(OWNER_ID, AGENT_ID, CREATED_AT);
    database.exec(mutation);
    database.close();
    await expect(adapter.createNamed("invalid-metadata")).rejects.toMatchObject({
      code: RECOVERY_POINT_ERROR_CODES.PAYLOAD_INVALID,
    });
  });

  it("[I-261211-ba0u] encrypts and verifies the database a piece at a time, so memory does not grow with its size", async () => {
    const source = await fixture();
    const filler = openQualifiedDatabase(source.databasePath);
    filler.exec("CREATE TABLE size_filler (id INTEGER PRIMARY KEY, body BLOB NOT NULL)");
    const insert = filler.prepare("INSERT INTO size_filler (body) VALUES (zeroblob(1048576))");
    filler.transaction(() => {
      for (let index = 0; index < 96; index += 1) insert.run();
    })();
    filler.close();
    const baseline = process.memoryUsage().arrayBuffers;
    let peak = baseline;
    const sampler = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().arrayBuffers);
    }, 2);
    try {
      const created = await source.adapter.create(recoveryState(createBackupId("backup-large")));
      expect(created).toMatchObject({ fullIntegrityCheck: "ok" });
    } finally {
      clearInterval(sampler);
    }
    expect(peak - baseline).toBeLessThan(48 * 1024 * 1024);
  }, 60_000);

  it("[I-261210-stnr] finishes the snapshot while the service keeps writing to the database from another connection", async () => {
    const source = await fixture();
    const filler = openQualifiedDatabase(source.databasePath);
    filler.exec("CREATE TABLE snapshot_filler (id INTEGER PRIMARY KEY, body BLOB NOT NULL)");
    const insert = filler.prepare("INSERT INTO snapshot_filler (body) VALUES (?)");
    filler.transaction(() => {
      for (let index = 0; index < 3000; index += 1) insert.run(Buffer.alloc(4096, index % 251));
    })();
    const touch = filler.prepare("UPDATE snapshot_filler SET body = ? WHERE id = 1");
    let writes = 0;
    let writing = true;
    const write = () => {
      if (!writing) return;
      touch.run(Buffer.alloc(4096, writes % 251));
      writes += 1;
      setImmediate(write);
    };
    setImmediate(write);
    try {
      const backupId = createBackupId("backup-under-writes");
      const created = await Promise.race([
        source.adapter.create(recoveryState(backupId)),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("snapshot never finished under writes")), 20_000),
        ),
      ]);
      expect(created).toMatchObject({ backupId, fullIntegrityCheck: "ok" });
      expect(writes).toBeGreaterThan(0);
    } finally {
      writing = false;
      filler.close();
    }
  }, 30_000);

  it("creates, authenticates, verifies and atomically restores the allowlisted state", async () => {
    const source = await fixture();
    const backupId = createBackupId("backup-real-drill");
    const created = await source.adapter.create(recoveryState(backupId));

    expect(created).toMatchObject({
      backupId,
      fileCount: 2,
      payloadCount: 1,
      outboxRowCount: 1,
      fullIntegrityCheck: "ok",
      quickIntegrityCheck: "ok",
      retainUntil: "2026-08-31T00:00:00.000Z",
    });
    await expect(source.adapter.verify(backupId)).resolves.toEqual(created);

    const backupDirectory = path.join(source.stateRoot, "recovery-points", backupId);
    const serializedBackup = Buffer.concat(
      await Promise.all(
        [
          "manifest.json",
          ...(await readdir(path.join(backupDirectory, "objects"))).map(
            (name) => `objects/${name}`,
          ),
        ].map((name) => readFile(path.join(backupDirectory, name))),
      ),
    ).toString("utf8");
    expect(serializedBackup).not.toContain(new TextDecoder().decode(PLAINTEXT));
    expect(serializedBackup).not.toContain("runtime-secret");
    expect(serializedBackup).not.toContain("cache-secret");

    updateProof(source.databasePath, "after-backup");
    await expect(source.adapter.restore(backupId, source.stateRoot)).resolves.toEqual(created);
    expect(readProof(source.databasePath)).toBe("before-backup");
    expect(
      await readdir(source.stateRoot).then((entries) =>
        entries.filter((entry) => entry.startsWith(".restore-")),
      ),
    ).toEqual([]);
  });

  it("[P3-1] keeps the memory search index only inside the encrypted backup and never copies local model files", async () => {
    const source = await fixture();
    const vector = Buffer.alloc(16);
    for (const [index, value] of [0.123456, -0.654321, 0.987654, -0.246813].entries())
      vector.writeFloatLE(value, index * 4);
    const term = "zebrapluto";
    const database = openQualifiedDatabase(source.databasePath);
    database
      .prepare(
        `INSERT INTO memory_records (id, owner_id, agent_id, revision, status, content_ref,
           classification, inference, confidence_permille, policy_version, updated_at)
         VALUES ('memory-indexed', ?, ?, 1, 'active', 'payload-recovery-point', 'private', 0, 900,
           'memory-capture:v2', ?)`,
      )
      .run(OWNER_ID, AGENT_ID, CREATED_AT);
    const indexed = database
      .prepare(
        `INSERT INTO memory_search_index (memory_id, owner_id, agent_id, memory_revision,
           embedding_model, embedding_dimensions, embedding, indexed_at)
         VALUES ('memory-indexed', ?, ?, 1, 'jina-embeddings-v5-text-small-retrieval-int8#fixture', 4, ?, ?)`,
      )
      .run(OWNER_ID, AGENT_ID, vector, CREATED_AT);
    database
      .prepare("INSERT INTO memory_search_terms (rowid, terms) VALUES (?, ?)")
      .run(indexed.lastInsertRowid, term);
    database.close();
    const modelDirectory = path.join(source.stateRoot, "models", "jina", "a".repeat(64));
    await mkdir(modelDirectory, { recursive: true });
    await writeFile(path.join(modelDirectory, "model.onnx"), "local-model-weights-sentinel");

    const backupId = createBackupId("backup-memory-index");
    await source.adapter.create(recoveryState(backupId));
    const backupDirectory = path.join(source.stateRoot, "recovery-points", backupId);
    const names = await readdir(backupDirectory, { recursive: true });
    const files = await Promise.all(
      names.map(async (name) => {
        const filename = path.join(backupDirectory, name);
        return readFile(filename).catch(() => Buffer.alloc(0));
      }),
    );
    const serialized = Buffer.concat(files);
    expect(serialized.includes(vector)).toBe(false);
    expect(serialized.includes(Buffer.from(term))).toBe(false);
    expect(serialized.includes(Buffer.from("local-model-weights-sentinel"))).toBe(false);
    expect(names.some((name) => name.includes("models"))).toBe(false);
    expect(names.filter((name) => name.includes("plaintext"))).toEqual([]);
    const plain = await readFile(source.databasePath);
    expect(plain.includes(vector)).toBe(true);
  });

  it("retains a runtime checkpoint and worker reference across encrypted backup restore", async () => {
    const source = await fixture();
    await seedRuntimeCheckpoint(source.databasePath, source.protector);
    const backupId = createBackupId("backup-runtime-checkpoint");
    const created = await source.adapter.create(recoveryState(backupId));
    expect(created.payloadCount).toBe(3);

    updateProof(source.databasePath, "checkpoint-after-backup");
    const mutated = openQualifiedDatabase(source.databasePath);
    try {
      mutated
        .prepare(
          "DELETE FROM run_coordination_worker_results WHERE run_id = 'run-recovery-checkpoint'",
        )
        .run();
      mutated
        .prepare(
          "DELETE FROM run_coordination_checkpoints WHERE run_id = 'run-recovery-checkpoint'",
        )
        .run();
      mutated
        .prepare("DELETE FROM run_payload_artifacts WHERE run_id = 'run-recovery-checkpoint'")
        .run();
      mutated
        .prepare(
          "DELETE FROM model_budget_allocations WHERE account_id = 'run:run-recovery-checkpoint'",
        )
        .run();
      mutated
        .prepare(
          "DELETE FROM model_budget_accounts WHERE account_id = 'run:run-recovery-checkpoint'",
        )
        .run();
      mutated
        .prepare(
          "DELETE FROM payloads WHERE ref IN ('payload-recovery-answer', 'payload-recovery-worker')",
        )
        .run();
    } finally {
      mutated.close();
    }
    await expect(source.adapter.restore(backupId, source.stateRoot)).resolves.toEqual(created);

    const database = openQualifiedDatabase(source.databasePath);
    try {
      expect(
        database
          .prepare(
            `SELECT run_id, phase, context_ref, runtime_event_count, terminal_status,
              output_kind, final_answer_ref
            FROM run_coordination_checkpoints WHERE run_id = 'run-recovery-checkpoint'`,
          )
          .get(),
      ).toEqual({
        run_id: "run-recovery-checkpoint",
        phase: "runtime_settled",
        context_ref: "payload-recovery-point",
        runtime_event_count: 3,
        terminal_status: "completed",
        output_kind: "assistant-answer",
        final_answer_ref: "payload-recovery-answer",
      });
      expect(
        database
          .prepare(
            `SELECT worker_run_id, result_ref FROM run_coordination_worker_results
            WHERE run_id = 'run-recovery-checkpoint'`,
          )
          .get(),
      ).toEqual({ worker_run_id: "__proto__", result_ref: "payload-recovery-worker" });
      expect(
        database
          .prepare(
            `SELECT purpose, operation_key, payload_ref FROM run_payload_artifacts
            WHERE run_id = 'run-recovery-checkpoint' ORDER BY purpose`,
          )
          .all(),
      ).toEqual([
        {
          purpose: "context",
          operation_key: "context-recovery",
          payload_ref: "payload-recovery-point",
        },
        {
          purpose: "final_answer",
          operation_key: "answer-recovery",
          payload_ref: "payload-recovery-answer",
        },
        {
          purpose: "worker_result",
          operation_key: "__proto__",
          payload_ref: "payload-recovery-worker",
        },
      ]);
      expect(
        database
          .prepare(
            `SELECT account_id, reserved_cost_micros, spent_cost_micros, status, revision
             FROM model_budget_accounts WHERE account_id = 'run:run-recovery-checkpoint'`,
          )
          .get(),
      ).toEqual({
        account_id: "run:run-recovery-checkpoint",
        reserved_cost_micros: 0,
        spent_cost_micros: 12,
        status: "active",
        revision: 2,
      });
      expect(
        database
          .prepare(
            `SELECT operation_key, model_ref, estimated_cost_micros, actual_cost_micros, status
             FROM model_budget_allocations
             WHERE account_id = 'run:run-recovery-checkpoint'`,
          )
          .get(),
      ).toEqual({
        operation_key: "model-call-recovery",
        model_ref: "approved-model-v1",
        estimated_cost_micros: 12,
        actual_cost_micros: 12,
        status: "settled",
      });
      expect(database.pragma("foreign_key_check")).toEqual([]);
    } finally {
      database.close();
    }
  });

  it("refuses restore while the service state-root lock is held", async () => {
    const source = await fixture();
    const backupId = createBackupId("backup-running-service");
    await source.adapter.create(recoveryState(backupId));
    const lock = await acquireStateRootLock(source.stateRoot);
    try {
      await expectRecoveryCode(
        source.adapter.restore(backupId, source.stateRoot),
        RECOVERY_POINT_ERROR_CODES.TARGET_NOT_STOPPED,
      );
    } finally {
      await lock.release();
    }
  });

  it("cleans every interrupted create stage and marks the attempt failed", async () => {
    const source = await fixture();
    const stages: readonly RecoveryPointFaultStage[] = [
      "create.after-source-marker",
      "create.after-sqlite-snapshot",
      "create.after-encryption",
      "create.before-commit",
    ];
    for (const [index, stage] of stages.entries()) {
      const backupId = `backup-create-interrupt-${index}`;
      const adapter = adapterWith(source, {
        fault: (actual) => {
          if (actual === stage) throw new Error("injected interruption");
        },
      });
      await expectRecoveryCode(
        adapter.create(recoveryState(backupId)),
        RECOVERY_POINT_ERROR_CODES.CREATE_FAILED,
      );
      const database = openQualifiedDatabase(source.databasePath);
      try {
        expect(
          database.prepare("SELECT status FROM recovery_points WHERE id = ?").pluck().get(backupId),
        ).toBe("failed");
      } finally {
        database.close();
      }
      expect(
        await readdir(path.join(source.stateRoot, "recovery-points")).then((entries) =>
          entries.filter((entry) => entry.includes(backupId)),
        ),
      ).toEqual([]);
    }
  });

  it("treats disk-full as a failed create without exposing a partial recovery point", async () => {
    const source = await fixture();
    const adapter = adapterWith(source, {
      fault: (stage) => {
        if (stage !== "create.after-sqlite-snapshot") return;
        const error = new Error("fixture disk full") as NodeJS.ErrnoException;
        error.code = "ENOSPC";
        throw error;
      },
    });
    await expectRecoveryCode(
      adapter.create(recoveryState("backup-disk-full")),
      RECOVERY_POINT_ERROR_CODES.CREATE_FAILED,
    );
    await expect(
      readFile(path.join(source.stateRoot, "recovery-points", "backup-disk-full", "manifest.json")),
    ).rejects.toThrow();
  });

  it("cleans every interrupted verification stage", async () => {
    const source = await fixture();
    const backupId = createBackupId("backup-verify-interrupt");
    await source.adapter.create(recoveryState(backupId));
    const stages: readonly RecoveryPointFaultStage[] = [
      "verify.after-manifest-authentication",
      "verify.after-decryption",
      "verify.after-integrity",
      "verify.after-payload-authentication",
    ];
    for (const stage of stages) {
      const adapter = adapterWith(source, {
        fault: (actual) => {
          if (actual === stage)
            throw new RecoveryPointError(
              RECOVERY_POINT_ERROR_CODES.DIGEST_MISMATCH,
              "injected verification interruption",
            );
        },
      });
      await expectRecoveryCode(
        adapter.verify(backupId),
        RECOVERY_POINT_ERROR_CODES.DIGEST_MISMATCH,
      );
      expect(
        await readdir(path.join(source.stateRoot, "recovery-points")).then((entries) =>
          entries.filter((entry) => entry.includes(".verify-")),
        ),
      ).toEqual([]);
    }
  });

  it("rolls the current data directory back after every interrupted restore switch stage", async () => {
    const source = await fixture();
    const backupId = createBackupId("backup-restore-interrupt");
    await source.adapter.create(recoveryState(backupId));
    const stages: readonly RecoveryPointFaultStage[] = [
      "restore.before-switch",
      "restore.after-current-data-moved",
      "restore.after-switch",
    ];
    for (const stage of stages) {
      updateProof(source.databasePath, `current-${stage}`);
      const adapter = adapterWith(source, {
        fault: (actual) => {
          if (actual === stage)
            throw new RecoveryPointError(
              RECOVERY_POINT_ERROR_CODES.ATOMIC_SWITCH_FAILED,
              "injected restore interruption",
            );
        },
      });
      await expectRecoveryCode(
        adapter.restore(backupId, source.stateRoot),
        RECOVERY_POINT_ERROR_CODES.ATOMIC_SWITCH_FAILED,
      );
      expect(readProof(source.databasePath)).toBe(`current-${stage}`);
    }
  });

  it("rejects manifest tampering, encrypted-object tampering and a wrong key", async () => {
    const manifestSource = await fixture();
    const manifestBackup = createBackupId("backup-manifest-tamper");
    await manifestSource.adapter.create(recoveryState(manifestBackup));
    const manifestPath = path.join(
      manifestSource.stateRoot,
      "recovery-points",
      manifestBackup,
      "manifest.json",
    );
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      authentication: { value: string };
    };
    const originalAuthentication = Buffer.from(manifest.authentication.value, "base64url");
    const tamperedAuthentication = Buffer.from(originalAuthentication);
    tamperedAuthentication.writeUInt8(tamperedAuthentication.readUInt8(0) ^ 0xff, 0);
    expect(tamperedAuthentication.equals(originalAuthentication)).toBe(false);
    manifest.authentication.value = tamperedAuthentication.toString("base64url");
    await writeFile(manifestPath, `${JSON.stringify(manifest)}\n`, { mode: 0o600 });
    await expectRecoveryCode(
      manifestSource.adapter.verify(manifestBackup),
      RECOVERY_POINT_ERROR_CODES.AUTHENTICATION_FAILED,
    );

    const objectSource = await fixture();
    const objectBackup = createBackupId("backup-object-tamper");
    await objectSource.adapter.create(recoveryState(objectBackup));
    const objectManifest = JSON.parse(
      await readFile(
        path.join(objectSource.stateRoot, "recovery-points", objectBackup, "manifest.json"),
        "utf8",
      ),
    ) as { files: Array<{ objectName: string }> };
    const objectPath = path.join(
      objectSource.stateRoot,
      "recovery-points",
      objectBackup,
      "objects",
      objectManifest.files[0]?.objectName as string,
    );
    const objectBytes = new Uint8Array(await readFile(objectPath));
    objectBytes[0] = (objectBytes[0] ?? 0) ^ 0xff;
    await writeFile(objectPath, objectBytes, { mode: 0o600 });
    await expectRecoveryCode(
      objectSource.adapter.verify(objectBackup),
      RECOVERY_POINT_ERROR_CODES.DIGEST_MISMATCH,
    );

    const keySource = await fixture();
    const keyBackup = createBackupId("backup-wrong-key");
    await keySource.adapter.create(recoveryState(keyBackup));
    const wrongKeys = new InMemoryDevelopmentSecretSource({
      "backup-kek@v1": Uint8Array.from({ length: 32 }, () => 42),
      "payload-kek@v1": PAYLOAD_KEY,
    });
    await expectRecoveryCode(
      adapterWith(keySource, { keys: wrongKeys }).verify(keyBackup),
      RECOVERY_POINT_ERROR_CODES.AUTHENTICATION_FAILED,
    );
  });

  it("rejects an incompatible schema, SQLite corruption and Payload authentication failure", async () => {
    const schemaSource = await fixture();
    const schemaBackup = createBackupId("backup-schema-mismatch");
    await schemaSource.adapter.create(recoveryState(schemaBackup));
    await expectRecoveryCode(
      adapterWith(schemaSource, { expectedSchemaSequence: 999 }).verify(schemaBackup),
      RECOVERY_POINT_ERROR_CODES.SCHEMA_MISMATCH,
    );
    await expectRecoveryCode(
      adapterWith(schemaSource, { expectedSchemaFingerprint: "0".repeat(64) }).verify(schemaBackup),
      RECOVERY_POINT_ERROR_CODES.SCHEMA_MISMATCH,
    );

    const sqliteSource = await fixture();
    const sqliteBackup = createBackupId("backup-sqlite-corrupt");
    await sqliteSource.adapter.create(recoveryState(sqliteBackup));
    const sqliteAdapter = adapterWith(sqliteSource, {
      fault: async (stage, context) => {
        if (stage === "verify.after-decryption" && context.temporaryRoot) {
          await writeFile(
            path.join(context.temporaryRoot, "data", "product.sqlite"),
            Uint8Array.from({ length: 4096 }, () => 0xff),
          );
        }
      },
    });
    await expectRecoveryCode(
      sqliteAdapter.verify(sqliteBackup),
      RECOVERY_POINT_ERROR_CODES.SQLITE_CORRUPT,
    );

    const payloadSource = await fixture();
    const payloadBackup = createBackupId("backup-payload-corrupt");
    await payloadSource.adapter.create(recoveryState(payloadBackup));
    const payloadAdapter = adapterWith(payloadSource, {
      fault: async (stage, context) => {
        if (stage !== "verify.after-decryption" || !context.temporaryRoot) return;
        const payloadPath = path.join(
          context.temporaryRoot,
          "data",
          "payload-ciphertext",
          payloadSource.payloadRelativePath,
        );
        const value = new Uint8Array(await readFile(payloadPath));
        value[0] = (value[0] ?? 0) ^ 0xff;
        await writeFile(payloadPath, value, { mode: 0o600 });
      },
    });
    await expectRecoveryCode(
      payloadAdapter.verify(payloadBackup),
      RECOVERY_POINT_ERROR_CODES.PAYLOAD_INVALID,
    );
  });

  it("purges expired same-host recovery copies at the 30-day boundary", async () => {
    const source = await fixture();
    const backupId = createBackupId("backup-expired-retention");
    await source.adapter.create(recoveryState(backupId));

    await expect(source.adapter.purgeExpired("2026-08-30T23:59:59.999Z")).resolves.toEqual([]);
    await expect(source.adapter.purgeExpired("2026-08-31T00:00:00.000Z")).resolves.toEqual([
      backupId,
    ]);
    await expect(
      readFile(path.join(source.stateRoot, "recovery-points", backupId, "manifest.json")),
    ).rejects.toThrow();
    const database = openQualifiedDatabase(source.databasePath);
    try {
      expect(
        database.prepare("SELECT 1 FROM recovery_points WHERE id = ?").get(backupId),
      ).toBeUndefined();
    } finally {
      database.close();
    }
  });
});
