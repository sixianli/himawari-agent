import type { OwnerLook, OwnerLookScope, OwnerLookStorePort } from "@himawari-agent/application";
import type Database from "better-sqlite3";
import { SqliteMadeLookOperations } from "./sqlite-made-look-operations.ts";

type ChooseInput = Parameters<OwnerLookStorePort["choose"]>[0];

export class SqliteOwnerLookOperations {
  private readonly database: Database.Database;
  private readonly assertDiskHeadroom: () => void;

  constructor(database: Database.Database, assertDiskHeadroom: () => void) {
    this.database = database;
    this.assertDiskHeadroom = assertDiskHeadroom;
  }

  get operations() {
    return {
      "ownerLooks.read": (payload: OwnerLookScope) => this.read(payload),
      "ownerLooks.choose": (payload: ChooseInput) => this.choose(payload),
      ...new SqliteMadeLookOperations(this.database, this.assertDiskHeadroom).operations,
    };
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
