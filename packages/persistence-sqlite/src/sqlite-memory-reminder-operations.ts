import type { MemoryReminder } from "@himawari-agent/application";
import type { AgentId, OwnerId } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";
import { supportedTimeZone } from "./sqlite-time-zone.ts";

const reminderSelect = `SELECT r.id, r.owner_id AS ownerId, r.agent_id AS agentId,
  r.memory_id AS memoryId, r.due_at AS dueAt, r.remind_at AS remindAt, r.repeat, r.status,
  r.dismissed_at AS dismissedAt, r.created_at AS createdAt, r.updated_at AS updatedAt,
  r.title, r.created_by AS createdBy, r.floating, r.time_zone AS timeZone
  FROM memory_reminders r`;

type ReminderRow = Omit<MemoryReminder, "floating"> & { readonly floating: number };

function reminder(row: ReminderRow): MemoryReminder {
  return { ...row, floating: row.floating === 1 };
}

const liveMemory = `JOIN memory_records m ON m.id = r.memory_id AND m.status = 'active'
  AND m.superseded_by IS NULL
  AND m.origin IN (SELECT origin FROM memory_origins WHERE reference_only = 0)`;

function valid(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export class SqliteMemoryReminderOperations {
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
      case "memoryReminder.schedule":
        return this.schedule((payload as { reminder: MemoryReminder }).reminder);
      case "memoryReminder.listDue":
        return this.listDue(
          payload as { ownerId: OwnerId; agentId: AgentId; now: string; limit: number },
        );
      case "memoryReminder.countDue":
        return this.countDue(payload as { ownerId: OwnerId; agentId: AgentId; now: string });
      case "memoryReminder.listUpcoming":
        return this.listUpcoming(
          payload as {
            ownerId: OwnerId;
            agentId: AgentId;
            from: string;
            to: string;
            limit: number;
            remindAfter?: string;
          },
        );
      case "memoryReminder.listCancelled":
        return this.listCancelled(payload as { ownerId: OwnerId; agentId: AgentId; limit: number });
      case "memoryReminder.listFloating":
        return this.listFloating(payload as { ownerId: OwnerId; agentId: AgentId });
      case "memoryReminder.moveFloating":
        return this.moveFloating(
          payload as {
            id: string;
            expectedUpdatedAt: string;
            dueAt: string;
            remindAt: string;
            timeZone: string;
            updatedAt: string;
          },
        );
      case "memoryReminder.read":
        return this.read((payload as { id: string }).id);
      case "memoryReminder.update":
        return this.update(
          payload as {
            id: string;
            expectedUpdatedAt: string;
            status: MemoryReminder["status"];
            dueAt: string;
            remindAt: string;
            dismissedAt: string | null;
            updatedAt: string;
          },
        );
      default:
        return this.fail(
          "PORT_INVALID_OPERATION",
          `Unknown Memory reminder operation ${operation}`,
        );
    }
  }

  private limit(value: number) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 200)
      this.fail("PORT_INVALID_OPERATION", "Memory reminder limit is invalid");
  }

  private schedule(reminder: MemoryReminder): void {
    this.assertDiskHeadroom();
    if (
      !valid(reminder.dueAt) ||
      !valid(reminder.remindAt) ||
      reminder.status !== "scheduled" ||
      !["none", "yearly"].includes(reminder.repeat) ||
      !["owner", "self"].includes(reminder.createdBy) ||
      typeof reminder.floating !== "boolean" ||
      (reminder.timeZone === null ? reminder.floating : !supportedTimeZone(reminder.timeZone))
    )
      this.fail("PORT_INVALID_OPERATION", "Memory reminder is invalid");
    const memory = this.database
      .prepare("SELECT 1 FROM memory_records WHERE id = ? AND owner_id = ? AND agent_id = ?")
      .get(reminder.memoryId, reminder.ownerId, reminder.agentId);
    if (!memory) this.fail("PORT_NOT_FOUND", "Memory for reminder not found");
    this.database
      .prepare(
        `INSERT INTO memory_reminders (
          id, owner_id, agent_id, memory_id, due_at, remind_at, repeat, status, dismissed_at,
          created_at, updated_at, created_by, floating, time_zone, title
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'scheduled', NULL, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (memory_id) DO UPDATE SET due_at = excluded.due_at,
          remind_at = excluded.remind_at, repeat = excluded.repeat, status = 'scheduled',
          dismissed_at = NULL, updated_at = excluded.updated_at,
          floating = excluded.floating, time_zone = excluded.time_zone, title = excluded.title`,
      )
      .run(
        reminder.id,
        reminder.ownerId,
        reminder.agentId,
        reminder.memoryId,
        reminder.dueAt,
        reminder.remindAt,
        reminder.repeat,
        reminder.createdAt,
        reminder.updatedAt,
        reminder.createdBy,
        reminder.floating ? 1 : 0,
        reminder.timeZone,
        reminder.title,
      );
  }

  private listDue(input: {
    ownerId: OwnerId;
    agentId: AgentId;
    now: string;
    limit: number;
  }): readonly MemoryReminder[] {
    this.limit(input.limit);
    return (
      this.database
        .prepare(
          `${reminderSelect} ${liveMemory}
        WHERE r.owner_id = ? AND r.agent_id = ? AND r.status = 'scheduled' AND r.remind_at <= ?
        ORDER BY r.remind_at, r.id LIMIT ?`,
        )
        .all(input.ownerId, input.agentId, input.now, input.limit) as ReminderRow[]
    ).map(reminder);
  }

  private countDue(input: { ownerId: OwnerId; agentId: AgentId; now: string }): number {
    return this.database
      .prepare(
        `SELECT COUNT(*) FROM memory_reminders r ${liveMemory}
        WHERE r.owner_id = ? AND r.agent_id = ? AND r.status = 'scheduled' AND r.remind_at <= ?`,
      )
      .pluck()
      .get(input.ownerId, input.agentId, input.now) as number;
  }

  private listUpcoming(input: {
    ownerId: OwnerId;
    agentId: AgentId;
    from: string;
    to: string;
    limit: number;
    remindAfter?: string;
  }): readonly MemoryReminder[] {
    this.limit(input.limit);
    const remindAfter = input.remindAfter ?? null;
    return (
      this.database
        .prepare(
          `${reminderSelect} ${liveMemory}
        WHERE r.owner_id = ? AND r.agent_id = ? AND r.status = 'scheduled'
          AND r.due_at >= ? AND r.due_at <= ? AND (? IS NULL OR r.remind_at > ?)
        ORDER BY r.due_at, r.id LIMIT ?`,
        )
        .all(
          input.ownerId,
          input.agentId,
          input.from,
          input.to,
          remindAfter,
          remindAfter,
          input.limit,
        ) as ReminderRow[]
    ).map(reminder);
  }

  private listCancelled(input: {
    ownerId: OwnerId;
    agentId: AgentId;
    limit: number;
  }): readonly MemoryReminder[] {
    this.limit(input.limit);
    return (
      this.database
        .prepare(
          `${reminderSelect} ${liveMemory}
        WHERE r.owner_id = ? AND r.agent_id = ? AND r.status = 'cancelled'
        ORDER BY r.updated_at DESC, r.id LIMIT ?`,
        )
        .all(input.ownerId, input.agentId, input.limit) as ReminderRow[]
    ).map(reminder);
  }

  private listFloating(input: { ownerId: OwnerId; agentId: AgentId }): readonly MemoryReminder[] {
    return (
      this.database
        .prepare(
          `${reminderSelect}
        WHERE r.owner_id = ? AND r.agent_id = ? AND r.status = 'scheduled' AND r.floating = 1
        ORDER BY r.due_at, r.id`,
        )
        .all(input.ownerId, input.agentId) as ReminderRow[]
    ).map(reminder);
  }

  private moveFloating(input: {
    id: string;
    expectedUpdatedAt: string;
    dueAt: string;
    remindAt: string;
    timeZone: string;
    updatedAt: string;
  }): boolean {
    if (
      !valid(input.dueAt) ||
      !valid(input.remindAt) ||
      !valid(input.updatedAt) ||
      !supportedTimeZone(input.timeZone)
    )
      this.fail("PORT_INVALID_OPERATION", "Memory reminder move is invalid");
    return (
      this.database
        .prepare(
          `UPDATE memory_reminders SET due_at = ?, remind_at = ?, time_zone = ?, updated_at = ?
          WHERE id = ? AND updated_at = ? AND floating = 1 AND status = 'scheduled'`,
        )
        .run(
          input.dueAt,
          input.remindAt,
          input.timeZone,
          input.updatedAt,
          input.id,
          input.expectedUpdatedAt,
        ).changes === 1
    );
  }

  private read(id: string): MemoryReminder | undefined {
    const row = this.database.prepare(`${reminderSelect} WHERE r.id = ?`).get(id) as
      | ReminderRow
      | undefined;
    return row ? reminder(row) : undefined;
  }

  private update(input: {
    id: string;
    expectedUpdatedAt: string;
    status: MemoryReminder["status"];
    dueAt: string;
    remindAt: string;
    dismissedAt: string | null;
    updatedAt: string;
  }): boolean {
    if (
      !valid(input.dueAt) ||
      !valid(input.remindAt) ||
      (input.status === "scheduled") !== (input.dismissedAt === null)
    )
      this.fail("PORT_INVALID_OPERATION", "Memory reminder update is invalid");
    return (
      this.database
        .prepare(
          `UPDATE memory_reminders SET status = ?, due_at = ?, remind_at = ?, dismissed_at = ?,
            updated_at = ?
          WHERE id = ? AND updated_at = ?`,
        )
        .run(
          input.status,
          input.dueAt,
          input.remindAt,
          input.dismissedAt,
          input.updatedAt,
          input.id,
          input.expectedUpdatedAt,
        ).changes === 1
    );
  }
}
