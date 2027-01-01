import { createHash } from "node:crypto";
import { statfsSync, statSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  type MessagePort,
  parentPort,
  receiveMessageOnPort,
  workerData,
} from "node:worker_threads";
import type {
  CommandResultLookup,
  CommandResultRecord,
  CommitStateAndEventsInput,
  CommitStateAndEventsResult,
  JsonObject,
  ReliableEventRecord,
  StateRecord,
} from "@himawari-agent/application";
import type { DeploymentAuthorityState, DeploymentId } from "@himawari-agent/domain";
import BetterSqlite3 from "better-sqlite3";
import {
  isProcessRecordWrite,
  SqliteDurableOperations,
  type SqliteDurableOperationTable,
} from "./sqlite-durable-operations.ts";
import type { SqliteWorkerConfiguration } from "./sqlite-execution-context.js";
import { keepStatements } from "./sqlite-kept-statements.ts";
import { performSqliteOperation } from "./sqlite-operation-table.ts";
import {
  latestServiceStart,
  type ServiceStartInput,
  startService,
} from "./sqlite-service-start.ts";
import { loadVectorExtension } from "./sqlite-vector-extension.ts";

interface WorkerRequest {
  readonly id: number;
  readonly operation: string;
  readonly payload: unknown;
}

interface StateRow {
  readonly key: string;
  readonly ownerId: string;
  readonly agentId: string;
  readonly revision: number;
  readonly valueJson: string;
}

interface EventRow {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly topic: string;
  readonly payloadRef: string;
  readonly occurredAt: string;
  readonly publishedAt: string | null;
}

interface CommandResultRow {
  readonly ownerId: string;
  readonly agentId: string;
  readonly idempotencyKey: string;
  readonly commandType: string;
  readonly commandFingerprint: string;
  readonly resultRef: string;
  readonly stateKey: string;
  readonly stateRevision: number;
  readonly committedAt: string;
}

interface DeploymentRow {
  readonly id: string;
  readonly ownerId: string;
  readonly agentId: string;
  readonly revision: number;
  readonly status: DeploymentAuthorityState["status"];
  readonly authorityEpoch: number;
  readonly fencingToken: number;
  readonly transferId: string | null;
}

const configuration = workerData as SqliteWorkerConfiguration;
const channel = parentPort;
if (!channel) throw new Error("SQLite execution worker requires a parent port");

const database = new BetterSqlite3(configuration.databasePath, {
  readonly: configuration.readOnly === true,
});
database.pragma("foreign_keys = ON");
database.pragma(`busy_timeout = ${configuration.busyTimeoutMs}`);
if (!configuration.readOnly) {
  database.pragma("journal_mode = WAL");
  database.pragma("synchronous = FULL");
  database.pragma("wal_autocheckpoint = 0");
}
if (configuration.qualification?.maximumPageCount !== undefined) {
  database.pragma(`max_page_count = ${configuration.qualification.maximumPageCount}`);
}

keepStatements(database);

let lastTransactionDurationMs = 0;

function applicationFailure(
  code: string,
  message: string,
  details: Readonly<Record<string, string>> = {},
): never {
  throw Object.freeze({ kind: "application", code, message, details });
}

function assertCurrentSchema(): void {
  const currentSequence = Number(
    database
      .prepare("SELECT value FROM schema_metadata WHERE key = 'current_sequence'")
      .pluck()
      .get(),
  );
  const minimumWriterSequence = Number(
    database
      .prepare("SELECT value FROM schema_metadata WHERE key = 'minimum_writer_sequence'")
      .pluck()
      .get(),
  );
  if (
    currentSequence !== configuration.writerSequence ||
    minimumWriterSequence > configuration.writerSequence
  ) {
    throw new Error(
      `Writer sequence ${configuration.writerSequence} cannot open schema ${currentSequence}/${minimumWriterSequence}`,
    );
  }
}

assertCurrentSchema();

