import type { ChatDeletionScope, QuoteHolder } from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { StoredRow } from "./row-bundle.ts";

export function readQuoteHolders(
  database: Database.Database,
  scope: ChatDeletionScope,
  since: string | null,
  deletedRunIds: readonly string[] = [],
): readonly QuoteHolder[] {
  return database
    .prepare(
      `SELECT 'skill' AS holder, version.skill_id AS holderId, version.version,
        version.evidence_ref AS evidenceRef
      FROM owner_skill_versions version JOIN owner_skills skill ON skill.id = version.skill_id
      WHERE skill.owner_id = @ownerId AND skill.agent_id = @agentId
        AND (@since IS NULL OR version.created_at >= @since)
      UNION ALL SELECT 'soul', agent_id, version, evidence_ref FROM soul_versions
      WHERE owner_id = @ownerId AND agent_id = @agentId AND evidence_ref IS NOT NULL
        AND (@since IS NULL OR created_at >= @since)
      UNION ALL SELECT 'soul-proposal', id, 1, content_ref FROM soul_proposals
      WHERE owner_id = @ownerId AND agent_id = @agentId
        AND (@since IS NULL OR created_at >= @since)
        AND run_id NOT IN (SELECT value FROM json_each(@deletedRunIds))
      ORDER BY 1, 2, 3`,
    )
    .all({
      ownerId: scope.ownerId,
      agentId: scope.agentId,
      since,
      deletedRunIds: JSON.stringify(deletedRunIds),
    }) as QuoteHolder[];
}

const POINT: Readonly<Record<QuoteHolder["holder"], string>> = {
  skill: `UPDATE owner_skill_versions SET evidence_ref = ?
    WHERE skill_id = ? AND version = ? AND evidence_ref = ?`,
  soul: `UPDATE soul_versions SET evidence_ref = ?
    WHERE agent_id = ? AND version = ? AND evidence_ref = ?`,
  "soul-proposal": `UPDATE soul_proposals SET content_ref = ?
    WHERE id = ? AND ? = 1 AND content_ref = ?`,
};

export function pointAtQuotes(
  database: Database.Database,
  { holder, holderId, version, evidenceRef }: QuoteHolder,
  replacement: string,
): boolean {
  return (
    database.prepare(POINT[holder]).run(replacement, holderId, version, evidenceRef).changes === 1
  );
}

export function besideWaitingProposal(
  database: Database.Database,
  row: StoredRow,
  settledAt: string,
): StoredRow {
  if (row["state"] !== "waiting") return row;
  const taken = database
    .prepare(
      "SELECT 1 FROM soul_proposals WHERE owner_id = ? AND agent_id = ? AND state = 'waiting'",
    )
    .get(row["owner_id"], row["agent_id"]);
  return taken === undefined ? row : { ...row, state: "withdrawn", settled_at: settledAt };
}
