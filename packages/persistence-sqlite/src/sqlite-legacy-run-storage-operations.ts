import type { OpenRunContinuation, UnrecordedSnapshot } from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

interface Scope {
  readonly ownerId: string;
  readonly agentId: string;
}

function filled(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 512;
}

export class SqliteLegacyRunStorageOperations {
  private readonly database: Database.Database;
  private readonly fail: SqliteApplicationFailure;

  constructor(database: Database.Database, fail: SqliteApplicationFailure) {
    this.database = database;
    this.fail = fail;
  }

  execute(operation: string, payload: unknown): unknown {
    switch (operation) {
      case "legacyRunStorage.unrecordedSnapshots":
        return this.unrecordedSnapshots(payload as Scope);
      case "legacyRunStorage.openContinuations":
        return this.openContinuations(payload as Scope);
      default:
        return this.fail(
          "PORT_INVALID_OPERATION",
          `Unknown legacy run storage operation ${operation}`,
        );
    }
  }

  private scoped(input: Scope): void {
    if (!filled(input?.ownerId) || !filled(input.agentId))
      this.fail("PORT_INVALID_OPERATION", "Legacy run storage scope is invalid");
  }

  private unrecordedSnapshots(input: Scope): readonly UnrecordedSnapshot[] {
    this.scoped(input);
    return this.database
      .prepare(
        `SELECT r.thread_id AS threadId, a.run_id AS runId, a.operation_key AS operationKey,
          a.payload_ref AS payloadRef, a.classification AS dataClassification
        FROM run_payload_artifacts a JOIN runs r
          ON r.owner_id = a.owner_id AND r.agent_id = a.agent_id AND r.id = a.run_id
        WHERE a.owner_id = ? AND a.agent_id = ? AND a.purpose = 'runtime_history'
          AND a.history_sequence > 0
          AND a.history_sequence = (
            SELECT max(b.history_sequence) FROM run_payload_artifacts b
            WHERE b.owner_id = a.owner_id AND b.agent_id = a.agent_id AND b.run_id = a.run_id
              AND b.purpose = 'runtime_history'
          )
          AND NOT EXISTS (
            SELECT 1 FROM conversation_heads h
            WHERE h.owner_id = a.owner_id AND h.agent_id = a.agent_id AND h.run_id = a.run_id
          )
        ORDER BY r.thread_id IS NULL, r.thread_id, r.created_at, r.id`,
      )
      .all(input.ownerId, input.agentId) as UnrecordedSnapshot[];
  }

  private openContinuations(input: Scope): readonly OpenRunContinuation[] {
    this.scoped(input);
    return this.database
      .prepare(
        `SELECT a.run_id AS runId, a.payload_ref AS payloadRef
        FROM run_payload_artifacts a JOIN runs r
          ON r.owner_id = a.owner_id AND r.agent_id = a.agent_id AND r.id = a.run_id
        WHERE a.owner_id = ? AND a.agent_id = ? AND a.purpose = 'trace'
          AND substr(a.operation_key, 1, length('runtime-continuation:')) = 'runtime-continuation:'
          AND r.status NOT IN ('completed', 'failed', 'cancelled')
          AND NOT EXISTS (
            SELECT 1 FROM run_payload_artifacts later
            WHERE later.owner_id = a.owner_id AND later.agent_id = a.agent_id
              AND later.run_id = a.run_id AND later.purpose = 'trace'
              AND substr(later.operation_key, 1, length('runtime-continuation:')) = 'runtime-continuation:'
              AND (later.created_at > a.created_at
                OR (later.created_at = a.created_at AND later.operation_key > a.operation_key))
          )
        ORDER BY a.run_id`,
      )
      .all(input.ownerId, input.agentId) as OpenRunContinuation[];
  }
}
