import type { AgentId, DeploymentId, OwnerId, ServiceStart } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.ts";

export interface ServiceStartInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly deploymentId: DeploymentId;
}

export interface ServiceStartRow {
  readonly id: string;
  readonly deploymentId: string;
  readonly epoch: number;
  readonly startNumber: number;
}

interface ServiceStartScope {
  readonly ownerId: string;
  readonly agentId: string;
}

export function latestServiceStart(
  database: Database.Database,
  scope: ServiceStartScope,
  fail: SqliteApplicationFailure,
): ServiceStartRow {
  const row = database
    .prepare(
      `SELECT l.id, d.id AS deploymentId, d.authority_epoch AS epoch, d.fencing_token AS startNumber
      FROM deployments d LEFT JOIN authority_leases l ON l.deployment_id = d.id
        AND l.authority_epoch = d.authority_epoch AND l.fencing_token = d.fencing_token
      WHERE d.owner_id = ? AND d.agent_id = ? AND d.status = 'active'`,
    )
    .get(scope.ownerId, scope.agentId) as ServiceStartRow | undefined;
  return (
    row ??
    fail("PORT_NOT_AUTHORITATIVE", "This database has no active deployment", {
      agentId: scope.agentId,
    })
  );
}

export function startService(
  database: Database.Database,
  input: ServiceStartInput,
  now: string,
  fail: SqliteApplicationFailure,
): ServiceStart {
  return database
    .transaction((): ServiceStart => {
      const deployment = database
        .prepare(
          `SELECT authority_epoch AS epoch FROM deployments
          WHERE id = ? AND owner_id = ? AND agent_id = ? AND status = 'active'`,
        )
        .get(input.deploymentId, input.ownerId, input.agentId) as
        | { readonly epoch: number }
        | undefined;
      if (!deployment)
        return fail("PORT_NOT_AUTHORITATIVE", "This database belongs to another deployment", {
          deploymentId: input.deploymentId,
        });
      const startNumber =
        Number(
          database
            .prepare(
              "SELECT COALESCE(MAX(fencing_token), 0) FROM authority_leases WHERE agent_id = ?",
            )
            .pluck()
            .get(input.agentId),
        ) + 1;
      database
        .prepare("UPDATE deployments SET fencing_token = ?, revision = revision + 1 WHERE id = ?")
        .run(startNumber, input.deploymentId);
      database
        .prepare(
          `INSERT INTO authority_leases (
            id, owner_id, agent_id, deployment_id, holder_id, authority_epoch,
            fencing_token, acquired_at, expires_at, released_at
          ) VALUES (@id, @ownerId, @agentId, @deploymentId, @id, @epoch,
            @startNumber, @now, @now, @now)`,
        )
        .run({
          ...input,
          id: `service-start:${input.agentId}:${startNumber}`,
          epoch: deployment.epoch,
          startNumber,
          now,
        });
      return {
        deploymentId: input.deploymentId,
        authorityEpoch: deployment.epoch,
        fencingToken: startNumber,
      };
    })
    .immediate();
}
