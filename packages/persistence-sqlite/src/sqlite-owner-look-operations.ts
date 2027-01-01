import type { OwnerLook, OwnerLookScope, OwnerLookStorePort } from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type ChooseInput = Parameters<OwnerLookStorePort["choose"]>[0];

export class SqliteOwnerLookOperations {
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
      case "ownerLooks.read":
        return this.read(payload as OwnerLookScope);
      case "ownerLooks.choose":
        return this.choose(payload as ChooseInput);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown owner look operation ${operation}`);
    }
  }

  private read(scope: OwnerLookScope): OwnerLook {
    const chosen = this.database
      .prepare("SELECT look_id AS lookId FROM owner_looks WHERE owner_id = ? AND agent_id = ?")
      .get(scope.ownerId, scope.agentId) as { lookId: string } | undefined;
    const spoken = this.database
      .prepare(
        "SELECT 1 FROM thread_messages WHERE owner_id = ? AND agent_id = ? AND role = 'owner' LIMIT 1",
      )
      .get(scope.ownerId, scope.agentId);
    return Object.freeze({
      lookId: chosen?.lookId ?? null,
      ownerHasSpoken: spoken !== undefined,
    });
  }

  private choose(input: ChooseInput): OwnerLook {
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO owner_looks (owner_id, agent_id, look_id, chosen_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (owner_id, agent_id) DO UPDATE SET look_id = excluded.look_id,
          chosen_at = excluded.chosen_at`,
      )
      .run(input.ownerId, input.agentId, input.lookId, input.now);
    return this.read(input);
  }
}
