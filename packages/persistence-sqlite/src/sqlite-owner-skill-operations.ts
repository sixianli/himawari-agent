import type {
  OwnerSkill,
  OwnerSkillStorePort,
  OwnerSkillVersion,
  SkillReadCount,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof OwnerSkillStorePort> = Parameters<OwnerSkillStorePort[TName]>[0];

interface SkillRow extends Omit<OwnerSkill, "enabled"> {
  readonly enabled: number;
}

const skillColumns = `id, name, current_version AS currentVersion, enabled, revision,
  created_at AS createdAt, updated_at AS updatedAt`;

const versionColumns = `version.skill_id AS skillId, version.version AS version,
  version.content_ref AS contentRef, version.digest AS digest, version.source AS source,
  version.evidence_ref AS evidenceRef, version.run_id AS runId,
  version.tool_call_id AS toolCallId, version.created_at AS createdAt`;

const versionsOfOwner = `owner_skill_versions AS version
  JOIN owner_skills AS skill ON skill.id = version.skill_id
  WHERE skill.owner_id = ? AND skill.agent_id = ? AND skill.id = ?`;

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export class SqliteOwnerSkillOperations {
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
      case "ownerSkill.list":
        return this.list(payload as Input<"list">);
      case "ownerSkill.read":
        return this.read(payload as Input<"read">);
      case "ownerSkill.listVersions":
        return this.listVersions(payload as Input<"listVersions">);
      case "ownerSkill.readVersion":
        return this.readVersion(payload as Input<"readVersion">);
      case "ownerSkill.versionsOfRuns":
        return this.versionsOfRuns(payload as Input<"versionsOfRuns">);
      case "ownerSkill.saveVersion":
        return this.saveVersion(payload as Input<"saveVersion">);
      case "ownerSkill.set":
        return this.set(payload as Input<"set">);
      case "ownerSkill.remove":
        return this.remove(payload as Input<"remove">);
      case "ownerSkill.recordRead":
        return this.recordRead(payload as Input<"recordRead">);
      case "ownerSkill.readCounts":
        return this.readCounts(payload as Input<"readCounts">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown skill operation ${operation}`);
    }
  }

  private text(value: unknown, maximum: number, what: string): string {
    if (typeof value !== "string" || value.length < 1 || value.length > maximum)
      return this.fail("PORT_INVALID_OPERATION", `Skill ${what} is invalid`);
    return value;
  }

  private time(value: unknown): string {
    return validTime(value) ? value : this.fail("PORT_INVALID_OPERATION", "Skill time is invalid");
  }

  private version(value: unknown): number {
    return Number.isSafeInteger(value) && (value as number) >= 1
      ? (value as number)
      : this.fail("PORT_INVALID_OPERATION", "Skill version is invalid");
  }

  private fetch(input: Input<"read">): OwnerSkill | undefined {
    const row = this.database
      .prepare(
        `SELECT ${skillColumns} FROM owner_skills WHERE owner_id = ? AND agent_id = ? AND id = ?`,
      )
      .get(input.ownerId, input.agentId, this.text(input.id, 128, "id")) as SkillRow | undefined;
    return row ? Object.freeze({ ...row, enabled: row.enabled === 1 }) : undefined;
  }

  private stored(input: Input<"read">): OwnerSkill {
    return this.fetch(input) ?? this.fail("PORT_CONFLICT", "Skill was not stored");
  }

  private expect(input: Input<"read"> & { readonly expectedRevision: number | null }) {
    const current = this.fetch(input);
    if ((current?.revision ?? null) !== input.expectedRevision)
      this.fail("PORT_CONFLICT", "Skill changed since it was read");
    return current;
  }

  private create(
    input: Input<"read"> & {
      readonly name: string;
      readonly enabled: boolean;
      readonly now: string;
    },
  ): void {
    const name = this.text(input.name, 64, "name");
    const taken = this.database
      .prepare("SELECT 1 FROM owner_skills WHERE owner_id = ? AND agent_id = ? AND name = ?")
      .get(input.ownerId, input.agentId, name);
    if (taken) this.fail("PORT_CONFLICT", "Skill name is taken");
    this.database
      .prepare(
        `INSERT INTO owner_skills (id, owner_id, agent_id, name, current_version, enabled,
           revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, 1, ?, ?)`,
      )
      .run(
        input.id,
        input.ownerId,
        input.agentId,
        name,
        input.enabled ? 1 : 0,
        input.now,
        input.now,
      );
  }

  private list(input: Input<"list">): readonly OwnerSkill[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${skillColumns} FROM owner_skills WHERE owner_id = ? AND agent_id = ?
             ORDER BY name`,
          )
          .all(input.ownerId, input.agentId) as SkillRow[]
      ).map((row) => Object.freeze({ ...row, enabled: row.enabled === 1 })),
    );
  }

  private read(input: Input<"read">): OwnerSkill | undefined {
    return this.fetch(input);
  }

  private listVersions(input: Input<"listVersions">): readonly OwnerSkillVersion[] {
    return Object.freeze(
      (
        this.database
          .prepare(`SELECT ${versionColumns} FROM ${versionsOfOwner} ORDER BY version.version DESC`)
          .all(input.ownerId, input.agentId, this.text(input.id, 128, "id")) as OwnerSkillVersion[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private readVersion(input: Input<"readVersion">): OwnerSkillVersion | undefined {
    const row = this.database
      .prepare(`SELECT ${versionColumns} FROM ${versionsOfOwner} AND version.version = ?`)
      .get(
        input.ownerId,
        input.agentId,
        this.text(input.id, 128, "id"),
        this.version(input.version),
      ) as OwnerSkillVersion | undefined;
    return row ? Object.freeze({ ...row }) : undefined;
  }

  private versionsOfRuns(input: Input<"versionsOfRuns">): readonly OwnerSkillVersion[] {
    if (!Array.isArray(input.runIds))
      this.fail("PORT_INVALID_OPERATION", "Skill run lookup is invalid");
    const runIds = input.runIds.map((runId) => this.text(runId, 256, "run"));
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${versionColumns} FROM owner_skill_versions AS version
             JOIN owner_skills AS skill ON skill.id = version.skill_id
             WHERE skill.owner_id = ? AND skill.agent_id = ?
               AND version.run_id IN (SELECT value FROM json_each(?))
             ORDER BY version.created_at, version.skill_id, version.version`,
          )
          .all(input.ownerId, input.agentId, JSON.stringify(runIds)) as OwnerSkillVersion[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private saveVersion(input: Input<"saveVersion">) {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    const runId = this.text(input.runId, 256, "run");
    const toolCallId = this.text(input.toolCallId, 256, "tool call");
    return this.database.transaction(() => {
      const replayed = this.database
        .prepare(
          `SELECT ${versionColumns} FROM ${versionsOfOwner}
             AND version.run_id = ? AND version.tool_call_id = ?`,
        )
        .get(input.ownerId, input.agentId, this.text(input.id, 128, "id"), runId, toolCallId) as
        | OwnerSkillVersion
        | undefined;
      if (replayed)
        return Object.freeze({
          skill: this.stored(input),
          version: Object.freeze({ ...replayed }),
        });
      if (!this.expect(input)) this.create({ ...input, enabled: true });
      const latest = this.database
        .prepare("SELECT MAX(version) FROM owner_skill_versions WHERE skill_id = ?")
        .pluck()
        .get(input.id) as number | null;
      const version = (latest ?? 0) + 1;
      this.database
        .prepare(
          `INSERT INTO owner_skill_versions (skill_id, version, content_ref, digest, source,
             evidence_ref, run_id, tool_call_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.id,
          version,
          this.text(input.contentRef, 256, "content"),
          this.text(input.digest, 64, "digest"),
          this.text(input.source, 64, "source"),
          this.text(input.evidenceRef, 256, "evidence"),
          runId,
          toolCallId,
          now,
        );
      this.database
        .prepare(
          `UPDATE owner_skills SET current_version = ?, revision = revision + 1, updated_at = ?
           WHERE owner_id = ? AND agent_id = ? AND id = ?`,
        )
        .run(version, now, input.ownerId, input.agentId, input.id);
      const saved = this.readVersion({ ...input, version });
      if (!saved) return this.fail("PORT_CONFLICT", "Skill version was not stored");
      return Object.freeze({ skill: this.stored(input), version: saved });
    })();
  }

  private set(input: Input<"set">): OwnerSkill {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    const currentVersion =
      input.currentVersion === null ? null : this.version(input.currentVersion);
    if (typeof input.enabled !== "boolean")
      this.fail("PORT_INVALID_OPERATION", "Skill switch is invalid");
    return this.database.transaction(() => {
      if (!this.expect(input)) this.create(input);
      if (currentVersion !== null && !this.readVersion({ ...input, version: currentVersion }))
        this.fail("PORT_INVALID_OPERATION", "Skill version does not exist");
      this.database
        .prepare(
          `UPDATE owner_skills SET current_version = ?, enabled = ?, revision = revision + 1,
             updated_at = ?
           WHERE owner_id = ? AND agent_id = ? AND id = ?`,
        )
        .run(currentVersion, input.enabled ? 1 : 0, now, input.ownerId, input.agentId, input.id);
      return this.stored(input);
    })();
  }

  private remove(input: Input<"remove">): boolean {
    return this.database.transaction(() => {
      const current = this.fetch(input);
      if (!current) return false;
      if (current.revision !== input.expectedRevision)
        this.fail("PORT_CONFLICT", "Skill changed since it was read");
      const refs = this.listVersions(input).flatMap(({ contentRef, evidenceRef }) => [
        contentRef,
        evidenceRef,
      ]);
      const named = [input.ownerId, input.agentId, current.name];
      const tried = this.database
        .prepare(
          `WITH tried AS (
             SELECT * FROM skill_trials WHERE owner_id = ? AND agent_id = ? AND name = ?
           )
           SELECT content_ref AS ref FROM tried UNION SELECT plan_ref FROM tried
           UNION SELECT evidence_ref FROM tried
           UNION SELECT result_ref FROM tried WHERE result_ref IS NOT NULL
           UNION SELECT grade_ref FROM skill_trial_grades
             WHERE trial_id IN (SELECT id FROM tried)`,
        )
        .pluck()
        .all(...named) as string[];
      this.database
        .prepare("DELETE FROM skill_trials WHERE owner_id = ? AND agent_id = ? AND name = ?")
        .run(...named);
      this.database.prepare("DELETE FROM owner_skills WHERE id = ?").run(input.id);
      const drop = this.database.prepare(
        "DELETE FROM payloads WHERE ref = ? AND owner_id = ? AND agent_id = ?",
      );
      for (const ref of new Set([...refs, ...tried])) drop.run(ref, input.ownerId, input.agentId);
      this.database
        .prepare("DELETE FROM skill_reads WHERE owner_id = ? AND agent_id = ? AND name = ?")
        .run(input.ownerId, input.agentId, current.name);
      return true;
    })();
  }

  private recordRead(input: Input<"recordRead">): undefined {
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO skill_reads (owner_id, agent_id, run_id, tool_call_id, name, version, read_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (owner_id, agent_id, run_id, tool_call_id) DO NOTHING`,
      )
      .run(
        input.ownerId,
        input.agentId,
        this.text(input.runId, 256, "run"),
        this.text(input.toolCallId, 256, "tool call"),
        this.text(input.name, 64, "name"),
        input.version === null ? null : this.version(input.version),
        this.time(input.now),
      );
    return undefined;
  }

  private readCounts(input: Input<"readCounts">): readonly SkillReadCount[] {
    const before = input.before === null ? null : this.time(input.before);
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT name, COUNT(*) AS reads, MAX(read_at) AS lastReadAt FROM skill_reads
             WHERE owner_id = ? AND agent_id = ? AND (? IS NULL OR read_at < ?)
             GROUP BY name ORDER BY lastReadAt DESC, name`,
          )
          .all(input.ownerId, input.agentId, before, before) as SkillReadCount[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }
}
