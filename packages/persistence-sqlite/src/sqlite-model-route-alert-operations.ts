import type {
  ModelRouteAlert,
  ModelRouteAlertPort,
  ModelRouteReading,
  ModelRouteScope,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type RecordInput = Parameters<ModelRouteAlertPort["recordAlert"]>[0];

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function validStatus(value: unknown): value is number | null {
  return (
    value === null ||
    (Number.isInteger(value) && (value as number) >= 100 && (value as number) <= 599)
  );
}

export class SqliteModelRouteAlertOperations {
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
      case "modelRouteAlerts.read":
        return this.read(payload as ModelRouteScope);
      case "modelRouteAlerts.alert":
        return this.alert(payload as ModelRouteScope);
      case "modelRouteAlerts.recordAlert":
        return this.recordAlert(payload as RecordInput);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown model route operation ${operation}`);
    }
  }

  private read(scope: ModelRouteScope): ModelRouteReading {
    const success = this.database
      .prepare(
        `SELECT settled_at AS at FROM model_invocation_identities AS identity
          WHERE identity.owner_id = ? AND identity.agent_id = ? AND identity.status = 'settled'
            AND identity.source <> 'embedding'
            AND NOT EXISTS (
              SELECT 1 FROM model_invocation_rejections AS rejection
               WHERE rejection.owner_id = identity.owner_id
                 AND rejection.agent_id = identity.agent_id
                 AND rejection.invocation_id = identity.invocation_id)
          ORDER BY settled_at DESC LIMIT 1`,
      )
      .get(scope.ownerId, scope.agentId) as { at: string } | undefined;
    const lastSuccessAt = success?.at ?? null;
    const rejections = this.database
      .prepare(
        `SELECT rejection.rejected_at AS at, rejection.http_status AS httpStatus,
                unavailable.reason IS 'quota_exceeded' AS quotaExceeded
           FROM model_invocation_rejections AS rejection
           JOIN model_invocation_identities AS identity
             ON identity.owner_id = rejection.owner_id
            AND identity.agent_id = rejection.agent_id
            AND identity.invocation_id = rejection.invocation_id
           LEFT JOIN model_unavailability AS unavailable
             ON unavailable.owner_id = rejection.owner_id
            AND unavailable.agent_id = rejection.agent_id
            AND unavailable.model_ref = identity.model_ref
            AND unavailable.http_status = rejection.http_status
          WHERE rejection.owner_id = ? AND rejection.agent_id = ?
            AND (? IS NULL OR rejection.rejected_at > ?)
          ORDER BY rejection.rejected_at`,
      )
      .all(scope.ownerId, scope.agentId, lastSuccessAt, lastSuccessAt) as {
      at: string;
      httpStatus: number | null;
      quotaExceeded: 0 | 1;
    }[];
    const first = rejections[0];
    const last = rejections[rejections.length - 1];
    return Object.freeze({
      lastSuccessAt,
      outage:
        first && last
          ? Object.freeze({
              since: first.at,
              lastAt: last.at,
              httpStatus: last.httpStatus,
              quotaExceeded: last.quotaExceeded === 1,
            })
          : null,
    });
  }

  private alert(scope: ModelRouteScope): ModelRouteAlert | null {
    const row = this.database
      .prepare(
        `SELECT state, since, http_status AS httpStatus, notified_at AS notifiedAt
          FROM model_route_alerts WHERE owner_id = ? AND agent_id = ?`,
      )
      .get(scope.ownerId, scope.agentId) as ModelRouteAlert | undefined;
    return row ? Object.freeze({ ...row }) : null;
  }

  private recordAlert(input: RecordInput): ModelRouteAlert {
    this.assertDiskHeadroom();
    if (
      (input.state !== "down" && input.state !== "up") ||
      !validTime(input.since) ||
      !validTime(input.notifiedAt) ||
      !validStatus(input.httpStatus)
    )
      return this.fail("PORT_INVALID_OPERATION", "Model route alert is invalid");
    this.database
      .prepare(
        `INSERT INTO model_route_alerts (owner_id, agent_id, state, since, http_status, notified_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (owner_id, agent_id) DO UPDATE SET state = excluded.state,
            since = excluded.since, http_status = excluded.http_status,
            notified_at = excluded.notified_at`,
      )
      .run(
        input.ownerId,
        input.agentId,
        input.state,
        input.since,
        input.httpStatus,
        input.notifiedAt,
      );
    return this.alert(input) as ModelRouteAlert;
  }
}
