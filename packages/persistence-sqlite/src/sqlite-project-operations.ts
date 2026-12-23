import type {
  EndedProjectRun,
  ProjectLineRecord,
  ProjectStorePort,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<Method extends keyof ProjectStorePort> = Parameters<ProjectStorePort[Method]>[0];
type Scope = Input<"listEndedRuns">;

const lineColumns = `line.thread_id AS threadId, line.project_id AS projectId,
  project.name AS projectName, line.created_at AS createdAt`;

const ENDED_RUNS_LIMIT = 100;

export const PROJECT_LINE_RUN_SQL = `EXISTS (
  SELECT 1 FROM project_lines project_line
  WHERE project_line.thread_id = r.thread_id AND project_line.owner_id = r.owner_id
    AND project_line.agent_id = r.agent_id
)`;

function text(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= maximum;
}

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export class SqliteProjectOperations {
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
      case "project.openLine":
        return this.openLine(payload as Input<"openLine">);
      case "project.readLine":
        return this.readLine(payload as Input<"readLine">);
      case "project.resumeLine":
        return this.resumeLine(payload as Input<"resumeLine">);
      case "project.listEndedRuns":
        return this.listEndedRuns(payload as Scope);
      case "project.markReported":
        return this.markReported(payload as Input<"markReported">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown project operation ${operation}`);
    }
  }

  private openLine(input: Input<"openLine">): ProjectLineRecord {
    if (
      !text(input.threadId, 256) ||
      !text(input.projectId, 200) ||
      !text(input.projectName, 128) ||
      !validTime(input.now)
    )
      this.fail("PORT_INVALID_OPERATION", "Project line is invalid");
    this.assertDiskHeadroom();
    return this.database.transaction(() => {
      this.database
        .prepare(
          `INSERT INTO projects (id, owner_id, agent_id, name, created_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (owner_id, agent_id, name) DO NOTHING`,
        )
        .run(input.projectId, input.ownerId, input.agentId, input.projectName, input.now);
      this.database
        .prepare(
          `INSERT INTO project_lines (thread_id, project_id, owner_id, agent_id, created_at)
           SELECT ?, id, owner_id, agent_id, ? FROM projects
           WHERE owner_id = ? AND agent_id = ? AND name = ?
           ON CONFLICT (thread_id) DO NOTHING`,
        )
        .run(input.threadId, input.now, input.ownerId, input.agentId, input.projectName);
      const line = this.readLine(input);
      if (line?.projectName !== input.projectName)
        return this.fail("PORT_CONFLICT", "PROJECT_LINE_REUSED");
      return line;
    })();
  }

  private readLine(input: Input<"readLine">): ProjectLineRecord | undefined {
    const row = this.database
      .prepare(
        `SELECT ${lineColumns} FROM project_lines line
         JOIN projects project ON project.id = line.project_id
         WHERE line.owner_id = ? AND line.agent_id = ? AND line.thread_id = ?`,
      )
      .get(input.ownerId, input.agentId, input.threadId) as ProjectLineRecord | undefined;
    return row && Object.freeze(row);
  }

  private resumeLine(input: Input<"resumeLine">): void {
    if (!validTime(input.now)) this.fail("PORT_INVALID_OPERATION", "Project line is invalid");
    this.database
      .prepare(
        `UPDATE subthreads SET status = 'open', updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND thread_id = ? AND status = 'returned'
           AND EXISTS (SELECT 1 FROM project_lines line WHERE line.thread_id = subthreads.thread_id)`,
      )
      .run(input.now, input.ownerId, input.agentId, input.threadId);
  }

  private listEndedRuns(input: Scope): readonly EndedProjectRun[] {
    const lines = this.database
      .prepare(
        `SELECT line.thread_id AS threadId, r.id AS runId, r.status FROM project_lines line
         JOIN runs r ON r.id = (
           SELECT latest.id FROM runs latest
           WHERE latest.owner_id = line.owner_id AND latest.agent_id = line.agent_id
             AND latest.thread_id = line.thread_id
           ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1
         )
         WHERE line.owner_id = ? AND line.agent_id = ?
           AND r.status IN ('completed', 'failed', 'cancelled')
           AND line.reported_run_id IS NOT r.id
         ORDER BY r.updated_at, r.id LIMIT ?`,
      )
      .all(input.ownerId, input.agentId, ENDED_RUNS_LIMIT) as Omit<
      EndedProjectRun,
      "failuresInARow"
    >[];
    const failures = this.database.prepare(
      `SELECT COUNT(*) AS count FROM runs failed
       WHERE failed.owner_id = ? AND failed.agent_id = ? AND failed.thread_id = ?
         AND failed.status = 'failed'
         AND NOT EXISTS (
           SELECT 1 FROM runs better
           WHERE better.owner_id = failed.owner_id AND better.agent_id = failed.agent_id
             AND better.thread_id = failed.thread_id AND better.status <> 'failed'
             AND (better.created_at, better.id) > (failed.created_at, failed.id)
         )`,
    );
    return lines.map((line) => {
      const { count } = failures.get(input.ownerId, input.agentId, line.threadId) as {
        count: number;
      };
      return Object.freeze({ ...line, failuresInARow: count });
    });
  }

  private markReported(input: Input<"markReported">): void {
    if (!text(input.runId, 256)) this.fail("PORT_INVALID_OPERATION", "Project line is invalid");
    this.database
      .prepare(
        `UPDATE project_lines SET reported_run_id = ?
         WHERE owner_id = ? AND agent_id = ? AND thread_id = ?`,
      )
      .run(input.runId, input.ownerId, input.agentId, input.threadId);
  }
}
