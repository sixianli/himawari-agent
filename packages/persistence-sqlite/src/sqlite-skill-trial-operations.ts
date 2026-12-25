import type {
  SkillTrial,
  SkillTrialGrade,
  SkillTrialSettledState,
  SkillTrialStorePort,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof SkillTrialStorePort> = Parameters<SkillTrialStorePort[TName]>[0];

const RUNNING = "running";

const trialColumns = `id, name, source, base_version AS baseVersion, content_ref AS contentRef,
  digest, plan_ref AS planRef, evidence_ref AS evidenceRef, run_id AS runId,
  tool_call_id AS toolCallId, state, result_ref AS resultRef, created_at AS createdAt,
  settled_at AS settledAt`;

const gradeColumns = `grade.trial_id AS trialId, grade.task_id AS taskId, grade.arm AS arm,
  grade.grade_ref AS gradeRef, grade.spent_micros AS spentMicros, grade.graded_at AS gradedAt`;

const gradesOfOwner = `skill_trial_grades AS grade
  JOIN skill_trials AS trial ON trial.id = grade.trial_id
  WHERE trial.owner_id = ? AND trial.agent_id = ?`;

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export class SqliteSkillTrialOperations {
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
      case "skillTrial.open":
        return this.open(payload as Input<"open">);
      case "skillTrial.read":
        return this.read(payload as Input<"read">);
      case "skillTrial.list":
        return this.list(payload as Input<"list">);
      case "skillTrial.grades":
        return this.grades(payload as Input<"grades">);
      case "skillTrial.grade":
        return this.grade(payload as Input<"grade">);
      case "skillTrial.settle":
        return this.settle(payload as Input<"settle">);
      case "skillTrial.spentMicros":
        return this.spentMicros(payload as Input<"spentMicros">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown skill trial operation ${operation}`);
    }
  }

  private text(value: unknown, maximum: number, what: string): string {
    if (typeof value !== "string" || value.length < 1 || value.length > maximum)
      return this.fail("PORT_INVALID_OPERATION", `Skill trial ${what} is invalid`);
    return value;
  }

  private time(value: unknown): string {
    return validTime(value)
      ? value
      : this.fail("PORT_INVALID_OPERATION", "Skill trial time is invalid");
  }

  private stored(input: Input<"read">): SkillTrial {
    return this.read(input) ?? this.fail("PORT_CONFLICT", "Skill trial was not stored");
  }

  private read(input: Input<"read">): SkillTrial | undefined {
    const row = this.database
      .prepare(
        `SELECT ${trialColumns} FROM skill_trials WHERE owner_id = ? AND agent_id = ? AND id = ?`,
      )
      .get(input.ownerId, input.agentId, this.text(input.id, 128, "id")) as SkillTrial | undefined;
    return row ? Object.freeze({ ...row }) : undefined;
  }

  private open(input: Input<"open">): SkillTrial {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    const runId = this.text(input.runId, 256, "run");
    const toolCallId = this.text(input.toolCallId, 256, "tool call");
    if (
      input.baseVersion !== null &&
      (!Number.isSafeInteger(input.baseVersion) || input.baseVersion < 1)
    )
      this.fail("PORT_INVALID_OPERATION", "Skill trial version is invalid");
    this.database
      .prepare(
        `INSERT INTO skill_trials (id, owner_id, agent_id, name, source, base_version, content_ref,
           digest, plan_ref, evidence_ref, run_id, tool_call_id, state, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (owner_id, agent_id, run_id, tool_call_id) DO NOTHING`,
      )
      .run(
        this.text(input.id, 128, "id"),
        input.ownerId,
        input.agentId,
        this.text(input.name, 64, "name"),
        this.text(input.source, 64, "source"),
        input.baseVersion,
        this.text(input.contentRef, 256, "content"),
        this.text(input.digest, 64, "digest"),
        this.text(input.planRef, 256, "plan"),
        this.text(input.evidenceRef, 256, "evidence"),
        runId,
        toolCallId,
        RUNNING,
        now,
      );
    return this.stored(input);
  }

  private list(input: Input<"list">): readonly SkillTrial[] {
    const state = input.state === null ? null : this.text(input.state, 64, "state");
    const name = input.name === null ? null : this.text(input.name, 64, "name");
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${trialColumns} FROM skill_trials
             WHERE owner_id = ? AND agent_id = ? AND (? IS NULL OR state = ?)
               AND (? IS NULL OR name = ?)
             ORDER BY created_at, id`,
          )
          .all(input.ownerId, input.agentId, state, state, name, name) as SkillTrial[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private grades(input: Input<"grades">): readonly SkillTrialGrade[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${gradeColumns} FROM ${gradesOfOwner} AND trial.id = ?
             ORDER BY grade.graded_at, grade.task_id, grade.arm`,
          )
          .all(input.ownerId, input.agentId, this.text(input.id, 128, "id")) as SkillTrialGrade[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private grade(input: Input<"grade">): undefined {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    if (input.arm !== "candidate" && input.arm !== "baseline")
      this.fail("PORT_INVALID_OPERATION", "Skill trial arm is invalid");
    if (!Number.isSafeInteger(input.spentMicros) || input.spentMicros < 0)
      this.fail("PORT_INVALID_OPERATION", "Skill trial cost is invalid");
    this.database.transaction(() => {
      if (this.stored(input).state !== RUNNING)
        this.fail("PORT_CONFLICT", "Skill trial has already ended");
      this.database
        .prepare(
          `INSERT INTO skill_trial_grades (trial_id, task_id, arm, grade_ref, spent_micros,
             graded_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (trial_id, task_id, arm) DO NOTHING`,
        )
        .run(
          input.id,
          this.text(input.taskId, 128, "task"),
          input.arm,
          this.text(input.gradeRef, 256, "grade"),
          input.spentMicros,
          now,
        );
    })();
    return undefined;
  }

  private settle(input: Input<"settle">): SkillTrial {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    const state = this.text(input.state, 64, "state") as SkillTrialSettledState;
    return this.database.transaction(() => {
      const current = this.stored(input);
      if (current.state === state) return current;
      if (current.state !== RUNNING)
        this.fail("PORT_CONFLICT", "Skill trial has already ended another way");
      this.database
        .prepare(
          `UPDATE skill_trials SET state = ?, result_ref = ?, settled_at = ?
           WHERE owner_id = ? AND agent_id = ? AND id = ?`,
        )
        .run(
          state,
          this.text(input.resultRef, 256, "result"),
          now,
          input.ownerId,
          input.agentId,
          input.id,
        );
      return this.stored(input);
    })();
  }

  private spentMicros(input: Input<"spentMicros">): number {
    return this.database
      .prepare(
        `SELECT COALESCE(SUM(grade.spent_micros), 0) FROM ${gradesOfOwner} AND grade.graded_at >= ?`,
      )
      .pluck()
      .get(input.ownerId, input.agentId, this.time(input.since)) as number;
  }
}
