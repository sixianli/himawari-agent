import type {
  ModelJobEvent,
  ModelJobEventScope,
  ModelJobEventStorePort,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type AppendInput = Parameters<ModelJobEventStorePort["append"]>[0];

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function boundedText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= maximum;
}

export class SqliteModelJobEventOperations {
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
      case "modelJobEvents.list":
        return this.list(payload as ModelJobEventScope);
      case "modelJobEvents.append":
        return this.append(payload as AppendInput);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown model job operation ${operation}`);
    }
  }

  private list(scope: ModelJobEventScope): readonly ModelJobEvent[] {
    const rows = this.database
      .prepare(
        `SELECT job, event, model_ref AS modelRef, thinking_level AS thinkingLevel,
                occurred_at AS occurredAt FROM model_job_events
          WHERE owner_id = ? AND agent_id = ? ORDER BY sequence`,
      )
      .all(scope.ownerId, scope.agentId) as ModelJobEvent[];
    return Object.freeze(rows.map((row) => Object.freeze({ ...row })));
  }

  private append(input: AppendInput): ModelJobEvent {
    this.assertDiskHeadroom();
    if (
      !boundedText(input.job, 64) ||
      !boundedText(input.modelRef, 200) ||
      (input.thinkingLevel !== null && !boundedText(input.thinkingLevel, 16)) ||
      (input.event !== "assigned" && input.event !== "rejected") ||
      !validTime(input.occurredAt)
    )
      return this.fail("PORT_INVALID_OPERATION", "Model job event is invalid");
    this.database
      .prepare(
        `INSERT INTO model_job_events (owner_id, agent_id, job, event, model_ref, thinking_level, occurred_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.ownerId,
        input.agentId,
        input.job,
        input.event,
        input.modelRef,
        input.thinkingLevel,
        input.occurredAt,
      );
    return Object.freeze({
      job: input.job,
      event: input.event,
      modelRef: input.modelRef,
      thinkingLevel: input.thinkingLevel,
      occurredAt: input.occurredAt,
    });
  }
}
