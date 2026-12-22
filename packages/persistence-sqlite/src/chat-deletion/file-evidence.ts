import type { FileVersionEvidence, RoundScope } from "@himawari-agent/application";
import type Database from "better-sqlite3";

const UPLOAD_CALL = "upload:";

export function readFileEvidence(
  database: Database.Database,
  scope: { readonly ownerId: string; readonly agentId: string },
  round: RoundScope,
): readonly FileVersionEvidence[] {
  const rows = database
    .prepare(
      `WITH deleted AS (SELECT value AS run_id FROM json_each(@runs)),
        touched AS (
          SELECT DISTINCT path, source = 'upload' AS uploaded, tool_call_id FROM thread_artifacts
          WHERE owner_id = @ownerId AND agent_id = @agentId
            AND run_id IN (SELECT run_id FROM deleted)
        )
      SELECT a.id AS artifactId, a.path, a.source, a.kind,
        CASE a.source WHEN 'upload' THEN substr(a.tool_call_id, @uploadLength + 1) END AS uploadRef,
        a.copy_ref AS copyRef, a.sha256, a.size_bytes AS sizeBytes, a.deleted_at IS NULL AS live,
        a.run_id IN (SELECT run_id FROM deleted) AS inDeletedRound,
        EXISTS (
          SELECT 1 FROM action_ledger entry
          WHERE entry.owner_id = a.owner_id AND entry.agent_id = a.agent_id
            AND entry.run_id = a.run_id AND entry.tool_call_id = a.tool_call_id
            AND entry.preview = a.path AND entry.undo = 'none'
        ) AS foundAlreadyThere
      FROM thread_artifacts a
      WHERE a.owner_id = @ownerId AND a.agent_id = @agentId AND (
        (a.source <> 'upload' AND a.path IN (SELECT path FROM touched WHERE uploaded = 0))
        OR (a.source = 'upload'
          AND a.tool_call_id IN (SELECT tool_call_id FROM touched WHERE uploaded = 1))
      )
      ORDER BY a.created_at, a.version, a.id`,
    )
    .all({
      ownerId: scope.ownerId,
      agentId: scope.agentId,
      runs: JSON.stringify(round.runIds),
      uploadLength: UPLOAD_CALL.length,
    }) as (Omit<FileVersionEvidence, "live" | "inDeletedRound" | "foundAlreadyThere"> & {
    readonly live: 0 | 1;
    readonly inDeletedRound: 0 | 1;
    readonly foundAlreadyThere: 0 | 1;
  })[];
  return rows.map((row) => ({
    ...row,
    live: row.live === 1,
    inDeletedRound: row.inDeletedRound === 1,
    foundAlreadyThere: row.foundAlreadyThere === 1,
  }));
}

export function keptUploadUses(database: Database.Database, ref: string): boolean {
  return (
    database
      .prepare("SELECT 1 FROM thread_artifacts WHERE source = 'upload' AND tool_call_id = ?")
      .get(`${UPLOAD_CALL}${ref}`) !== undefined
  );
}

export function makeRoomForVersions(
  database: Database.Database,
  restored: readonly Readonly<Record<string, unknown>>[],
): void {
  const files = new Map<
    string,
    { readonly key: readonly unknown[]; readonly versions: number[] }
  >();
  for (const row of restored) {
    const key = [row["owner_id"], row["agent_id"], row["thread_id"], row["path"]];
    const name = JSON.stringify(key);
    const file = files.get(name) ?? { key, versions: [] };
    file.versions.push(Number(row["version"]));
    files.set(name, file);
  }
  const current = database.prepare(
    `SELECT id, version FROM thread_artifacts
    WHERE owner_id = ? AND agent_id = ? AND thread_id = ? AND path = ? ORDER BY version DESC`,
  );
  const move = database.prepare("UPDATE thread_artifacts SET version = ? WHERE id = ?");
  for (const { key, versions } of files.values()) {
    const newer = current.all(...key) as { id: string; version: number }[];
    if (!newer.some(({ version }) => versions.includes(version))) continue;
    const step = Math.max(...versions);
    for (const { id, version } of newer) move.run(version + step, id);
  }
}
