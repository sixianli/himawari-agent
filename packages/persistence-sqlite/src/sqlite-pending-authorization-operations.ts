import type {
  PendingAuthorizationRecord,
  PendingAuthorizationStorePort,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof PendingAuthorizationStorePort> = Parameters<
  PendingAuthorizationStorePort[TName]
>[0];

const STATE = /^[A-Za-z0-9_.-]{16,200}$/u;
const KIND = /^[a-z][a-z0-9_]{0,31}$/u;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

export class SqlitePendingAuthorizationOperations {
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
      case "pendingAuthorizations.save":
        return this.save(payload as Input<"save">);
      case "pendingAuthorizations.list":
        return this.list(payload as Input<"list">);
      case "pendingAuthorizations.remove":
        return this.remove(payload as Input<"remove">);
      case "pendingAuthorizations.removeExpired":
        return this.removeExpired(payload as Input<"removeExpired">);
      default:
        return this.fail(
          "PORT_INVALID_OPERATION",
          `Unknown pending authorization operation ${operation}`,
        );
    }
  }

  private invalid(message: string): never {
    return this.fail("PORT_INVALID_OPERATION", message) as never;
  }

  private state(value: unknown): string {
    if (typeof value !== "string" || !STATE.test(value))
      this.invalid("Pending authorization state is invalid");
    return value as string;
  }

  private kind(value: unknown): string {
    if (typeof value !== "string" || !KIND.test(value))
      this.invalid("Pending authorization kind is invalid");
    return value as string;
  }

  private time(value: unknown): string {
    if (typeof value !== "string" || !TIME.test(value) || Number.isNaN(Date.parse(value)))
      this.invalid("Pending authorization time is invalid");
    return value as string;
  }

  private save(input: Input<"save">): readonly string[] {
    this.assertDiskHeadroom();
    const state = this.state(input.state);
    const kind = this.kind(input.kind);
    const expiresAt = this.time(input.expiresAt);
    if (typeof input.payloadRef !== "string" || input.payloadRef.length === 0)
      this.invalid("Pending authorization payload reference is invalid");
    return this.database.transaction(() => {
      const before = this.database
        .prepare(
          "SELECT payload_ref AS payloadRef FROM pending_authorizations WHERE owner_id = ? AND agent_id = ? AND state = ?",
        )
        .get(input.ownerId, input.agentId, state) as { payloadRef: string } | undefined;
      this.database
        .prepare(
          `INSERT INTO pending_authorizations (owner_id, agent_id, state, kind, payload_ref, expires_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (owner_id, agent_id, state) DO UPDATE SET
             kind = excluded.kind, payload_ref = excluded.payload_ref, expires_at = excluded.expires_at`,
        )
        .run(input.ownerId, input.agentId, state, kind, input.payloadRef, expiresAt);
      return before && before.payloadRef !== input.payloadRef ? [before.payloadRef] : [];
    })();
  }

  private list(input: Input<"list">): readonly PendingAuthorizationRecord[] {
    const rows = this.database
      .prepare(
        `SELECT state, kind, payload_ref AS payloadRef, expires_at AS expiresAt
         FROM pending_authorizations WHERE owner_id = ? AND agent_id = ? AND kind = ?
         ORDER BY expires_at, state`,
      )
      .all(input.ownerId, input.agentId, this.kind(input.kind)) as PendingAuthorizationRecord[];
    return Object.freeze(rows.map((row) => Object.freeze({ ...row })));
  }

  private remove(input: Input<"remove">): readonly string[] {
    const state = this.state(input.state);
    return this.database.transaction(() => {
      const rows = this.database
        .prepare(
          "DELETE FROM pending_authorizations WHERE owner_id = ? AND agent_id = ? AND state = ? RETURNING payload_ref AS payloadRef",
        )
        .all(input.ownerId, input.agentId, state) as { payloadRef: string }[];
      return rows.map((row) => row.payloadRef);
    })();
  }

  private removeExpired(input: Input<"removeExpired">): readonly string[] {
    const now = this.time(input.now);
    return this.database.transaction(() => {
      const rows = this.database
        .prepare(
          "DELETE FROM pending_authorizations WHERE owner_id = ? AND agent_id = ? AND expires_at <= ? RETURNING payload_ref AS payloadRef",
        )
        .all(input.ownerId, input.agentId, now) as { payloadRef: string }[];
      return rows.map((row) => row.payloadRef);
    })();
  }
}
