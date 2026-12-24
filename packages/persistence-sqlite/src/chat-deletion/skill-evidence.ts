import type { ChatDeletionScope, SkillVersionEvidence } from "@himawari-agent/application";
import type Database from "better-sqlite3";

export function readSkillEvidence(
  database: Database.Database,
  scope: ChatDeletionScope,
  since: string | null,
): readonly SkillVersionEvidence[] {
  return database
    .prepare(
      `SELECT version.skill_id AS skillId, version.version, version.evidence_ref AS evidenceRef
      FROM owner_skill_versions version JOIN owner_skills skill ON skill.id = version.skill_id
      WHERE skill.owner_id = @ownerId AND skill.agent_id = @agentId
        AND (@since IS NULL OR version.created_at >= @since)
      ORDER BY version.skill_id, version.version`,
    )
    .all({ ownerId: scope.ownerId, agentId: scope.agentId, since }) as SkillVersionEvidence[];
}

export function pointSkillEvidence(
  database: Database.Database,
  { skillId, version, evidenceRef }: SkillVersionEvidence,
  replacement: string,
): boolean {
  return (
    database
      .prepare(
        `UPDATE owner_skill_versions SET evidence_ref = ?
        WHERE skill_id = ? AND version = ? AND evidence_ref = ?`,
      )
      .run(replacement, skillId, version, evidenceRef).changes === 1
  );
}
