import {
  TRIAL_ENDINGS,
  type TrialAction,
  type TrialFile,
  type TrialGivenFile,
  type TrialRecord,
  type TrialStorePort,
  type UnfinishedTrial,
} from "@himawari-agent/application/trials";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof TrialStorePort> = Parameters<TrialStorePort[TName]>[0];

interface TrialRow extends Omit<TrialRecord, "filesTruncated"> {
  readonly filesTruncated: number;
}

const trialColumns = `thread_id AS threadId, kind, subject_ref AS subjectRef,
  subject_version AS subjectVersion, skill_name AS skillName, skill_ref AS skillRef,
  skill_read_at AS skillReadAt, started_at AS startedAt, ending,
  files_truncated AS filesTruncated, settled_at AS settledAt, draft_dropped_at AS draftDroppedAt`;

const FILE_KINDS: readonly string[] = ["created", "modified", "deleted"];

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

const stored = (row: TrialRow): TrialRecord =>
  Object.freeze({ ...row, filesTruncated: row.filesTruncated === 1 });

export class SqliteTrialOperations {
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
      case "trial.start":
        return this.start(payload as Input<"start">);
      case "trial.read":
        return this.fetch(payload as Input<"read">);
      case "trial.listUnfinished":
        return this.listUnfinished(payload as Input<"listUnfinished">);
      case "trial.listBySubject":
        return this.listBySubject(payload as Input<"listBySubject">);
      case "trial.listGivenFiles":
        return this.listGivenFiles(payload as Input<"listGivenFiles">);
      case "trial.noteSkillRead":
        return this.noteSkillRead(payload as Input<"noteSkillRead">);
      case "trial.recordAction":
        return this.recordAction(payload as Input<"recordAction">);
      case "trial.listActions":
        return this.listActions(payload as Input<"listActions">);
      case "trial.listRuns":
        return this.listRuns(payload as Input<"listRuns">);
      case "trial.settle":
        return this.settle(payload as Input<"settle">);
      case "trial.listFiles":
        return this.listFiles(payload as Input<"listFiles">);
      case "trial.noteDraftDropped":
        return this.noteDraftDropped(payload as Input<"noteDraftDropped">);
      case "trial.expire":
        return this.expire(payload as Input<"expire">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown trial operation ${operation}`);
    }
  }

  private text(value: unknown, maximum: number, what: string, minimum = 1): string {
    if (typeof value !== "string" || value.length < minimum || value.length > maximum)
      return this.fail("PORT_INVALID_OPERATION", `Trial ${what} is invalid`);
    return value;
  }

  private time(value: unknown): string {
    return validTime(value) ? value : this.fail("PORT_INVALID_OPERATION", "Trial time is invalid");
  }

  private fetch(input: Input<"read">): TrialRecord | undefined {
    const row = this.database
      .prepare(
        `SELECT ${trialColumns} FROM trials
         WHERE owner_id = ? AND agent_id = ? AND thread_id = ?`,
      )
      .get(input.ownerId, input.agentId, this.text(input.threadId, 256, "thread")) as
      | TrialRow
      | undefined;
    return row ? stored(row) : undefined;
  }

  private open(input: Input<"read">): TrialRecord {
    const trial = this.fetch(input);
    if (!trial) return this.fail("PORT_NOT_FOUND", "Trial does not exist");
    if (trial.ending !== null) return this.fail("PORT_CONFLICT", "Trial is already settled");
    return trial;
  }

  private start(input: Input<"start">): TrialRecord {
    this.assertDiskHeadroom();
    const wanted = {
      kind: this.text(input.kind, 64, "kind"),
      subjectRef: this.text(input.subjectRef, 256, "subject"),
      subjectVersion: this.text(input.subjectVersion, 128, "subject version"),
      skillName: input.skillName === null ? null : this.text(input.skillName, 64, "skill"),
      skillRef: input.skillRef === null ? null : this.text(input.skillRef, 256, "skill content"),
    };
    const startedAt = this.time(input.startedAt);
    return this.database.transaction(() => {
      const existing = this.fetch(input);
      if (existing) {
        for (const key of Object.keys(wanted) as (keyof typeof wanted)[])
          if (existing[key] !== wanted[key])
            this.fail("PORT_CONFLICT", "Trial was started for something else");
        return existing;
      }
      this.database
        .prepare(
          `INSERT INTO trials (thread_id, owner_id, agent_id, kind, subject_ref, subject_version,
             skill_name, skill_ref, started_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.threadId,
          input.ownerId,
          input.agentId,
          wanted.kind,
          wanted.subjectRef,
          wanted.subjectVersion,
          wanted.skillName,
          wanted.skillRef,
          startedAt,
        );
      const give = this.database.prepare(
        `INSERT INTO trial_given_files (thread_id, path, sha256, content_ref) VALUES (?, ?, ?, ?)`,
      );
      for (const file of input.givenFiles)
        give.run(
          input.threadId,
          this.text(file.path, 4096, "given file"),
          file.sha256 === null ? null : this.text(file.sha256, 64, "given file digest"),
          file.contentRef === null ? null : this.text(file.contentRef, 256, "given file content"),
        );
      return this.fetch(input) ?? this.fail("PORT_CONFLICT", "Trial was not stored");
    })();
  }

  private listUnfinished(input: Input<"listUnfinished">): readonly UnfinishedTrial[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${trialColumns},
               CASE
                 WHEN NOT EXISTS (SELECT 1 FROM inbox_events e
                   WHERE e.owner_id = trials.owner_id AND e.agent_id = trials.agent_id
                     AND e.thread_id = trials.thread_id) THEN 'unqueued'
                 WHEN EXISTS (SELECT 1 FROM inbox_events e
                   WHERE e.owner_id = trials.owner_id AND e.agent_id = trials.agent_id
                     AND e.thread_id = trials.thread_id AND e.status IN ('queued', 'running'))
                   OR EXISTS (SELECT 1 FROM runs r
                   WHERE r.owner_id = trials.owner_id AND r.agent_id = trials.agent_id
                     AND r.thread_id = trials.thread_id
                     AND r.status NOT IN ('completed', 'failed', 'cancelled')) THEN 'underway'
                 ELSE 'over'
               END AS work
             FROM trials
             WHERE owner_id = ? AND agent_id = ? AND draft_dropped_at IS NULL
             ORDER BY started_at, thread_id`,
          )
          .all(input.ownerId, input.agentId) as (TrialRow & Pick<UnfinishedTrial, "work">)[]
      ).map(({ work, ...row }) => Object.freeze({ ...stored(row), work })),
    );
  }

  private listBySubject(input: Input<"listBySubject">): readonly TrialRecord[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${trialColumns} FROM trials
             WHERE owner_id = ? AND agent_id = ? AND kind = ? AND subject_ref = ?
             ORDER BY started_at, thread_id`,
          )
          .all(
            input.ownerId,
            input.agentId,
            this.text(input.kind, 64, "kind"),
            this.text(input.subjectRef, 256, "subject"),
          ) as TrialRow[]
      ).map(stored),
    );
  }

  private noteSkillRead(input: Input<"noteSkillRead">): undefined {
    const now = this.time(input.now);
    this.database
      .prepare(
        `UPDATE trials SET skill_read_at = COALESCE(skill_read_at, ?)
         WHERE owner_id = ? AND agent_id = ? AND thread_id = ? AND ending IS NULL`,
      )
      .run(now, input.ownerId, input.agentId, this.text(input.threadId, 256, "thread"));
    return undefined;
  }

  private recordAction(input: Input<"recordAction">): undefined {
    this.assertDiskHeadroom();
    this.database.transaction(() => {
      this.open(input);
      this.database
        .prepare(
          `INSERT INTO trial_actions (thread_id, run_id, tool_call_id, step, tool, detail_ref,
             recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (run_id, tool_call_id, step) DO NOTHING`,
        )
        .run(
          input.threadId,
          this.text(input.runId, 256, "run"),
          this.text(input.toolCallId, 256, "tool call"),
          this.text(input.step, 256, "step", 0),
          this.text(input.tool, 128, "tool"),
          this.text(input.detailRef, 256, "detail"),
          this.time(input.recordedAt),
        );
    })();
    return undefined;
  }

  private listActions(input: Input<"listActions">): readonly TrialAction[] {
    if (!this.fetch(input)) return Object.freeze([]);
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT run_id AS runId, tool_call_id AS toolCallId, step, tool,
               detail_ref AS detailRef, recorded_at AS recordedAt
             FROM trial_actions WHERE thread_id = ? ORDER BY recorded_at, rowid`,
          )
          .all(input.threadId) as TrialAction[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private settle(input: Input<"settle">): TrialRecord {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    if (!TRIAL_ENDINGS.includes(input.ending) || typeof input.filesTruncated !== "boolean")
      this.fail("PORT_INVALID_OPERATION", "Trial ending is invalid");
    return this.database.transaction(() => {
      const current = this.fetch(input);
      if (current && current.ending !== null) return current;
      this.open(input);
      const insert = this.database.prepare(
        `INSERT INTO trial_files (thread_id, path, kind, size_bytes, sha256, content_ref)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const file of input.files) {
        if (!FILE_KINDS.includes(file.kind))
          this.fail("PORT_INVALID_OPERATION", "Trial file is invalid");
        insert.run(
          input.threadId,
          this.text(file.path, 4096, "file"),
          file.kind,
          file.sizeBytes,
          file.sha256 === null ? null : this.text(file.sha256, 64, "file digest"),
          file.contentRef === null ? null : this.text(file.contentRef, 256, "file content"),
        );
      }
      this.database
        .prepare(
          `UPDATE trials SET ending = ?, files_truncated = ?, settled_at = ?
           WHERE owner_id = ? AND agent_id = ? AND thread_id = ? AND ending IS NULL`,
        )
        .run(
          input.ending,
          input.filesTruncated ? 1 : 0,
          now,
          input.ownerId,
          input.agentId,
          input.threadId,
        );
      return this.fetch(input) ?? this.fail("PORT_CONFLICT", "Trial was not settled");
    })();
  }

  private listFiles(input: Input<"listFiles">): readonly TrialFile[] {
    if (!this.fetch(input)) return Object.freeze([]);
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT path, kind, size_bytes AS sizeBytes, sha256, content_ref AS contentRef
             FROM trial_files WHERE thread_id = ? ORDER BY path`,
          )
          .all(input.threadId) as TrialFile[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private listGivenFiles(input: Input<"listGivenFiles">): readonly TrialGivenFile[] {
    if (!this.fetch(input)) return Object.freeze([]);
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT path, sha256, content_ref AS contentRef
             FROM trial_given_files WHERE thread_id = ? ORDER BY path`,
          )
          .all(input.threadId) as TrialGivenFile[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private listRuns(input: Input<"listRuns">): readonly string[] {
    if (!this.fetch(input)) return Object.freeze([]);
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT id FROM runs WHERE owner_id = ? AND agent_id = ? AND thread_id = ?
             ORDER BY created_at, id`,
          )
          .all(input.ownerId, input.agentId, input.threadId) as { readonly id: string }[]
      ).map(({ id }) => id),
    );
  }

  private noteDraftDropped(input: Input<"noteDraftDropped">): undefined {
    const now = this.time(input.now);
    this.database
      .prepare(
        `UPDATE trials SET draft_dropped_at = COALESCE(draft_dropped_at, ?)
         WHERE owner_id = ? AND agent_id = ? AND thread_id = ? AND settled_at IS NOT NULL`,
      )
      .run(now, input.ownerId, input.agentId, this.text(input.threadId, 256, "thread"));
    return undefined;
  }

  private expire(input: Input<"expire">): number {
    const settledBefore = this.time(input.settledBefore);
    if (!Number.isSafeInteger(input.limit) || input.limit < 1)
      this.fail("PORT_INVALID_OPERATION", "Trial limit is invalid");
    return this.database.transaction(() => {
      const threads = this.database
        .prepare(
          `SELECT thread_id FROM trials
           WHERE owner_id = ? AND agent_id = ? AND draft_dropped_at IS NOT NULL AND settled_at < ?
           ORDER BY settled_at LIMIT ?`,
        )
        .pluck()
        .all(input.ownerId, input.agentId, settledBefore, input.limit) as string[];
      const refs = this.database
        .prepare(
          `SELECT skill_ref FROM trials WHERE thread_id = @id AND skill_ref IS NOT NULL
           UNION SELECT detail_ref FROM trial_actions WHERE thread_id = @id
           UNION SELECT content_ref FROM trial_files
             WHERE thread_id = @id AND content_ref IS NOT NULL
           UNION SELECT content_ref FROM trial_given_files
             WHERE thread_id = @id AND content_ref IS NOT NULL`,
        )
        .pluck();
      const forget = this.database.prepare("DELETE FROM trials WHERE thread_id = ?");
      const drop = this.database.prepare(
        "DELETE FROM payloads WHERE ref = ? AND owner_id = ? AND agent_id = ?",
      );
      for (const id of threads) {
        const kept = refs.all({ id }) as string[];
        forget.run(id);
        for (const ref of kept) drop.run(ref, input.ownerId, input.agentId);
      }
      return threads.length;
    })();
  }
}