function stateFromRow(row: StateRow | undefined): StateRecord | undefined {
  if (!row) return undefined;
  return {
    key: row.key,
    revision: row.revision,
    value: JSON.parse(row.valueJson) as JsonObject,
  };
}

function eventFromRow(row: EventRow): ReliableEventRecord {
  return {
    id: row.id,
    idempotencyKey: row.idempotencyKey as ReliableEventRecord["idempotencyKey"],
    topic: row.topic,
    payloadRef: row.payloadRef,
    occurredAt: row.occurredAt,
    publishedAt: row.publishedAt,
  };
}

function commandResultFromRow(row: CommandResultRow): CommandResultRecord {
  return {
    ownerId: row.ownerId as CommandResultRecord["ownerId"],
    agentId: row.agentId as CommandResultRecord["agentId"],
    idempotencyKey: row.idempotencyKey as CommandResultRecord["idempotencyKey"],
    commandType: row.commandType,
    commandFingerprint: row.commandFingerprint,
    resultRef: row.resultRef,
    stateKey: row.stateKey,
    stateRevision: row.stateRevision,
    committedAt: row.committedAt,
  };
}

function deploymentFromRow(row: DeploymentRow): DeploymentAuthorityState {
  return {
    id: row.id as DeploymentAuthorityState["id"],
    ownerId: row.ownerId as DeploymentAuthorityState["ownerId"],
    agentId: row.agentId as DeploymentAuthorityState["agentId"],
    revision: row.revision,
    status: row.status,
    authorityEpoch: row.authorityEpoch,
    fencingToken: row.fencingToken,
    transferId: row.transferId as DeploymentAuthorityState["transferId"],
  };
}

const deploymentSelect = `SELECT id, owner_id AS ownerId, agent_id AS agentId, revision,
  status, authority_epoch AS authorityEpoch, fencing_token AS fencingToken,
  transfer_id AS transferId FROM deployments`;

function readDeployment(deploymentId: DeploymentId): DeploymentAuthorityState | undefined {
  const row = database.prepare(`${deploymentSelect} WHERE id = ?`).get(deploymentId) as
    | DeploymentRow
    | undefined;
  return row ? deploymentFromRow(row) : undefined;
}

function validDeploymentTransition(
  current: DeploymentAuthorityState,
  next: DeploymentAuthorityState,
): boolean {
  if (current.status === "inactive_ready" && next.status === "active") {
    return (
      next.authorityEpoch > current.authorityEpoch &&
      next.fencingToken > 0 &&
      next.transferId === current.transferId
    );
  }
  if (current.status === "active" && next.status === "retired_pending_transfer") {
    return (
      next.authorityEpoch === current.authorityEpoch &&
      next.fencingToken === current.fencingToken &&
      next.transferId === current.transferId
    );
  }
  if (current.status === "retired_pending_transfer" && next.status === "retired") {
    return (
      next.authorityEpoch === current.authorityEpoch &&
      next.fencingToken === current.fencingToken &&
      next.transferId === current.transferId
    );
  }
  return false;
}

