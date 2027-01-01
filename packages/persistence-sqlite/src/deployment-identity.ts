import path from "node:path";
import type { DeploymentAuthorityState } from "@himawari-agent/application";
import BetterSqlite3 from "better-sqlite3";

export type DeploymentIdentity = Pick<
  DeploymentAuthorityState,
  "id" | "ownerId" | "agentId" | "status"
>;

export function inspectDeploymentReadOnly(
  databasePath: string,
  deploymentId: string,
): DeploymentIdentity | undefined {
  const database = new BetterSqlite3(path.resolve(databasePath), {
    readonly: true,
    fileMustExist: true,
  });
  try {
    return database
      .prepare(
        "SELECT id, owner_id AS ownerId, agent_id AS agentId, status FROM deployments WHERE id = ?",
      )
      .get(deploymentId) as DeploymentIdentity | undefined;
  } finally {
    database.close();
  }
}
