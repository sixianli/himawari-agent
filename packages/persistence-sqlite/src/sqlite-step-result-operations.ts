import {
  STEP_RESULTS_PER_QUERY,
  type StepResultStorePort,
  type StoredStepResult,
} from "@himawari-agent/application/step-results";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<Name extends keyof StepResultStorePort> = Parameters<StepResultStorePort[Name]>[0];

export class SqliteStepResultOperations {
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
      case "stepResult.read":
        return this.read(payload as Input<"read">);
      case "stepResult.record":
        return this.record(payload as Input<"record">);
      default:
        return this.fail("PORT_INVALID_OPERATION", "Unknown step result operation");
    }
  }

  private read(input: Input<"read">): readonly StoredStepResult[] {
    if (!Array.isArray(input.itemIds) || input.itemIds.length > STEP_RESULTS_PER_QUERY)
      return this.fail("PORT_INVALID_OPERATION", "Step result query is invalid");
    const read = this.database.prepare(
      `SELECT item_id AS itemId, result_ref AS resultRef FROM step_results
       WHERE run_id = ? AND item_id = ? AND locale = ? AND owner_id = ? AND agent_id = ?`,
    );
    return [...new Set(input.itemIds)].flatMap((itemId) => {
      const row = read.get(input.runId, itemId, input.locale, input.ownerId, input.agentId) as
        | StoredStepResult
        | undefined;
      return row ? [Object.freeze({ ...row })] : [];
    });
  }

  private record(input: Input<"record">): void {
    if (Number.isNaN(Date.parse(input.now)))
      this.fail("PORT_INVALID_OPERATION", "Step result is invalid");
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO step_results (run_id, item_id, locale, owner_id, agent_id, result_ref, created_at)
         SELECT r.id, ?, ?, r.owner_id, r.agent_id, ?, ? FROM runs r
         WHERE r.id = ? AND r.owner_id = ? AND r.agent_id = ?
         ON CONFLICT (run_id, item_id, locale) DO NOTHING`,
      )
      .run(
        input.result.itemId,
        input.locale,
        input.result.resultRef,
        input.now,
        input.runId,
        input.ownerId,
        input.agentId,
      );
  }
}
