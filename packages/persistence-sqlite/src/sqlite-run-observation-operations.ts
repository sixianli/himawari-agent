import {
  type FirstTextObservation,
  TOOL_CALL_OUTCOMES,
  type ToolCallObservation,
} from "@himawari-agent/application/run-observations";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

const TOOL_NAME_MAXIMUM = 160;

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function filled(value: unknown, maximum = 512): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

const ERROR_CODE_MAXIMUM = 160;

function validToolCall(input: ToolCallObservation): boolean {
  return (
    filled(input.ownerId) &&
    filled(input.agentId) &&
    filled(input.runId) &&
    filled(input.toolCallId) &&
    filled(input.tool, TOOL_NAME_MAXIMUM) &&
    (TOOL_CALL_OUTCOMES as readonly string[]).includes(input.outcome) &&
    (input.errorCode === null || filled(input.errorCode, ERROR_CODE_MAXIMUM)) &&
    (input.durationMs === null ||
      (Number.isSafeInteger(input.durationMs) && input.durationMs >= 0)) &&
    validTime(input.occurredAt)
  );
}

function validFirstText(input: FirstTextObservation): boolean {
  return (
    filled(input.ownerId) &&
    filled(input.agentId) &&
    filled(input.runId) &&
    validTime(input.firstTextAt)
  );
}

export class SqliteRunObservationOperations {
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
      case "runObservations.recordToolCall":
        return this.recordToolCall(payload as ToolCallObservation);
      case "runObservations.recordFirstText":
        return this.recordFirstText(payload as FirstTextObservation);
      default:
        return this.fail(
          "PORT_INVALID_OPERATION",
          `Unknown run observation operation ${operation}`,
        );
    }
  }

  private recordToolCall(input: ToolCallObservation): void {
    if (!validToolCall(input)) {
      this.fail("PORT_INVALID_OPERATION", "Tool call observation is invalid");
    }
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT OR IGNORE INTO tool_call_observations (
          owner_id, agent_id, run_id, tool_call_id, tool, outcome, error_code, duration_ms, occurred_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.ownerId,
        input.agentId,
        input.runId,
        input.toolCallId,
        input.tool,
        input.outcome,
        input.errorCode,
        input.durationMs,
        input.occurredAt,
      );
  }

  private recordFirstText(input: FirstTextObservation): void {
    if (!validFirstText(input)) {
      this.fail("PORT_INVALID_OPERATION", "First text observation is invalid");
    }
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT OR IGNORE INTO run_first_text_observations (owner_id, agent_id, run_id, first_text_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(input.ownerId, input.agentId, input.runId, input.firstTextAt);
  }
}
