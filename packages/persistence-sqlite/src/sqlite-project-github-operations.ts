import type {
  ProjectGithubStorePort,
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
  pull.looked_at AS lookedAt`;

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
             project_id, repository, default_branch, made_here, connected_at
           )
           SELECT id, @repository, @defaultBranch, @madeHere, @now FROM projects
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
           home.made_here AS madeHere, home.connected_at AS connectedAt
         FROM project_repositories home JOIN projects project ON project.id = home.project_id
         WHERE home.project_id = ? AND project.owner_id = ? AND project.agent_id = ?`,
      )
      .get(input.projectId, input.ownerId, input.agentId) as
      | (Omit<ProjectRepositoryRecord, "madeHere"> & { readonly madeHere: number })
      | undefined;
    return row && Object.freeze({ ...row, madeHere: row.madeHere === 1 });
  }

  private pulls(input: Input<"pulls">): readonly ProjectPullRecord[] {
    return this.database
      .prepare(
        `SELECT ${pullColumns} FROM project_pulls pull
         JOIN project_lines line ON line.thread_id = pull.thread_id
         WHERE line.project_id = ? AND line.owner_id = ? AND line.agent_id = ?
         ORDER BY pull.number`,
      )
      .all(input.projectId, input.ownerId, input.agentId) as ProjectPullRecord[];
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
         WHERE state = 'open' AND thread_id IN (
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
        `SELECT ${pullColumns} FROM project_pulls pull
         JOIN project_lines line ON line.thread_id = pull.thread_id
         WHERE line.owner_id = @ownerId AND line.agent_id = @agentId AND pull.state = 'open'
           AND (pull.notified_at IS NOT NULL OR pull.looked_at < @lookedBefore
             OR (pull.waiting_run_id IS NOT NULL AND pull.looked_at < @waitingLookedBefore))
         ORDER BY pull.notified_at IS NULL, pull.waiting_run_id IS NULL, pull.looked_at
         LIMIT ${DUE_LIMIT}`,
      )
      .all(input) as ProjectPullRecord[];
  }
}
