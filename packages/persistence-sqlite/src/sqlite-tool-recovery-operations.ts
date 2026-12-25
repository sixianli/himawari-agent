import {
  TOOL_RECOVERY_STATUSES,
  type ToolRecoveryStorePort,
  type ToolRecoveryWait,
} from "@himawari-agent/application/tool-recovery";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof ToolRecoveryStorePort> = Parameters<ToolRecoveryStorePort[TName]>[0];

const MAX_LIMIT = 500;
const waits = `SELECT w.id, w.message_id AS messageId, m.thread_id AS threadId,
    m.content_ref AS messageRef, w.tool, w.content_ref AS contentRef, w.status,
    w.expires_at AS expiresAt, w.tries, w.trying, w.next_try_at AS nextTryAt,
    w.told_at AS toldAt, w.created_at AS createdAt, w.updated_at AS updatedAt
  FROM tool_recovery_waits w JOIN thread_messages m ON m.id = w.message_id
  WHERE w.owner_id = ? AND w.agent_id = ?`;

type Row = Omit<ToolRecoveryWait, "trying"> & { readonly trying: number };

function valid(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export class SqliteToolRecoveryOperations {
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
      case "toolRecovery.wait":
        return this.wait(payload as Input<"wait">);
      case "toolRecovery.read":
        return this.read(payload as Input<"read">);
      case "toolRecovery.open":
        return this.open(payload as Input<"open">);
      case "toolRecovery.list":
        return this.list(payload as Input<"list">);
      case "toolRecovery.startTry":
        return this.startTry(payload as Input<"startTry">);
      case "toolRecovery.endTry":
        return this.endTry(payload as Input<"endTry">);
      case "toolRecovery.hurry":
        return this.hurry(payload as Input<"hurry">);
      case "toolRecovery.expire":
        return this.expire(payload as Input<"expire">);
      case "toolRecovery.cancel":
        return this.cancel(payload as Input<"cancel">);
      case "toolRecovery.noteTold":
        return this.noteTold(payload as Input<"noteTold">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown tool recovery operation ${operation}`);
    }
  }

  private time(value: unknown): string {
    return valid(value)
      ? value
      : this.fail("PORT_INVALID_OPERATION", "Tool recovery time is invalid");
  }

  private read(input: Input<"read">): ToolRecoveryWait | undefined {
    const row = this.database
      .prepare(`${waits} AND w.id = ?`)
      .get(input.ownerId, input.agentId, input.id) as Row | undefined;
    return row && { ...row, trying: row.trying === 1 };
  }

  private changed(input: Input<"read">, changes: number): ToolRecoveryWait | undefined {
    return changes === 0 ? undefined : this.read(input);
  }

  private wait(input: Input<"wait">): ToolRecoveryWait | "message_not_owners" {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    const expiresAt = this.time(input.expiresAt);
    const nextTryAt = this.time(input.nextTryAt);
    const { ownerId, agentId, id, messageId } = input;
    return this.database.transaction((): ToolRecoveryWait | "message_not_owners" => {
      const known = this.read(input);
      if (known) return known;
      const { changes } = this.database
        .prepare(
          `INSERT INTO tool_recovery_waits (id, owner_id, agent_id, message_id, tool, content_ref,
             status, expires_at, next_try_at, created_at, updated_at)
           SELECT ?, owner_id, agent_id, id, ?, ?, 'waiting', ?, ?, ?, ? FROM thread_messages
           WHERE id = ? AND owner_id = ? AND agent_id = ? AND role = 'owner' AND internal = 0
             AND message_status = 'committed'
             AND thread_id NOT IN (SELECT thread_id FROM subthreads)`,
        )
        .run(
          id,
          input.tool,
          input.contentRef,
          expiresAt,
          nextTryAt,
          now,
          now,
          messageId,
          ownerId,
          agentId,
        );
      return this.changed(input, changes) ?? "message_not_owners";
    })();
  }

  private list(input: Input<"list">): readonly ToolRecoveryWait[] {
    const { statuses, limit } = input;
    if (
      !Array.isArray(statuses) ||
      statuses.length === 0 ||
      !statuses.every((status) => TOOL_RECOVERY_STATUSES.includes(status))
    )
      this.fail("PORT_INVALID_OPERATION", "Tool recovery list is invalid");
    return this.oldestFirst(
      input,
      `w.status IN (${statuses.map(() => "?").join(", ")})`,
      statuses,
      limit,
    );
  }

  private open(input: Input<"open">): readonly ToolRecoveryWait[] {
    return this.oldestFirst(
      input,
      "(w.status = 'waiting' OR (w.status = 'recovered' AND w.told_at IS NULL))",
      [],
      input.limit,
    );
  }

  private oldestFirst(
    { ownerId, agentId }: Pick<Input<"list">, "ownerId" | "agentId">,
    which: string,
    values: readonly string[],
    limit: number,
  ): readonly ToolRecoveryWait[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
      this.fail("PORT_INVALID_OPERATION", "Tool recovery list is invalid");
    return (
      this.database
        .prepare(`${waits} AND ${which} ORDER BY w.created_at, w.id LIMIT ?`)
        .all(ownerId, agentId, ...values, limit) as Row[]
    ).map((row) => ({ ...row, trying: row.trying === 1 }));
  }

  private startTry(input: Input<"startTry">): ToolRecoveryWait | undefined {
    const now = this.time(input.now);
    const { changes } = this.database
      .prepare(
        `UPDATE tool_recovery_waits SET trying = 1, tries = tries + 1, updated_at = ?
         WHERE id = ? AND owner_id = ? AND agent_id = ? AND status = 'waiting' AND trying = 0
           AND next_try_at <= ? AND expires_at > ?`,
      )
      .run(now, input.id, input.ownerId, input.agentId, now, now);
    return this.changed(input, changes);
  }

  private endTry(input: Input<"endTry">): ToolRecoveryWait | undefined {
    const now = this.time(input.now);
    const { changes } = this.database
      .prepare(
        `UPDATE tool_recovery_waits SET trying = 0, status = ?, next_try_at = ?, updated_at = ?
         WHERE id = ? AND owner_id = ? AND agent_id = ? AND status = 'waiting' AND trying = 1`,
      )
      .run(
        input.worked ? "recovered" : "waiting",
        this.time(input.nextTryAt),
        now,
        input.id,
        input.ownerId,
        input.agentId,
      );
    return this.changed(input, changes);
  }

  private hurry(input: Input<"hurry">): number {
    const now = this.time(input.now);
    return this.database
      .prepare(
        `UPDATE tool_recovery_waits SET next_try_at = ?, updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND tool = ? AND status = 'waiting' AND trying = 0
           AND next_try_at > ? AND updated_at <= ?`,
      )
      .run(now, now, input.ownerId, input.agentId, input.tool, now, this.time(input.untouchedSince))
      .changes;
  }

  private expire(input: Input<"expire">): number {
    const now = this.time(input.now);
    return this.database
      .prepare(
        `UPDATE tool_recovery_waits SET status = 'expired', trying = 0, updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND status = 'waiting' AND expires_at <= ?`,
      )
      .run(now, input.ownerId, input.agentId, now).changes;
  }

  private cancel(input: Input<"cancel">): ToolRecoveryWait | undefined {
    const { changes } = this.database
      .prepare(
        `UPDATE tool_recovery_waits SET status = 'cancelled', trying = 0, updated_at = ?
         WHERE id = ? AND owner_id = ? AND agent_id = ? AND status = 'waiting'`,
      )
      .run(this.time(input.now), input.id, input.ownerId, input.agentId);
    return this.changed(input, changes);
  }

  private noteTold(input: Input<"noteTold">): void {
    const now = this.time(input.now);
    this.database
      .prepare(
        `UPDATE tool_recovery_waits SET told_at = ?, updated_at = ?
         WHERE id = ? AND owner_id = ? AND agent_id = ? AND status = 'recovered'
           AND told_at IS NULL`,
      )
      .run(now, now, input.id, input.ownerId, input.agentId);
  }
}
