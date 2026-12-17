import type {
  DeviceTimeZoneReport,
  OwnerTimeZoneChange,
  OwnerTimeZoneReportResult,
  OwnerTimeZoneScope,
  OwnerTimeZoneStorePort,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type SeedInput = Parameters<OwnerTimeZoneStorePort["seed"]>[0];

const SINCE_ALWAYS = "1970-01-01T00:00:00.000Z";

const changeColumns = `sequence, time_zone AS timeZone, effective_from AS effectiveFrom,
  device_id AS deviceId, recorded_at AS recordedAt`;

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function validTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) return false;
  try {
    return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
}

export class SqliteOwnerTimeZoneOperations {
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
      case "ownerTimeZones.changes":
        return this.changes(payload as OwnerTimeZoneScope);
      case "ownerTimeZones.seed":
        return this.seed(payload as SeedInput);
      case "ownerTimeZones.report":
        return this.report(payload as DeviceTimeZoneReport);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown time zone operation ${operation}`);
    }
  }

  private changes(scope: OwnerTimeZoneScope): readonly OwnerTimeZoneChange[] {
    const rows = this.database
      .prepare(
        `SELECT ${changeColumns} FROM owner_time_zone_changes
          WHERE owner_id = ? AND agent_id = ? ORDER BY sequence`,
      )
      .all(scope.ownerId, scope.agentId) as OwnerTimeZoneChange[];
    return Object.freeze(rows.map((row) => Object.freeze({ ...row })));
  }

  private last(scope: OwnerTimeZoneScope): OwnerTimeZoneChange | null {
    const row = this.database
      .prepare(
        `SELECT ${changeColumns} FROM owner_time_zone_changes
          WHERE owner_id = ? AND agent_id = ? ORDER BY sequence DESC LIMIT 1`,
      )
      .get(scope.ownerId, scope.agentId) as OwnerTimeZoneChange | undefined;
    return row ? Object.freeze({ ...row }) : null;
  }

  private append(
    scope: OwnerTimeZoneScope,
    change: Omit<OwnerTimeZoneChange, "sequence">,
    previous: OwnerTimeZoneChange | null,
  ): OwnerTimeZoneChange {
    const sequence = (previous?.sequence ?? 0) + 1;
    this.database
      .prepare(
        `INSERT INTO owner_time_zone_changes
          (owner_id, agent_id, sequence, time_zone, effective_from, device_id, recorded_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        scope.ownerId,
        scope.agentId,
        sequence,
        change.timeZone,
        change.effectiveFrom,
        change.deviceId,
        change.recordedAt,
      );
    return Object.freeze({ sequence, ...change });
  }

  private seed(input: SeedInput): OwnerTimeZoneChange | null {
    this.assertDiskHeadroom();
    if (!validTimeZone(input.timeZone) || !validTime(input.recordedAt))
      return this.fail("PORT_INVALID_OPERATION", "Time zone seed is invalid");
    if (this.last(input)) return null;
    return this.append(
      input,
      {
        timeZone: input.timeZone,
        effectiveFrom: SINCE_ALWAYS,
        deviceId: null,
        recordedAt: input.recordedAt,
      },
      null,
    );
  }

  private report(input: DeviceTimeZoneReport): OwnerTimeZoneReportResult {
    this.assertDiskHeadroom();
    if (!validTimeZone(input.timeZone) || !validTime(input.usedAt) || !validTime(input.reportedAt))
      return this.fail("PORT_INVALID_OPERATION", "Time zone report is invalid");
    const device = this.database
      .prepare(
        `SELECT 1 FROM paired_devices
          WHERE id = ? AND owner_id = ? AND agent_id = ? AND status = 'active'`,
      )
      .get(input.deviceId, input.ownerId, input.agentId);
    if (!device) return this.fail("PORT_NOT_FOUND", "Device is not active");
    const usedAt = input.usedAt > input.reportedAt ? input.reportedAt : input.usedAt;
    this.database
      .prepare(
        `INSERT INTO device_time_zones (device_id, owner_id, agent_id, time_zone, used_at, reported_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (device_id) DO UPDATE SET time_zone = CASE
              WHEN excluded.used_at >= device_time_zones.used_at THEN excluded.time_zone
              ELSE device_time_zones.time_zone
            END,
            used_at = max(device_time_zones.used_at, excluded.used_at),
            reported_at = excluded.reported_at`,
      )
      .run(input.deviceId, input.ownerId, input.agentId, input.timeZone, usedAt, input.reportedAt);
    const latest = this.database
      .prepare(
        `SELECT zone.device_id AS deviceId, zone.time_zone AS timeZone, zone.used_at AS usedAt
          FROM device_time_zones AS zone
          JOIN paired_devices AS device ON device.id = zone.device_id AND device.status = 'active'
          WHERE zone.owner_id = ? AND zone.agent_id = ?
          ORDER BY zone.used_at DESC, zone.reported_at DESC LIMIT 1`,
      )
      .get(input.ownerId, input.agentId) as
      | { deviceId: string; timeZone: string; usedAt: string }
      | undefined;
    const previous = this.last(input);
    if (!latest || previous?.timeZone === latest.timeZone)
      return Object.freeze({ change: null, previous });
    const effectiveFrom =
      previous && previous.effectiveFrom > latest.usedAt ? previous.effectiveFrom : latest.usedAt;
    const change = this.append(
      input,
      {
        timeZone: latest.timeZone,
        effectiveFrom,
        deviceId: latest.deviceId,
        recordedAt: input.reportedAt,
      },
      previous,
    );
    return Object.freeze({ change, previous });
  }
}
