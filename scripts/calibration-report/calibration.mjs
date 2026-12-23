export * from "@himawari-agent/calibration";

export function findScopes(database) {
  return database
    .prepare("SELECT owner_id AS ownerId, id AS agentId FROM agents ORDER BY owner_id, id")
    .all();
}
