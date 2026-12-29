import type {
  ModelAvailabilityScope,
  ModelAvailabilityStorePort,
  ModelRefusalReason,
  ModelUnavailability,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type RecordInput = Parameters<ModelAvailabilityStorePort["record"]>[0];
type ClearInput = Parameters<ModelAvailabilityStorePort["clear"]>[0];

const COLUMNS = `model_ref AS modelRef, provider, reason, http_status AS httpStatus, detail,
  found_at AS foundAt, checked_at AS checkedAt`;

const REASONS: Readonly<Record<ModelRefusalReason, true>> = {
  key_rejected: true,
  quota_exceeded: true,
  refused: true,
  gone: true,
};
const DETAIL_LIMIT = 400;

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function boundedText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= maximum;
}

export class SqliteModelAvailabilityOperations {
  private readonly database: Database.Database;
  private readonly fail: SqliteApplicationFailure;
  private readonly assertDiskHeadroom: () => void;

  constructor(
    database: Database.Database,
    fail: SqliteApplicationFailure,
    assertDiskHeadroom: () => void,
  ) {
    this.database = database;
    this.fail = fail;
    this.assertDiskHeadroom = assertDiskHeadroom;
  }

  execute(operation: string, payload: unknown): unknown {
    switch (operation) {
      case "modelAvailability.list":
        return this.list(payload as ModelAvailabilityScope);
      case "modelAvailability.record":
        return this.record(payload as RecordInput);
      case "modelAvailability.clear":
        return this.clear(payload as ClearInput);
      default:
        return this.fail(
          "PORT_INVALID_OPERATION",
          `Unknown model availability operation ${operation}`,
        );
    }
  }

  private list(scope: ModelAvailabilityScope): readonly ModelUnavailability[] {
    const rows = this.database
      .prepare(
        `SELECT ${COLUMNS} FROM model_unavailability
          WHERE owner_id = ? AND agent_id = ? ORDER BY model_ref`,
      )
      .all(scope.ownerId, scope.agentId) as ModelUnavailability[];
    return Object.freeze(rows.map((row) => Object.freeze({ ...row })));
  }

  private record(input: RecordInput): ModelUnavailability {
    this.assertDiskHeadroom();
    if (
      !boundedText(input.modelRef, 200) ||
      !boundedText(input.provider, 128) ||
      !Object.hasOwn(REASONS, input.reason) ||
      !Number.isInteger(input.httpStatus) ||
      input.httpStatus < 400 ||
      input.httpStatus > 499 ||
      typeof input.detail !== "string" ||
      input.detail.length > DETAIL_LIMIT ||
      !validTime(input.at)
    )
      return this.fail("PORT_INVALID_OPERATION", "Model unavailability is invalid");
    this.database
      .prepare(
        `INSERT INTO model_unavailability
           (owner_id, agent_id, model_ref, provider, reason, http_status, detail, found_at, checked_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (owner_id, agent_id, model_ref) DO UPDATE SET
            provider = excluded.provider, reason = excluded.reason, http_status = excluded.http_status,
            detail = excluded.detail, checked_at = excluded.checked_at`,
      )
      .run(
        input.ownerId,
        input.agentId,
        input.modelRef,
        input.provider,
        input.reason,
        input.httpStatus,
        input.detail,
        input.at,
        input.at,
      );
    const row = this.database
      .prepare(
        `SELECT ${COLUMNS} FROM model_unavailability
          WHERE owner_id = ? AND agent_id = ? AND model_ref = ?`,
      )
      .get(input.ownerId, input.agentId, input.modelRef) as ModelUnavailability;
    return Object.freeze({ ...row });
  }

  private clear(input: ClearInput): boolean {
    return (
      this.database
        .prepare(
          "DELETE FROM model_unavailability WHERE owner_id = ? AND agent_id = ? AND model_ref = ?",
        )
        .run(input.ownerId, input.agentId, input.modelRef).changes > 0
    );
  }
}