function saveDeployment(
  deployment: DeploymentAuthorityState,
  expectedRevision: number,
): DeploymentAuthorityState {
  assertDiskHeadroom();
  const transaction = database.transaction(() => {
    const current = readDeployment(deployment.id);
    if (!current) {
      if (
        expectedRevision !== 0 ||
        deployment.revision !== 0 ||
        deployment.status !== "inactive_ready" ||
        deployment.fencingToken !== 0
      ) {
        applicationFailure("PORT_CONFLICT", "A new deployment must start inactive at revision 0", {
          deploymentId: deployment.id,
          expectedRevision: String(expectedRevision),
        });
      }
      database
        .prepare(
          `INSERT INTO deployments (
            id, owner_id, agent_id, revision, status, authority_epoch, fencing_token, transfer_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          deployment.id,
          deployment.ownerId,
          deployment.agentId,
          deployment.revision,
          deployment.status,
          deployment.authorityEpoch,
          deployment.fencingToken,
          deployment.transferId,
        );
      return deployment;
    }
    if (
      current.revision !== expectedRevision ||
      deployment.revision !== expectedRevision + 1 ||
      current.ownerId !== deployment.ownerId ||
      current.agentId !== deployment.agentId ||
      !validDeploymentTransition(current, deployment)
    ) {
      applicationFailure("PORT_CONFLICT", "Deployment revision or lifecycle transition conflicts", {
        deploymentId: deployment.id,
        currentRevision: String(current.revision),
        expectedRevision: String(expectedRevision),
        currentStatus: current.status,
        nextStatus: deployment.status,
      });
    }
    database
      .prepare(
        `UPDATE deployments SET revision = ?, status = ?, authority_epoch = ?,
          fencing_token = ?, transfer_id = ? WHERE id = ?`,
      )
      .run(
        deployment.revision,
        deployment.status,
        deployment.authorityEpoch,
        deployment.fencingToken,
        deployment.transferId,
        deployment.id,
      );
    return deployment;
  });
  return transaction.immediate();
}

function readState(key: string): StateRecord | undefined {
  return stateFromRow(
    database
      .prepare(
        "SELECT key, owner_id AS ownerId, agent_id AS agentId, revision, value_json AS valueJson FROM product_state_records WHERE key = ?",
      )
      .get(key) as StateRow | undefined,
  );
}

function readScopedState(input: {
  ownerId: string;
  agentId: string;
  key: string;
}): StateRecord | undefined {
  return stateFromRow(
    database
      .prepare(
        "SELECT key, owner_id AS ownerId, agent_id AS agentId, revision, value_json AS valueJson FROM product_state_records WHERE key = ? AND owner_id = ? AND agent_id = ?",
      )
      .get(input.key, input.ownerId, input.agentId) as StateRow | undefined,
  );
}

function readAuthorityRevision(): number {
  const value = database
    .prepare("SELECT value FROM authority_revision WHERE id = 1")
    .pluck()
    .get() as number | undefined;
  if (!Number.isSafeInteger(value)) throw new Error("AUTHORITY_REVISION_UNAVAILABLE");
  return value as number;
}

function findCommandResult(lookup: CommandResultLookup): CommandResultRecord | undefined {
  const row = database
    .prepare(
      `SELECT owner_id AS ownerId, agent_id AS agentId, idempotency_key AS idempotencyKey,
        command_type AS commandType, command_fingerprint AS commandFingerprint,
        result_ref AS resultRef, state_key AS stateKey, state_revision AS stateRevision,
        committed_at AS committedAt
      FROM command_results
      WHERE owner_id = ? AND agent_id = ? AND idempotency_key = ?`,
    )
    .get(lookup.ownerId, lookup.agentId, lookup.idempotencyKey) as CommandResultRow | undefined;
  return row ? commandResultFromRow(row) : undefined;
}

function eventsForCommand(lookup: CommandResultLookup): readonly ReliableEventRecord[] {
  return (
    database
      .prepare(
        `SELECT id, idempotency_key AS idempotencyKey, topic, payload_ref AS payloadRef,
          occurred_at AS occurredAt, published_at AS publishedAt
        FROM reliable_events
        WHERE owner_id = ? AND agent_id = ? AND idempotency_key = ?
        ORDER BY occurred_at, id`,
      )
      .all(lookup.ownerId, lookup.agentId, lookup.idempotencyKey) as EventRow[]
  ).map(eventFromRow);
}

function findCommandCommit(
  lookup: CommandResultLookup,
  replayed = false,
): CommitStateAndEventsResult | undefined {
  const commandResult = findCommandResult(lookup);
  if (!commandResult) return undefined;
  const state = readState(commandResult.stateKey);
  if (!state || state.revision < commandResult.stateRevision) {
    throw new Error(`Committed state ${commandResult.stateKey} is missing or behind its result`);
  }
  return {
    state,
    events: eventsForCommand(lookup),
    commandResult,
    replayed,
  };
}

function replayExisting(input: CommitStateAndEventsInput): CommitStateAndEventsResult | undefined {
  const existing = findCommandCommit(input.command, true);
  if (!existing) return undefined;
  if (
    existing.commandResult.commandType === input.command.commandType &&
    existing.commandResult.commandFingerprint === input.command.commandFingerprint
  ) {
    return existing;
  }
  applicationFailure(
    "PORT_CONFLICT",
    `Idempotency key ${input.command.idempotencyKey} was already used by another command`,
    { idempotencyKey: input.command.idempotencyKey },
  );
}

function assertDiskHeadroom(): void {
  const filesystem = statfsSync(path.dirname(configuration.databasePath));
  const freeBytes = filesystem.bavail * filesystem.bsize;
  if (freeBytes < configuration.minimumFreeBytes) {
    applicationFailure("PORT_CONFLICT", "SQLite writes are restricted by disk headroom", {
      reason: "disk_headroom",
      freeBytes: String(freeBytes),
      minimumFreeBytes: String(configuration.minimumFreeBytes),
    });
  }
}

const durableOperations = new SqliteDurableOperations(
  database,
  applicationFailure,
  assertDiskHeadroom,
  loadVectorExtension(database),
  configuration.proactiveSources,
);

function holdBeforeRead(): void {
  const duration = configuration.qualification?.holdBeforeReadMs ?? 0;
  if (duration <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(duration, 2000));
}

function maybeHoldBeforeCommit(): void {
  const duration = configuration.qualification?.holdBeforeCommitMs ?? 0;
  if (duration <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(duration, 2000));
}

function maybeCrash(
  checkpoint: NonNullable<SqliteWorkerConfiguration["qualification"]>["crashAt"],
): void {
  if (configuration.qualification?.crashAt === checkpoint) process.exit(86);
}

function commitStateAndEvents(input: CommitStateAndEventsInput): CommitStateAndEventsResult {
  const replay = replayExisting(input);
  if (replay) return replay;
  assertDiskHeadroom();
  maybeHoldBeforeCommit();
  const startedAt = performance.now();
  const transaction = database.transaction(() => {
    const concurrentReplay = replayExisting(input);
    if (concurrentReplay) return concurrentReplay;
    const start = latestServiceStart(database, input.command, applicationFailure);
    const currentRow = database
      .prepare(
        "SELECT key, owner_id AS ownerId, agent_id AS agentId, revision, value_json AS valueJson FROM product_state_records WHERE key = ?",
      )
      .get(input.state.key) as StateRow | undefined;
    const currentRevision = currentRow?.revision ?? null;
    if (
      currentRevision !== input.state.expectedRevision ||
      (currentRow &&
        (currentRow.ownerId !== input.command.ownerId ||
          currentRow.agentId !== input.command.agentId))
    ) {
      applicationFailure("PORT_CONFLICT", `State revision conflict for ${input.state.key}`, {
        key: input.state.key,
        expectedRevision: String(input.state.expectedRevision),
        currentRevision: String(currentRevision),
      });
    }
    const eventIds = new Set<string>();
    for (const event of input.events) {
      if (event.idempotencyKey !== input.command.idempotencyKey) {
        applicationFailure(
          "PORT_INVALID_OPERATION",
          "Reliable events in a product-state commit must share the command idempotency key",
          { eventId: event.id },
        );
      }
      if (eventIds.has(event.id)) {
        applicationFailure("PORT_CONFLICT", `Reliable event ${event.id} is duplicated`, {
          eventId: event.id,
        });
      }
      eventIds.add(event.id);
      if (database.prepare("SELECT 1 FROM reliable_events WHERE id = ?").pluck().get(event.id)) {
        applicationFailure("PORT_CONFLICT", `Reliable event ${event.id} already exists`, {
          eventId: event.id,
        });
      }
    }

    const nextRevision = (currentRow?.revision ?? 0) + 1;
    database
      .prepare(
        `INSERT INTO product_state_records (key, owner_id, agent_id, revision, value_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET revision = excluded.revision,
          value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(
        input.state.key,
        input.command.ownerId,
        input.command.agentId,
        nextRevision,
        JSON.stringify(input.state.value),
        input.committedAt,
      );
    maybeCrash("after_state");

    database
      .prepare(
        `INSERT INTO command_results (
          id, owner_id, agent_id, idempotency_key, command_type, command_fingerprint,
          deployment_id, authority_epoch, fencing_token, result_ref, state_key,
          state_revision, committed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `command-result:${createHash("sha256")
          .update(
            JSON.stringify([
              input.command.ownerId,
              input.command.agentId,
              input.command.idempotencyKey,
            ]),
          )
          .digest("hex")}`,
        input.command.ownerId,
        input.command.agentId,
        input.command.idempotencyKey,
        input.command.commandType,
        input.command.commandFingerprint,
        start.deploymentId,
        start.epoch,
        start.startNumber,
        input.resultRef,
        input.state.key,
        nextRevision,
        input.committedAt,
      );
    maybeCrash("after_result");

    const insertEvent = database.prepare(
      `INSERT INTO reliable_events (
        id, owner_id, agent_id, idempotency_key, topic, payload_ref,
        publication_state, occurred_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
    );
    for (const event of input.events) {
      insertEvent.run(
        event.id,
        input.command.ownerId,
        input.command.agentId,
        event.idempotencyKey,
        event.topic,
        event.payloadRef,
        event.occurredAt,
      );
    }
    maybeCrash("after_event");

    const committed = findCommandCommit(input.command);
    if (!committed) throw new Error("The committed state could not be reconstructed");
    return committed;
  });

  const result = transaction.immediate();
  lastTransactionDurationMs = performance.now() - startedAt;
  maybeCrash("after_commit");
  return result;
}

function listPending(limit: number): readonly ReliableEventRecord[] {
  if (!Number.isInteger(limit) || limit < 0 || limit > 1000) {
    applicationFailure("PORT_INVALID_OPERATION", "Pending event limit must be between 0 and 1000");
  }
  return (
    database
      .prepare(
        `SELECT id, idempotency_key AS idempotencyKey, topic, payload_ref AS payloadRef,
          occurred_at AS occurredAt, published_at AS publishedAt
        FROM reliable_events
        WHERE published_at IS NULL
        ORDER BY occurred_at, id
        LIMIT ?`,
      )
      .all(limit) as EventRow[]
  ).map(eventFromRow);
}

function markPublished(eventId: string, publishedAt: string): ReliableEventRecord {
  const existing = database
    .prepare(
      `SELECT id, idempotency_key AS idempotencyKey, topic, payload_ref AS payloadRef,
        occurred_at AS occurredAt, published_at AS publishedAt
      FROM reliable_events WHERE id = ?`,
    )
    .get(eventId) as EventRow | undefined;
  if (!existing) applicationFailure("PORT_NOT_FOUND", `Event ${eventId} not found`, { eventId });
  if (existing.publishedAt !== null) return eventFromRow(existing);
  database
    .prepare(
      "UPDATE reliable_events SET publication_state = 'published', published_at = ? WHERE id = ?",
    )
    .run(publishedAt, eventId);
  return eventFromRow({ ...existing, publishedAt });
}

function operationalStatus() {
  const filesystem = statfsSync(path.dirname(configuration.databasePath));
  const freeBytes = filesystem.bavail * filesystem.bsize;
  const databaseBytes = statSync(configuration.databasePath).size;
  let walBytes = 0;
  try {
    walBytes = statSync(`${configuration.databasePath}-wal`).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return {
    databaseBytes,
    freeBytes,
    minimumFreeBytes: configuration.minimumFreeBytes,
    warningFreeBytes: configuration.warningFreeBytes,
    storageMode:
      freeBytes < configuration.minimumFreeBytes
        ? ("write_restricted" as const)
        : freeBytes < configuration.warningFreeBytes
          ? ("warning" as const)
          : ("normal" as const),
    walBytes,
    busyTimeoutMs: database.pragma("busy_timeout", { simple: true }) as number,
    lastTransactionDurationMs,
    outboxPending: Number(
      database
        .prepare("SELECT COUNT(*) FROM reliable_events WHERE publication_state != 'published'")
        .pluck()
        .get(),
    ),
    backgroundJobsPending: Number(
      database
        .prepare(
          `SELECT COUNT(*) FROM job_occurrences
          WHERE status NOT IN ('completed', 'failed_terminal', 'missed')`,
        )
        .pluck()
        .get(),
    ),
    memoryProjectionPending: Number(
      database
        .prepare(
          `SELECT COUNT(*) FROM memory_projection_jobs
          WHERE status NOT IN ('completed', 'failed_terminal')`,
        )
        .pluck()
        .get(),
    ),
    deletionPending: Number(
      database
        .prepare("SELECT COUNT(*) FROM deletion_tombstones WHERE status != 'verified'")
        .pluck()
        .get(),
    ),
  };
}

function checkpoint() {
  const [result] = database.pragma("wal_checkpoint(PASSIVE)") as [
    { readonly busy: number; readonly log: number; readonly checkpointed: number },
  ];
  return result;
}

function reclaimFreePages(pages: unknown) {
  if (!Number.isSafeInteger(pages) || Number(pages) < 1 || Number(pages) > 65_536)
    applicationFailure("PORT_INVALID_OPERATION", "Free page reclaim size is invalid");
  const free = () => Number(database.pragma("freelist_count", { simple: true }));
  const before = free();
  if (Number(database.pragma("auto_vacuum", { simple: true })) !== 2)
    return { reclaimed: 0, remaining: 0 };
  database.pragma(`incremental_vacuum(${Number(pages)})`);
  const remaining = free();
  return { reclaimed: before - remaining, remaining };
}

function failureResponse(error: unknown) {
  if (
    typeof error === "object" &&
    error !== null &&
    "kind" in error &&
    "code" in error &&
    "message" in error
  ) {
    return error;
  }
  const sqliteCode =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : "SQLITE_WORKER_ERROR";
  if (sqliteCode === "SQLITE_BUSY" || sqliteCode === "SQLITE_FULL") {
    return {
      kind: "application",
      code: "PORT_CONFLICT",
      message: sqliteCode === "SQLITE_BUSY" ? "SQLite writer remained busy" : "SQLite is full",
      details: { sqliteCode },
    };
  }
  return {
    kind: "persistence",
    code: sqliteCode,
    message: error instanceof Error ? error.message : "SQLite worker operation failed",
    details: {},
  };
}

const connectionOperations = {
  ready: () => ({ writerSequence: configuration.writerSequence }),
  readScopedState: (payload: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly key: string;
  }) => readScopedState(payload),
  read: (payload: { readonly key: string }) => {
    holdBeforeRead();
    return readState(payload.key);
  },
  readAuthorityRevision: () => readAuthorityRevision(),
  listPending: (payload: { readonly limit: number }) => listPending(payload.limit),
  markPublished: (payload: { readonly eventId: string; readonly publishedAt: string }) =>
    markPublished(payload.eventId, payload.publishedAt),
  findCommandResult: (payload: CommandResultLookup) => findCommandResult(payload),
  findCommandCommit: (payload: CommandResultLookup) => findCommandCommit(payload),
  commit: (payload: { readonly input: CommitStateAndEventsInput }) =>
    commitStateAndEvents(payload.input),
  "service.start": (payload: { readonly input: ServiceStartInput; readonly now: string }) => {
    assertDiskHeadroom();
    return startService(database, payload.input, payload.now, applicationFailure);
  },
  "deployment.read": (payload: { readonly deploymentId: DeploymentId }) =>
    readDeployment(payload.deploymentId),
  "deployment.save": (payload: {
    readonly deployment: DeploymentAuthorityState;
    readonly expectedRevision: number;
  }) => saveDeployment(payload.deployment, payload.expectedRevision),
  "recovery.run": (payload: { readonly now: string }) =>
    durableOperations.recoverStartup(new Date(payload.now).toISOString()),
  status: () => operationalStatus(),
  checkpoint: () => checkpoint(),
  reclaimFreePages: (payload: { readonly pages: number }) => reclaimFreePages(payload.pages),
  close: () => {
    database.close();
    return null;
  },
};

export type SqliteOperations = typeof connectionOperations & SqliteDurableOperationTable;

function perform({ operation, payload }: WorkerRequest): unknown {
  return Object.hasOwn(connectionOperations, operation)
    ? performSqliteOperation(connectionOperations, operation, payload, applicationFailure)
    : durableOperations.execute(operation, payload);
}

interface Answer {
  readonly id: number;
  readonly ok: boolean;
  readonly value?: unknown;
  readonly error?: unknown;
  readonly runMs: number;
}

function answerTo(request: WorkerRequest): Answer {
  const startedAt = performance.now();
  try {
    const value = perform(request);
    return { id: request.id, ok: true, value, runMs: performance.now() - startedAt };
  } catch (error) {
    return {
      id: request.id,
      ok: false,
      error: failureResponse(error),
      runMs: performance.now() - startedAt,
    };
  }
}

const MOST_WRITES_TOGETHER = 64;
const LONGEST_TOGETHER_MILLISECONDS = 25;
const STORED_ALONE: ReadonlySet<string> = new Set([
  "ready",
  "close",
  "commit",
  "status",
  "checkpoint",
  "reclaimFreePages",
  "recovery.run",
  "service.start",
  "transaction.begin",
  "transaction.commit",
  "transaction.rollback",
]);

function storeTogether(requests: readonly WorkerRequest[]): readonly Answer[] | undefined {
  const processRecords = requests.every(({ operation, payload }) =>
    isProcessRecordWrite(operation, payload),
  );
  if (processRecords) database.pragma("synchronous = NORMAL");
  try {
    database.exec("BEGIN IMMEDIATE");
    const startedAt = performance.now();
    const answers: Answer[] = [];
    for (const request of requests) {
      if (performance.now() - startedAt > LONGEST_TOGETHER_MILLISECONDS) break;
      answers.push(answerTo(request));
      if (!database.inTransaction) return undefined;
    }
    const storingAt = performance.now();
    database.exec("COMMIT");
    const share = (performance.now() - storingAt) / answers.length;
    return answers.map((answer) => ({ ...answer, runMs: answer.runMs + share }));
  } catch {
    return undefined;
  } finally {
    if (database.inTransaction) database.exec("ROLLBACK");
    if (processRecords) database.pragma("synchronous = FULL");
  }
}

function waitingRequests(port: MessagePort, first: WorkerRequest): readonly WorkerRequest[] {
  const waiting = [first];
  while (waiting.length < MOST_WRITES_TOGETHER) {
    const next = receiveMessageOnPort(port) as { readonly message: WorkerRequest } | undefined;
    if (!next) break;
    waiting.push(next.message);
  }
  return waiting;
}

function serve(port: MessagePort, requests: readonly WorkerRequest[]): void {
  const reply = (answer: Answer) =>
    port.postMessage({ ...answer, runMs: Math.round(answer.runMs) });
  let next = 0;
  while (next < requests.length) {
    let end = next;
    while (
      end < requests.length &&
      !database.inTransaction &&
      !STORED_ALONE.has(requests[end]?.operation ?? "")
    )
      end += 1;
    const together = requests.slice(next, end);
    const stored = together.length > 1 ? storeTogether(together) : undefined;
    if (stored) {
      stored.forEach(reply);
      next += stored.length;
      continue;
    }
    for (const request of together.length > 0 ? together : requests.slice(next, next + 1)) {
      reply(answerTo(request));
      next += 1;
      if (request.operation === "close") port.close();
    }
  }
}

channel.on("message", (request: WorkerRequest) =>
  serve(channel, configuration.readOnly ? [request] : waitingRequests(channel, request)),
);
