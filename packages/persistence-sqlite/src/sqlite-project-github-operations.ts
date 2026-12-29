import type {
  ProjectGithubStorePort,
  ProjectMergeRecord,
  ProjectPlannedLine,
  ProjectPullRecord,
  ProjectRepositoryRecord,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<Method extends keyof ProjectGithubStorePort> = Parameters<
  ProjectGithubStorePort[Method]
>[0];

const DUE_LIMIT = 50;
const pullColumns = `pull.thread_id AS threadId, pull.number, pull.state,
  pull.head_commit AS headCommit, pull.checks, pull.note_ref AS noteRef,
  pull.heard_until AS heardUntil, pull.waiting_run_id AS waitingRunId,
  pull.waiting_since AS waitingSince, pull.notified_at AS notifiedAt,
  pull.looked_at AS lookedAt, done.state AS mergeState,
  done.accepted_commit AS acceptedCommit, done.updated_commit AS updatedCommit,
  done.merged_commit AS mergedCommit, done.check_id AS checkId,
  done.version, done.approved_by_owner AS approvedByOwner, done.run_id AS runId,
  done.result_ref AS resultRef, done.accepted_at AS acceptedAt, done.merged_at AS mergedAt,
  done.main_checked_at AS mainCheckedAt`;
const pullTables = `project_pulls pull
  JOIN project_lines line ON line.thread_id = pull.thread_id
  LEFT JOIN project_merges done ON done.thread_id = pull.thread_id AND done.number = pull.number`;

type PullRow = Omit<ProjectPullRecord, "merge"> &
  Omit<ProjectMergeRecord, "state" | "approvedByOwner"> & {
    readonly mergeState: ProjectMergeRecord["state"] | null;
    readonly approvedByOwner: number | null;
  };

function pullRecord({
  mergeState,
  acceptedCommit,
  updatedCommit,
  mergedCommit,
  checkId,
  version,
  approvedByOwner,
  runId,
  resultRef,
  acceptedAt,
  mergedAt,
  mainCheckedAt,
  ...pull
}: PullRow): ProjectPullRecord {
  return Object.freeze({
    ...pull,
    merge:
      mergeState === null
        ? null
        : Object.freeze({
            state: mergeState,
            acceptedCommit,
            updatedCommit,
            mergedCommit,
            checkId,
            version,
            approvedByOwner: approvedByOwner === 1,
            runId,
            resultRef,
            acceptedAt,
            mergedAt,
            mainCheckedAt,
          }),
  });
}

export class SqliteProjectGithubOperations {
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
      case "projectGithub.connect":
        return this.connect(payload as Input<"connect">);
      case "projectGithub.repository":
        return this.repository(payload as Input<"repository">);
      case "projectGithub.pulls":
        return this.pulls(payload as Input<"pulls">);
      case "projectGithub.savePull":
        return this.savePull(payload as Input<"savePull">);
      case "projectGithub.setAutoMerge":
        return this.setAutoMerge(payload as Input<"setAutoMerge">);
      case "projectGithub.saveMerge":
        return this.saveMerge(payload as Input<"saveMerge">);
      case "projectGithub.dropMerge":
        return this.dropMerge(payload as Input<"dropMerge">);
      case "projectGithub.planLine":
        return this.planLine(payload as Input<"planLine">);
      case "projectGithub.plannedLines":
        return this.plannedLines(payload as Input<"plannedLines">);
      case "projectGithub.dropPlannedLine":
        return this.dropPlannedLine(payload as Input<"dropPlannedLine">);
      case "projectGithub.notify":
        return this.notify(payload as Input<"notify">);
      case "projectGithub.listDue":
        return this.listDue(payload as Input<"listDue">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown project operation ${operation}`);
    }
  }

  private connect(input: Input<"connect">): ProjectRepositoryRecord {
    this.assertDiskHeadroom();
    return this.database.transaction(() => {
      this.database
        .prepare(
          `INSERT INTO project_repositories (
             project_id, repository, default_branch, made_here, auto_merge, connected_at
           )
           SELECT id, @repository, @defaultBranch, @madeHere, @madeHere, @now FROM projects
           WHERE id = @projectId AND owner_id = @ownerId AND agent_id = @agentId
           ON CONFLICT (project_id) DO NOTHING`,
        )
        .run({ ...input, madeHere: Number(input.madeHere) });
      const kept = this.repository(input);
      if (kept?.repository.toLowerCase() !== input.repository.toLowerCase())
        return this.fail("PORT_CONFLICT", "PROJECT_REPOSITORY_ALREADY_CHOSEN");
      return kept;
    })();
  }

  private repository(input: Input<"repository">): ProjectRepositoryRecord | undefined {
    const row = this.database
      .prepare(
        `SELECT home.project_id AS projectId, home.repository, home.default_branch AS defaultBranch,
           home.made_here AS madeHere, home.auto_merge AS autoMerge,
           home.connected_at AS connectedAt
         FROM project_repositories home JOIN projects project ON project.id = home.project_id
         WHERE home.project_id = ? AND project.owner_id = ? AND project.agent_id = ?`,
      )
      .get(input.projectId, input.ownerId, input.agentId) as
      | (Omit<ProjectRepositoryRecord, "autoMerge" | "madeHere"> & {
          readonly autoMerge: number;
          readonly madeHere: number;
        })
      | undefined;
    return (
      row && Object.freeze({ ...row, autoMerge: row.autoMerge === 1, madeHere: row.madeHere === 1 })
    );
  }

  private pulls(input: Input<"pulls">): readonly ProjectPullRecord[] {
    return this.database
      .prepare(
        `SELECT ${pullColumns} FROM ${pullTables}
         WHERE line.project_id = ? AND line.owner_id = ? AND line.agent_id = ?
         ORDER BY pull.number`,
      )
      .all(input.projectId, input.ownerId, input.agentId)
      .map((row) => pullRecord(row as PullRow));
  }

  private savePull(input: Input<"savePull">): void {
    this.assertDiskHeadroom();
    const { changes } = this.database
      .prepare(
        `INSERT INTO project_pulls (
           thread_id, number, state, head_commit, checks, note_ref, heard_until,
           waiting_run_id, waiting_since, notified_at, looked_at
         )
         SELECT line.thread_id, @number, @state, @headCommit, @checks, @noteRef, @heardUntil,
           @waitingRunId, @waitingSince, NULL, @lookedAt
         FROM project_lines line
         WHERE line.thread_id = @threadId AND line.owner_id = @ownerId AND line.agent_id = @agentId
         ON CONFLICT (thread_id, number) DO UPDATE SET
           state = excluded.state, head_commit = excluded.head_commit, checks = excluded.checks,
           note_ref = excluded.note_ref, heard_until = excluded.heard_until,
           waiting_run_id = excluded.waiting_run_id, waiting_since = excluded.waiting_since,
           notified_at = CASE WHEN notified_at IS @notifiedAt THEN NULL ELSE notified_at END,
           looked_at = excluded.looked_at`,
      )
      .run(input);
    if (changes !== 1) this.fail("PORT_CONFLICT", "PROJECT_LINE_MISSING");
  }

  private setAutoMerge(input: Input<"setAutoMerge">): void {
    const { changes } = this.database
      .prepare(
        `UPDATE project_repositories SET auto_merge = @on WHERE project_id = (
           SELECT id FROM projects
           WHERE id = @projectId AND owner_id = @ownerId AND agent_id = @agentId
         )`,
      )
      .run({ ...input, on: Number(input.on) });
    if (changes !== 1) this.fail("PORT_CONFLICT", "PROJECT_REPOSITORY_MISSING");
  }

  private saveMerge(input: Input<"saveMerge">): void {
    this.assertDiskHeadroom();
    const { changes } = this.database
      .prepare(
        `INSERT INTO project_merges (
           thread_id, number, state, accepted_commit, updated_commit, merged_commit, check_id,
           version, approved_by_owner, run_id, result_ref, accepted_at, merged_at, main_checked_at
         )
         SELECT pull.thread_id, pull.number, @state, @acceptedCommit, @updatedCommit,
           @mergedCommit, @checkId, @version, @approvedByOwner, @runId, @resultRef, @acceptedAt,
           @mergedAt, @mainCheckedAt
         FROM project_pulls pull JOIN project_lines line ON line.thread_id = pull.thread_id
         WHERE pull.thread_id = @threadId AND pull.number = @number
           AND line.owner_id = @ownerId AND line.agent_id = @agentId
         ON CONFLICT (thread_id, number) DO UPDATE SET
           state = excluded.state, accepted_commit = excluded.accepted_commit,
           updated_commit = excluded.updated_commit, merged_commit = excluded.merged_commit,
           check_id = excluded.check_id, version = excluded.version,
           approved_by_owner = excluded.approved_by_owner,
           run_id = excluded.run_id, result_ref = excluded.result_ref,
           accepted_at = excluded.accepted_at, merged_at = excluded.merged_at,
           main_checked_at = excluded.main_checked_at`,
      )
      .run({ ...input, approvedByOwner: Number(input.approvedByOwner) });
    if (changes !== 1) this.fail("PORT_CONFLICT", "PROJECT_PULL_MISSING");
  }

  private dropMerge(input: Input<"dropMerge">): void {
    this.database
      .prepare(
        `DELETE FROM project_merges WHERE number = @number AND state <> 'merged' AND thread_id = (
           SELECT thread_id FROM project_lines
           WHERE thread_id = @threadId AND owner_id = @ownerId AND agent_id = @agentId
         )`,
      )
      .run(input);
  }

  private planLine(input: Input<"planLine">): void {
    const { afterThreadIds, ...line } = input;
    const [afterThreadId] = afterThreadIds;
    if (afterThreadId === undefined)
      this.fail("PORT_INVALID_OPERATION", "A planned line waits for another");
    this.assertDiskHeadroom();
    this.database.transaction(() => {
      this.database
        .prepare(
          `INSERT INTO project_planned_lines (
             id, project_id, after_thread_id, run_id, content_ref, planned_at
           )
           SELECT @id, id, @afterThreadId, @runId, @contentRef, @plannedAt FROM projects
           WHERE id = @projectId AND owner_id = @ownerId AND agent_id = @agentId
           ON CONFLICT (id) DO UPDATE SET after_thread_id = excluded.after_thread_id`,
        )
        .run({ ...line, afterThreadId });
      this.database.prepare("DELETE FROM project_planned_waits WHERE planned_id = ?").run(line.id);
      const wait = this.database.prepare(
        `INSERT INTO project_planned_waits (planned_id, after_thread_id)
         SELECT id, ? FROM project_planned_lines WHERE id = ?`,
      );
      for (const threadId of afterThreadIds) wait.run(threadId, line.id);
    })();
  }

  private plannedLines(input: Input<"plannedLines">): readonly ProjectPlannedLine[] {
    const rows = this.database
      .prepare(
        `SELECT planned.id, planned.project_id AS projectId, (
             SELECT json_group_array(threadId) FROM (
               SELECT wait.after_thread_id AS threadId FROM project_planned_waits wait
               WHERE wait.planned_id = planned.id
               UNION SELECT planned.after_thread_id ORDER BY threadId
             )
           ) AS afterThreadIds, planned.run_id AS runId,
           planned.content_ref AS contentRef, planned.planned_at AS plannedAt
         FROM project_planned_lines planned JOIN projects project ON project.id = planned.project_id
         WHERE project.owner_id = @ownerId AND project.agent_id = @agentId
         ORDER BY planned.planned_at, planned.id`,
      )
      .all(input) as (Omit<ProjectPlannedLine, "afterThreadIds"> & { afterThreadIds: string })[];
    return rows.map((row) => ({
      ...row,
      afterThreadIds: JSON.parse(row.afterThreadIds) as string[],
    }));
  }

  private dropPlannedLine(input: Input<"dropPlannedLine">): void {
    this.database
      .prepare(
        `DELETE FROM project_planned_lines WHERE id = @id AND project_id IN (
           SELECT id FROM projects WHERE owner_id = @ownerId AND agent_id = @agentId
         )`,
      )
      .run(input);
  }

  private notify(input: Input<"notify">): { readonly projects: number; readonly pulls: number } {
    const projects = this.database
      .prepare(
        `SELECT COUNT(*) FROM project_repositories home
         JOIN projects project ON project.id = home.project_id
         WHERE home.repository = ? AND project.owner_id = ? AND project.agent_id = ?`,
      )
      .pluck()
      .get(input.repository, input.ownerId, input.agentId) as number;
    const { changes } = this.database
      .prepare(
        `UPDATE project_pulls SET notified_at = @now
         WHERE (state = 'open' OR EXISTS (
           SELECT 1 FROM project_merges done
           WHERE done.thread_id = project_pulls.thread_id AND done.number = project_pulls.number
             AND done.state = 'merged' AND done.main_checked_at IS NULL
         )) AND thread_id IN (
           SELECT line.thread_id FROM project_lines line
           JOIN project_repositories home ON home.project_id = line.project_id
           WHERE home.repository = @repository AND line.owner_id = @ownerId
             AND line.agent_id = @agentId
         )`,
      )
      .run(input);
    return { projects, pulls: changes };
  }

  private listDue(input: Input<"listDue">): readonly ProjectPullRecord[] {
    return this.database
      .prepare(
        `SELECT ${pullColumns} FROM ${pullTables}
         WHERE line.owner_id = @ownerId AND line.agent_id = @agentId
           AND (pull.state = 'open' OR (done.state = 'merged' AND done.main_checked_at IS NULL))
           AND (pull.notified_at IS NOT NULL OR pull.looked_at < @lookedBefore
             OR ((pull.waiting_run_id IS NOT NULL OR done.state IN ('queued', 'merged'))
               AND pull.looked_at < @waitingLookedBefore))
         ORDER BY pull.notified_at IS NULL, pull.waiting_run_id IS NULL, pull.looked_at
         LIMIT ${DUE_LIMIT}`,
      )
      .all(input)
      .map((row) => pullRecord(row as PullRow));
  }
}
