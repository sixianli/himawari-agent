import type {
  EndedProjectRun,
  HeardProjectWordsRecord,
  LeftOnlineComputer,
  ProjectLetterRecord,
  ProjectLimitRecord,
  ProjectLineRecord,
  ProjectNoteRecord,
  ProjectOrderRecord,
  ProjectRecord,
  ProjectStorePort,
  ProjectVersionRecord,
  ProjectWordsRecord,
} from "@himawari-agent/application";
import { ADVISORY_REQUIREMENT_IDS } from "@himawari-agent/application/acceptance";
import type Database from "better-sqlite3";
import { spentCostMicros } from "./spent-cost.ts";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<Method extends keyof ProjectStorePort> = Parameters<ProjectStorePort[Method]>[0];
type Scope = Input<"list">;

const lineColumns = `line.thread_id AS threadId, line.project_id AS projectId,
  project.name AS projectName, project.kind, line.computer, line.requirements_ref AS requirementsRef,
  line.checks_thread_id AS checksThreadId, line.reminders,
  line.repairs_main AS repairsMain, line.after_thread_id AS afterThreadId,
  line.created_at AS createdAt`;
const versionColumns = `number, commit_id AS "commit", check_id AS checkId,
  line_thread_id AS lineThreadId, title_ref AS titleRef, back_to AS backTo,
  created_at AS createdAt`;

const ENDED_RUNS_LIMIT = 100;

type LineRow = Omit<ProjectLineRecord, "repairsMain"> & { readonly repairsMain: number };
const lineRecord = (row: LineRow): ProjectLineRecord =>
  Object.freeze({ ...row, repairsMain: row.repairsMain === 1 });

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

const WORDS_COLUMNS = `words.id, words.project_id AS projectId, words.message_id AS messageId,
  words.question_message_id AS questionMessageId, words.said_thread_id AS saidThreadId,
  words.said_run_id AS saidRunId, words.said_at AS saidAt,
  words.answered_at AS answeredAt`;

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
      case "project.create":
        return this.create(payload as Input<"create">);
      case "project.setCoordinator":
        return this.setCoordinator(payload as Input<"setCoordinator">);
      case "project.coordinatedBy":
        return this.coordinatedBy(payload as Input<"coordinatedBy">);
      case "project.keepWords":
        return this.keepWords(payload as Input<"keepWords">);
      case "project.listWords":
        return this.listWords(payload as Input<"listWords">);
      case "project.listOwnerMessages":
        return this.listOwnerMessages(payload as Input<"listOwnerMessages">);
      case "project.questionBefore":
        return this.questionBefore(payload as Input<"questionBefore">);
      case "project.noteSaying":
        return this.noteSaying(payload as Input<"noteSaying">);
      case "project.noteQuestion":
        return this.noteQuestion(payload as Input<"noteQuestion">);
      case "project.askedAt":
        return this.askedAt(payload as Input<"askedAt">);
      case "project.readLimit":
        return this.readLimit(payload as Input<"readLimit">);
      case "project.setLimit":
        return this.setLimit(payload as Input<"setLimit">);
      case "project.listHeardWords":
        return this.listHeardWords(payload as Input<"listHeardWords">);
      case "project.markAnswered":
        return this.markAnswered(payload as Input<"markAnswered">);
      case "project.drop":
        return this.drop(payload as Input<"drop">);
      case "project.listDrops":
        return this.listDrops(payload as Input<"listDrops">);
      case "project.keepForFinal":
        return this.keepForFinal(payload as Input<"keepForFinal">);
      case "project.addLetter":
        return this.addLetter(payload as Input<"addLetter">);
      case "project.settleLetter":
        return this.settleLetter(payload as Input<"settleLetter">);
      case "project.listLetters":
        return this.listLetters(payload as Input<"listLetters">);
      case "project.addNote":
        return this.addNote(payload as Input<"addNote">);
      case "project.removeNote":
        return this.removeNote(payload as Input<"removeNote">);
      case "project.listNotes":
        return this.listNotes(payload as Input<"listNotes">);
      case "project.placeOrder":
        return this.placeOrder(payload as Input<"placeOrder">);
      case "project.read":
        return this.read(payload as Input<"read">);
      case "project.list":
        return this.list(payload as Scope);
      case "project.setRequirements":
        return this.setRequirements(payload as Input<"setRequirements">);
      case "project.setReminders":
        return this.setReminders(payload as Input<"setReminders">);
      case "project.addVersion":
        return this.addVersion(payload as Input<"addVersion">);
      case "project.openLine":
        return this.openLine(payload as Input<"openLine">);
      case "project.openOnline":
        return this.openOnline(payload as Input<"openOnline">);
      case "project.setComputer":
        return this.setComputer(payload as Input<"setComputer">);
      case "project.listLeftOnline":
        return this.listLeftOnline(payload as Scope);
      case "project.closeOnline":
        return this.closeOnline(payload as Input<"closeOnline">);
      case "project.readLine":
        return this.readLine(payload as Input<"readLine">);
      case "project.readBudget":
        return this.readBudget(payload as Input<"readBudget">);
      case "project.resumeLine":
        return this.resumeLine(payload as Input<"resumeLine">);
      case "project.rememberRun":
        return this.rememberRun(payload as Input<"rememberRun">);
      case "project.projectsOfRuns":
        return this.projectsOfRuns(payload as Input<"projectsOfRuns">);
      case "project.toldMoreSince":
        return this.toldMoreSince(payload as Input<"toldMoreSince">);
      case "project.listEndedRuns":
        return this.listEndedRuns(payload as Input<"listEndedRuns">);
      case "project.markReported":
        return this.markReported(payload as Input<"markReported">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown project operation ${operation}`);
    }
  }

  private create(input: Input<"create">): ProjectRecord {
    if (!text(input.projectId, 200) || !text(input.projectName, 128) || !validTime(input.now))
      this.fail("PORT_INVALID_OPERATION", "Project is invalid");
    this.assertDiskHeadroom();
    return this.database.transaction(() => {
      const { ownerId, agentId, projectName: name } = input;
      this.addProject(input);
      return this.read({ ownerId, agentId, name }) ?? this.fail("PORT_CONFLICT", "PROJECT_MISSING");
    })();
  }

  private addProject(input: Input<"create">): void {
    this.database
      .prepare(
        `INSERT INTO projects (id, owner_id, agent_id, name, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (owner_id, agent_id, name) DO NOTHING`,
      )
      .run(input.projectId, input.ownerId, input.agentId, input.projectName, input.now);
  }

  private setCoordinator(input: Input<"setCoordinator">): void {
    if (!text(input.threadId, 256) || !validTime(input.now))
      this.fail("PORT_INVALID_OPERATION", "Project coordinator is invalid");
    this.assertDiskHeadroom();
    this.database.transaction(() => {
      this.database
        .prepare(
          `INSERT INTO project_coordinators (project_id, thread_id, created_at)
           SELECT id, ?, ? FROM projects WHERE owner_id = ? AND agent_id = ? AND id = ?
           ON CONFLICT (project_id) DO NOTHING`,
        )
        .run(input.threadId, input.now, input.ownerId, input.agentId, input.projectId);
      if (this.coordinatedBy(input)?.id !== input.projectId)
        this.fail("PORT_CONFLICT", "PROJECT_HAS_A_COORDINATOR");
    })();
  }

  private coordinatedBy(input: Input<"coordinatedBy">): ProjectRecord | undefined {
    const projectId = this.database
      .prepare(
        `SELECT project.id FROM project_coordinators coordinator
         JOIN projects project ON project.id = coordinator.project_id
         WHERE coordinator.thread_id = ? AND project.owner_id = ? AND project.agent_id = ?`,
      )
      .pluck()
      .get(input.threadId, input.ownerId, input.agentId) as string | undefined;
    return projectId === undefined
      ? undefined
      : this.read({ ownerId: input.ownerId, agentId: input.agentId, projectId });
  }

  private keepWords(input: Input<"keepWords">): boolean {
    if (!text(input.id, 128) || !validTime(input.now))
      this.fail("PORT_INVALID_OPERATION", "Project words are invalid");
    this.assertDiskHeadroom();
    const kept = this.database
      .prepare(
        `INSERT INTO project_words (
           id, project_id, message_id, question_message_id, said_thread_id, said_run_id,
           said_at, created_at
         )
         SELECT @id, project.id, said.id, (
             SELECT question.id FROM thread_messages question
             WHERE question.id = @questionMessageId AND question.thread_id = said.thread_id
               AND question.role = 'agent' AND question.sequence < said.sequence
           ), said.thread_id, run.id, said.committed_at, @now
         FROM projects project
         JOIN thread_messages said ON said.id = @messageId AND said.role = 'owner'
           AND said.owner_id = project.owner_id AND said.agent_id = project.agent_id
         JOIN runs run ON run.id = @saidRunId AND run.thread_id = said.thread_id
         WHERE project.id = @projectId AND project.owner_id = @ownerId
           AND project.agent_id = @agentId
         ON CONFLICT DO NOTHING`,
      )
      .run({ ...input, questionMessageId: input.questionMessageId ?? null });
    return kept.changes === 1;
  }

  private listWords(input: Input<"listWords">): readonly ProjectWordsRecord[] {
    return this.database
      .prepare(
        `SELECT ${WORDS_COLUMNS} FROM project_words words
         JOIN projects project ON project.id = words.project_id
         WHERE words.project_id = @projectId AND project.owner_id = @ownerId
           AND project.agent_id = @agentId
         ORDER BY words.said_at, words.id`,
      )
      .all(input) as ProjectWordsRecord[];
  }

  private listHeardWords(input: Input<"listHeardWords">): readonly HeardProjectWordsRecord[] {
    return this.database
      .prepare(
        `SELECT ${WORDS_COLUMNS}, heard.id AS heardByRunId, heard.status AS heardStatus
         FROM project_words words
         JOIN projects project ON project.id = words.project_id
         JOIN inbox_events event ON event.owner_id = project.owner_id
           AND event.agent_id = project.agent_id AND event.source_kind = @sourceKind
           AND event.source_ref = words.id
         JOIN runs heard ON heard.id = event.run_id
         WHERE words.answered_at IS NULL
           AND project.owner_id = @ownerId AND project.agent_id = @agentId
           AND event.status NOT IN ('queued', 'running')
           AND heard.status IN ('completed', 'failed', 'cancelled')
         ORDER BY words.said_at, words.id LIMIT @limit`,
      )
      .all({ ...input, limit: ENDED_RUNS_LIMIT }) as HeardProjectWordsRecord[];
  }

  private listOwnerMessages(input: Input<"listOwnerMessages">) {
    return this.database
      .prepare(
        `SELECT id AS messageId, sequence FROM thread_messages
         WHERE thread_id = @threadId AND owner_id = @ownerId AND agent_id = @agentId
           AND role = 'owner' AND message_status = 'committed' AND internal = 0
           AND (@before IS NULL OR sequence < @before)
         ORDER BY sequence DESC LIMIT @limit`,
      )
      .all(input) as { messageId: string; sequence: number }[];
  }

  private questionBefore(input: Input<"questionBefore">): string | null {
    const question = this.database
      .prepare(
        `SELECT question.id FROM thread_messages said
         JOIN thread_messages question ON question.thread_id = said.thread_id
           AND question.role = 'agent' AND question.message_status = 'committed'
           AND question.internal = 0 AND question.sequence < said.sequence
         WHERE said.id = @messageId AND said.owner_id = @ownerId AND said.agent_id = @agentId
         ORDER BY question.sequence DESC LIMIT 1`,
      )
      .pluck()
      .get(input) as string | undefined;
    return question ?? null;
  }

  private noteSaying(input: Input<"noteSaying">): void {
    if (!validTime(input.now)) this.fail("PORT_INVALID_OPERATION", "Project saying is invalid");
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO project_sayings (message_id, project_id, created_at)
         SELECT said.id, project.id, @now FROM projects project
         JOIN thread_messages said ON said.id = @messageId AND said.role = 'agent'
           AND said.owner_id = project.owner_id AND said.agent_id = project.agent_id
         WHERE project.id = @projectId AND project.owner_id = @ownerId
           AND project.agent_id = @agentId
         ON CONFLICT (message_id) DO NOTHING`,
      )
      .run(input);
  }

  private noteQuestion(input: Input<"noteQuestion">): void {
    if (!text(input.subject, 300) || !validTime(input.now))
      this.fail("PORT_INVALID_OPERATION", "Project question is invalid");
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO project_questions (project_id, subject, asked_at)
         SELECT id, @subject, @now FROM projects
         WHERE id = @projectId AND owner_id = @ownerId AND agent_id = @agentId
         ON CONFLICT (project_id, subject) DO UPDATE SET asked_at = excluded.asked_at`,
      )
      .run(input);
  }

  private askedAt(input: Input<"askedAt">): string | null {
    const asked = this.database
      .prepare(
        `SELECT question.asked_at FROM project_questions question
         JOIN projects project ON project.id = question.project_id
         WHERE question.project_id = @projectId AND question.subject = @subject
           AND project.owner_id = @ownerId AND project.agent_id = @agentId`,
      )
      .pluck()
      .get(input) as string | undefined;
    return asked ?? null;
  }

  private readLimit(input: Input<"readLimit">): ProjectLimitRecord | null {
    const limit = this.database
      .prepare(
        `SELECT budget_micros AS budgetMicros FROM project_limits
         WHERE owner_id = @ownerId AND agent_id = @agentId`,
      )
      .get(input) as ProjectLimitRecord | undefined;
    return limit ?? null;
  }

  private setLimit(input: Input<"setLimit">): void {
    if (!validTime(input.now)) this.fail("PORT_INVALID_OPERATION", "Project limit is invalid");
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO project_limits (owner_id, agent_id, budget_micros, updated_at)
         VALUES (@ownerId, @agentId, @budgetMicros, @now)
         ON CONFLICT (owner_id, agent_id) DO UPDATE SET
           budget_micros = coalesce(excluded.budget_micros, budget_micros),
           updated_at = excluded.updated_at`,
      )
      .run(input);
  }

  private markAnswered(input: Input<"markAnswered">): void {
    if (!validTime(input.now)) this.fail("PORT_INVALID_OPERATION", "Project words are invalid");
    this.database
      .prepare(
        `UPDATE project_words SET answered_at = ? WHERE id = ? AND answered_at IS NULL
           AND project_id IN (SELECT id FROM projects WHERE owner_id = ? AND agent_id = ?)`,
      )
      .run(input.now, input.id, input.ownerId, input.agentId);
  }

  private drop(input: Input<"drop">): void {
    if (!text(input.subject, 256) || !validTime(input.now))
      this.fail("PORT_INVALID_OPERATION", "Project drop is invalid");
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO project_drops (project_id, subject, dropped_at)
         SELECT id, @subject, @now FROM projects
         WHERE id = @projectId AND owner_id = @ownerId AND agent_id = @agentId
         ON CONFLICT (project_id, subject) DO NOTHING`,
      )
      .run(input);
  }

  private listDrops(input: Input<"listDrops">): readonly string[] {
    return this.database
      .prepare(
        `SELECT dropped.subject FROM project_drops dropped
         JOIN projects project ON project.id = dropped.project_id
         WHERE dropped.project_id = @projectId AND project.owner_id = @ownerId
           AND project.agent_id = @agentId
         ORDER BY dropped.dropped_at, dropped.subject`,
      )
      .pluck()
      .all(input) as string[];
  }

  private keepForFinal(input: Input<"keepForFinal">): number {
    if (
      !Number.isSafeInteger(input.requirements) ||
      input.requirements < 0 ||
      !validTime(input.now)
    )
      this.fail("PORT_INVALID_OPERATION", "Project reserve is invalid");
    const perRequirement = this.database
      .prepare(
        `WITH checked AS (
           SELECT line.project_id AS project_id, check_.id AS id, line.thread_id AS thread_id,
             (SELECT count(*) FROM acceptance_requirements needed
              WHERE needed.check_id = check_.id) AS requirements
           FROM project_lines line
           JOIN acceptance_checks check_ ON check_.id = 'acceptance:' || line.thread_id
             AND check_.status = 'finished'
           WHERE line.owner_id = @ownerId AND line.agent_id = @agentId
         ), costs AS (
           SELECT checked.project_id AS project_id, checked.requirements AS requirements,
             (SELECT coalesce(sum(account.spent_cost_micros), 0) FROM model_budget_accounts account
              JOIN runs run ON run.owner_id = account.owner_id AND run.agent_id = account.agent_id
                AND run.id = account.run_id
              WHERE run.thread_id = checked.thread_id AND account.parent_kind = 'run') AS micros
           FROM checked
         )
         SELECT coalesce(
           (SELECT CAST(sum(micros) AS REAL) / nullif(sum(requirements), 0) FROM costs
            WHERE project_id = @projectId),
           (SELECT CAST(sum(micros) AS REAL) / nullif(sum(requirements), 0) FROM costs),
           0)`,
      )
      .pluck()
      .get(input) as number;
    const budget = this.database
      .prepare(
        `SELECT budget_micros FROM project_orders WHERE project_id = ? ORDER BY number DESC LIMIT 1`,
      )
      .pluck()
      .get(input.projectId) as number | undefined;
    const kept = Math.min(
      Math.ceil(perRequirement * input.requirements),
      Math.floor((budget ?? 0) / 2),
    );
    this.database
      .prepare(
        `INSERT INTO project_final_reserves (project_id, kept_micros, updated_at)
         SELECT id, @kept, @now FROM projects
         WHERE id = @projectId AND owner_id = @ownerId AND agent_id = @agentId
         ON CONFLICT (project_id) DO UPDATE SET
           kept_micros = excluded.kept_micros, updated_at = excluded.updated_at`,
      )
      .run({ ...input, kept });
    return kept;
  }

  private addLetter(input: Input<"addLetter">): void {
    if (
      !text(input.id, 128) ||
      !text(input.fromThreadId, 256) ||
      !text(input.contentRef, 256) ||
      !validTime(input.now)
    )
      this.fail("PORT_INVALID_OPERATION", "Project letter is invalid");
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO project_letters
           (id, project_id, from_thread_id, to_thread_id, answers_id, content_ref, sent_at)
         SELECT @id, id, @fromThreadId, @toThreadId, @answersId, @contentRef, @now FROM projects
         WHERE id = @projectId AND owner_id = @ownerId AND agent_id = @agentId
         ON CONFLICT (id) DO NOTHING`,
      )
      .run(input);
  }

  private settleLetter(input: Input<"settleLetter">): void {
    if (!validTime(input.now)) this.fail("PORT_INVALID_OPERATION", "Project letter is invalid");
    this.database
      .prepare(
        `UPDATE project_letters SET settled_at = @now
         WHERE id = @id AND settled_at IS NULL AND project_id IN (
           SELECT id FROM projects WHERE owner_id = @ownerId AND agent_id = @agentId
         )`,
      )
      .run(input);
  }

  private listLetters(input: Input<"listLetters">): readonly ProjectLetterRecord[] {
    return this.database
      .prepare(
        `SELECT letter.id, letter.from_thread_id AS fromThreadId,
                letter.to_thread_id AS toThreadId, letter.answers_id AS answersId,
                letter.content_ref AS contentRef, letter.sent_at AS sentAt,
                letter.settled_at AS settledAt
         FROM project_letters letter JOIN projects project ON project.id = letter.project_id
         WHERE letter.project_id = @projectId AND project.owner_id = @ownerId
           AND project.agent_id = @agentId
         ORDER BY letter.sent_at, letter.rowid`,
      )
      .all(input) as ProjectLetterRecord[];
  }

  private addNote(input: Input<"addNote">): void {
    if (!text(input.id, 128) || !text(input.contentRef, 256) || !validTime(input.now))
      this.fail("PORT_INVALID_OPERATION", "Project note is invalid");
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO project_notes (id, project_id, content_ref, noted_at)
         SELECT @id, id, @contentRef, @now FROM projects
         WHERE id = @projectId AND owner_id = @ownerId AND agent_id = @agentId
         ON CONFLICT (id) DO NOTHING`,
      )
      .run(input);
  }

  private removeNote(input: Input<"removeNote">): boolean {
    const removed = this.database
      .prepare(
        `DELETE FROM project_notes WHERE id = @id AND project_id = @projectId
           AND project_id IN (SELECT id FROM projects WHERE owner_id = @ownerId AND agent_id = @agentId)`,
      )
      .run(input);
    return removed.changes === 1;
  }

  private listNotes(input: Input<"listNotes">): readonly ProjectNoteRecord[] {
    return this.database
      .prepare(
        `SELECT note.id, note.content_ref AS contentRef, note.noted_at AS notedAt
         FROM project_notes note JOIN projects project ON project.id = note.project_id
         WHERE note.project_id = @projectId AND project.owner_id = @ownerId
           AND project.agent_id = @agentId
         ORDER BY note.noted_at, note.id`,
      )
      .all(input) as ProjectNoteRecord[];
  }

  private placeOrder(input: Input<"placeOrder">): ProjectRecord {
    if (
      !text(input.projectId, 200) ||
      !text(input.projectName, 128) ||
      !text(input.orderKey, 256) ||
      !text(input.contentRef, 256) ||
      !Number.isSafeInteger(input.budgetMicros) ||
      input.budgetMicros <= 0 ||
      !validTime(input.now)
    )
      this.fail("PORT_INVALID_OPERATION", "Project order is invalid");
    this.assertDiskHeadroom();
    return this.database.transaction(() => {
      const { ownerId, agentId, projectName: name } = input;
      const before = this.read({ ownerId, agentId, name });
      const spentBefore = input.raisesBudgetOnly
        ? (before?.order?.spentBeforeMicros ?? 0)
        : (before?.spentMicros ?? 0);
      this.addProject(input);
      this.database
        .prepare(
          `INSERT INTO project_orders (
             project_id, number, order_key, content_ref, budget_micros, spent_before_micros,
             agreed_at
           )
           SELECT project.id, 1 + (
             SELECT COUNT(*) FROM project_orders placed WHERE placed.project_id = project.id
           ), ?, ?, ?, ?, ? FROM projects project
           WHERE project.owner_id = ? AND project.agent_id = ? AND project.name = ?
           ON CONFLICT (order_key) DO NOTHING`,
        )
        .run(
          input.orderKey,
          input.contentRef,
          input.budgetMicros,
          spentBefore,
          input.now,
          input.ownerId,
          input.agentId,
          input.projectName,
        );
      return this.read({ ownerId, agentId, name }) ?? this.fail("PORT_CONFLICT", "PROJECT_MISSING");
    })();
  }

  private rememberRun(input: Input<"rememberRun">): void {
    if (!validTime(input.now)) this.fail("PORT_INVALID_OPERATION", "Project run is invalid");
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO project_runs (project_id, run_id, created_at)
         SELECT project.id, run.id, ? FROM projects project JOIN runs run ON run.id = ?
         WHERE project.id = ? AND project.owner_id = ? AND project.agent_id = ?
         ON CONFLICT (project_id, run_id) DO NOTHING`,
      )
      .run(input.now, input.runId, input.projectId, input.ownerId, input.agentId);
  }

  private projectsOfRuns(
    input: Input<"projectsOfRuns">,
  ): readonly { readonly runId: string; readonly projectId: string }[] {
    return this.database
      .prepare(
        `SELECT remembered.run_id AS runId, project.id AS projectId
         FROM projects project JOIN project_runs remembered ON remembered.project_id = project.id
         WHERE project.owner_id = @ownerId AND project.agent_id = @agentId AND project.kind = 'project'
           AND remembered.run_id IN (SELECT value FROM json_each(@runIds))
         UNION
         SELECT event.run_id AS runId, project.id AS projectId
         FROM projects project
         JOIN project_lines line ON line.project_id = project.id
         JOIN inbox_events event ON event.subthread_id = line.thread_id
         WHERE project.owner_id = @ownerId AND project.agent_id = @agentId AND project.kind = 'project'
           AND event.run_id IN (SELECT value FROM json_each(@runIds))
         ORDER BY runId, projectId`,
      )
      .all({
        ownerId: input.ownerId,
        agentId: input.agentId,
        runIds: JSON.stringify(input.runIds),
      }) as { runId: string; projectId: string }[];
  }

  private read(input: Input<"read">): ProjectRecord | undefined {
    const [column, value] =
      "name" in input ? (["name", input.name] as const) : (["id", input.projectId] as const);
    const row = this.database
      .prepare(
        `SELECT id, name, created_at AS createdAt, (
           SELECT thread_id FROM project_coordinators WHERE project_id = projects.id
         ) AS coordinatorThreadId FROM projects
         WHERE owner_id = ? AND agent_id = ? AND kind = 'project' AND ${column} = ?`,
      )
      .get(input.ownerId, input.agentId, value) as
      | Pick<ProjectRecord, "id" | "name" | "createdAt" | "coordinatorThreadId">
      | undefined;
    if (!row) return undefined;
    const order = this.database
      .prepare(
        `SELECT number, content_ref AS contentRef, budget_micros AS budgetMicros,
           spent_before_micros AS spentBeforeMicros, agreed_at AS agreedAt
         FROM project_orders WHERE project_id = ? ORDER BY number DESC LIMIT 1`,
      )
      .get(row.id) as ProjectOrderRecord | undefined;
    const lines = this.database
      .prepare(
        `SELECT ${lineColumns} FROM project_lines line
         JOIN projects project ON project.id = line.project_id
         WHERE line.project_id = ? ORDER BY line.created_at, line.thread_id`,
      )
      .all(row.id)
      .map((line) => lineRecord(line as LineRow));
    const versions = this.database
      .prepare(
        `SELECT ${versionColumns} FROM project_versions WHERE project_id = ? ORDER BY number`,
      )
      .all(row.id) as ProjectVersionRecord[];
    const spentMicros = this.spentOn({ ...input, projectId: row.id });
    return Object.freeze({ ...row, order: order ?? null, lines, versions, spentMicros });
  }

  private list(input: Scope): readonly ProjectRecord[] {
    const ids = this.database
      .prepare(
        `SELECT id FROM projects WHERE owner_id = ? AND agent_id = ? AND kind = 'project'
         ORDER BY created_at DESC, id`,
      )
      .pluck()
      .all(input.ownerId, input.agentId) as string[];
    return ids.map(
      (projectId) =>
        this.read({ ...input, projectId }) ?? this.fail("PORT_CONFLICT", "PROJECT_MISSING"),
    );
  }

  private openLine(input: Input<"openLine">): ProjectLineRecord {
    if (
      !text(input.threadId, 256) ||
      !text(input.projectId, 200) ||
      (input.requirementsRef !== null && !text(input.requirementsRef, 256)) ||
      (input.checksThreadId !== null && !text(input.checksThreadId, 256)) ||
      !validTime(input.now)
    )
      this.fail("PORT_INVALID_OPERATION", "Project line is invalid");
    this.assertDiskHeadroom();
    return this.database.transaction(() => {
      this.database
        .prepare(
          `INSERT INTO project_lines (
             thread_id, project_id, owner_id, agent_id, requirements_ref, checks_thread_id,
             repairs_main, after_thread_id, created_at
           )
           SELECT ?, id, owner_id, agent_id, ?, ?, ?, ?, ? FROM projects
           WHERE owner_id = ? AND agent_id = ? AND id = ?
           ON CONFLICT (thread_id) DO NOTHING`,
        )
        .run(
          input.threadId,
          input.requirementsRef,
          input.checksThreadId,
          Number(input.repairsMain ?? false),
          input.afterThreadId ?? null,
          input.now,
          input.ownerId,
          input.agentId,
          input.projectId,
        );
      const line = this.readLine(input);
      if (line?.projectId !== input.projectId)
        return this.fail("PORT_CONFLICT", "PROJECT_LINE_REUSED");
      return line;
    })();
  }

  private openOnline(input: Input<"openOnline">): ProjectLineRecord {
    const projectId = `online:${input.threadId}`;
    if (!text(input.threadId, 128) || !text(projectId, 128) || !validTime(input.now))
      this.fail("PORT_INVALID_OPERATION", "Online computer is invalid");
    return this.database.transaction(() => {
      this.database
        .prepare(
          `INSERT INTO projects (id, owner_id, agent_id, name, kind, created_at)
           VALUES (?, ?, ?, ?, 'online', ?) ON CONFLICT (id) DO NOTHING`,
        )
        .run(projectId, input.ownerId, input.agentId, projectId, input.now);
      return this.openLine({
        ownerId: input.ownerId,
        agentId: input.agentId,
        threadId: input.threadId,
        projectId,
        requirementsRef: input.jobRef,
        checksThreadId: null,
        now: input.now,
      });
    })();
  }

  private setComputer(input: Input<"setComputer">): void {
    if (!text(input.computer, 256)) this.fail("PORT_INVALID_OPERATION", "Project line is invalid");
    this.database
      .prepare(
        `UPDATE project_lines SET computer = ?
         WHERE owner_id = ? AND agent_id = ? AND thread_id = ?`,
      )
      .run(input.computer, input.ownerId, input.agentId, input.threadId);
  }

  private listLeftOnline(input: Scope): readonly LeftOnlineComputer[] {
    return this.database
      .prepare(
        `SELECT project.id AS projectId, line.thread_id AS threadId,
           line.requirements_ref AS jobRef
         FROM projects project
         JOIN project_lines line ON line.project_id = project.id
         LEFT JOIN subthreads thread ON thread.thread_id = line.thread_id
         WHERE project.owner_id = ? AND project.agent_id = ? AND project.kind = 'online'
           AND project.closed_at IS NULL
           AND coalesce(thread.status, 'open') <> 'open'
           AND NOT EXISTS (
             SELECT 1 FROM runs r
             WHERE r.owner_id = line.owner_id AND r.agent_id = line.agent_id
               AND r.thread_id = line.thread_id
               AND r.status NOT IN ('completed', 'failed', 'cancelled')
           )
         ORDER BY project.created_at, project.id LIMIT ?`,
      )
      .all(input.ownerId, input.agentId, ENDED_RUNS_LIMIT) as LeftOnlineComputer[];
  }

  private closeOnline(input: Input<"closeOnline">): void {
    if (!text(input.projectId, 200) || !validTime(input.now))
      this.fail("PORT_INVALID_OPERATION", "Online computer is invalid");
    this.database
      .prepare(
        `UPDATE projects SET closed_at = ?
         WHERE owner_id = ? AND agent_id = ? AND id = ? AND kind = 'online' AND closed_at IS NULL`,
      )
      .run(input.now, input.ownerId, input.agentId, input.projectId);
  }

  private setRequirements(input: Input<"setRequirements">): boolean {
    if (!text(input.requirementsRef, 256))
      this.fail("PORT_INVALID_OPERATION", "Project line is invalid");
    const { changes } = this.database
      .prepare(
        `UPDATE project_lines SET requirements_ref = @requirementsRef
         WHERE owner_id = @ownerId AND agent_id = @agentId AND thread_id = @threadId
           AND (@insteadOf IS NULL OR requirements_ref = @insteadOf)`,
      )
      .run({ ...input, insteadOf: input.insteadOf ?? null });
    return changes === 1;
  }

  private setReminders(input: Input<"setReminders">): void {
    if (!Number.isSafeInteger(input.reminders) || input.reminders < 0)
      this.fail("PORT_INVALID_OPERATION", "Project line is invalid");
    this.database
      .prepare(
        `UPDATE project_lines SET reminders = ?
         WHERE owner_id = ? AND agent_id = ? AND thread_id = ?`,
      )
      .run(input.reminders, input.ownerId, input.agentId, input.threadId);
  }

  private addVersion(input: Input<"addVersion">): ProjectVersionRecord {
    if (
      !text(input.commit, 64) ||
      !text(input.checkId, 256) ||
      !text(input.titleRef, 256) ||
      !validTime(input.now)
    )
      this.fail("PORT_INVALID_OPERATION", "Project version is invalid");
    this.assertDiskHeadroom();
    return this.database.transaction(() => {
      const latest = () =>
        this.database
          .prepare(
            `SELECT ${versionColumns} FROM project_versions
             WHERE project_id = ? ORDER BY number DESC LIMIT 1`,
          )
          .get(input.projectId) as ProjectVersionRecord | undefined;
      const before = latest();
      if (before?.commit === input.commit) return before;
      const saved = this.database
        .prepare(
          `SELECT ${versionColumns} FROM project_versions
           WHERE project_id = ? AND commit_id = ? AND check_id = ? AND back_to IS ?`,
        )
        .get(input.projectId, input.commit, input.checkId, input.backTo) as
        | ProjectVersionRecord
        | undefined;
      if (saved) return saved;
      const passed = this.database
        .prepare(
          `SELECT 1 FROM acceptance_checks checked
           WHERE checked.id = @checkId AND checked.owner_id = @ownerId
             AND checked.agent_id = @agentId AND checked.status = 'finished'
             AND NOT EXISTS (
               SELECT 1 FROM acceptance_requirements requirement
               LEFT JOIN acceptance_results result ON result.check_id = requirement.check_id
                 AND result.requirement_id = requirement.requirement_id
               WHERE requirement.check_id = checked.id AND result.outcome IS NOT 'met'
                 AND requirement.requirement_id NOT IN (SELECT value FROM json_each(@advisory))
             )
             AND (checked.version = @commit OR EXISTS (
               SELECT 1 FROM project_versions back
               WHERE back.project_id = @projectId AND back.number = @backTo
                 AND back.check_id = checked.id
             ))`,
        )
        .get({
          checkId: input.checkId,
          ownerId: input.ownerId,
          agentId: input.agentId,
          commit: input.commit,
          projectId: input.projectId,
          backTo: input.backTo,
          advisory: JSON.stringify(ADVISORY_REQUIREMENT_IDS),
        });
      if (!passed) return this.fail("PORT_CONFLICT", "PROJECT_VERSION_NOT_ACCEPTED");
      this.database
        .prepare(
          `INSERT INTO project_versions (
             project_id, number, commit_id, check_id, line_thread_id, title_ref, back_to,
             created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.projectId,
          (before?.number ?? 0) + 1,
          input.commit,
          input.checkId,
          input.lineThreadId,
          input.titleRef,
          input.backTo,
          input.now,
        );
      return latest() ?? this.fail("PORT_CONFLICT", "PROJECT_VERSION_MISSING");
    })();
  }

  private readLine(input: Input<"readLine">): ProjectLineRecord | undefined {
    const row = this.database
      .prepare(
        `SELECT ${lineColumns} FROM project_lines line
         JOIN projects project ON project.id = line.project_id
         WHERE line.owner_id = ? AND line.agent_id = ? AND line.thread_id = ?`,
      )
      .get(input.ownerId, input.agentId, input.threadId) as LineRow | undefined;
    return row && lineRecord(row);
  }

  private readBudget(
    input: Input<"readBudget">,
  ): { readonly capMicros: number; readonly spentMicros: number } | undefined {
    const row = this.database
      .prepare(
        `SELECT line.project_id AS projectId,
           placed.spent_before_micros + placed.budget_micros - CASE
             WHEN EXISTS (
               SELECT 1 FROM acceptance_checks final
               WHERE final.id = 'acceptance:' || line.thread_id
                 AND final.subject_id = line.project_id
             ) THEN 0
             ELSE coalesce((SELECT kept_micros FROM project_final_reserves kept
                            WHERE kept.project_id = line.project_id), 0)
           END AS capMicros
         FROM project_lines line JOIN project_orders placed ON placed.project_id = line.project_id
         WHERE line.owner_id = @ownerId AND line.agent_id = @agentId AND line.thread_id = @threadId
         ORDER BY placed.number DESC LIMIT 1`,
      )
      .get(input) as { readonly projectId: string; readonly capMicros: number } | undefined;
    return (
      row && {
        capMicros: row.capMicros,
        spentMicros: this.spentOn({ ...input, projectId: row.projectId }),
      }
    );
  }

  private spentOn(input: Scope & { readonly projectId: string }): number {
    return this.database
      .prepare(
        `SELECT coalesce(sum(${spentCostMicros("account")}), 0)
         FROM model_budget_accounts account
         JOIN runs run ON run.owner_id = account.owner_id AND run.agent_id = account.agent_id
           AND run.id = coalesce(account.run_id, account.title_run_id)
         WHERE account.owner_id = ? AND account.agent_id = ? AND run.thread_id IN (
             SELECT thread_id FROM project_lines WHERE project_id = ?
             UNION ALL
             SELECT thread_id FROM project_coordinators WHERE project_id = ?
           )
           AND account.parent_kind IN ('run', 'thread-title')`,
      )
      .pluck()
      .get(input.ownerId, input.agentId, input.projectId, input.projectId) as number;
  }

  private resumeLine(input: Input<"resumeLine">): void {
    if (!validTime(input.now)) this.fail("PORT_INVALID_OPERATION", "Project line is invalid");
    this.database
      .prepare(
        `UPDATE subthreads SET status = 'open', updated_at = ?
         WHERE owner_id = ? AND agent_id = ? AND thread_id = ?
           AND status IN ('returned', 'stopped')
           AND (
             EXISTS (SELECT 1 FROM project_lines line WHERE line.thread_id = subthreads.thread_id)
             OR EXISTS (
               SELECT 1 FROM project_coordinators coordinator
               WHERE coordinator.thread_id = subthreads.thread_id
             )
           )`,
      )
      .run(input.now, input.ownerId, input.agentId, input.threadId);
  }

  private toldMoreSince(input: Input<"toldMoreSince">): boolean {
    const found = this.database
      .prepare(
        `SELECT EXISTS (
           SELECT 1 FROM inbox_events waiting
           WHERE waiting.owner_id = @ownerId AND waiting.agent_id = @agentId
             AND waiting.thread_id = @threadId AND waiting.from_owner = 0
             AND waiting.status IN ('queued', 'running') AND waiting.run_id IS NOT @runId
         ) OR EXISTS (
           SELECT 1 FROM runs ended
           JOIN runs later ON later.owner_id = ended.owner_id AND later.agent_id = ended.agent_id
             AND later.thread_id = ended.thread_id
             AND (later.created_at, later.id) > (ended.created_at, ended.id)
           WHERE ended.id = @runId AND ended.owner_id = @ownerId AND ended.agent_id = @agentId
             AND ended.thread_id = @threadId
             AND NOT EXISTS (
               SELECT 1 FROM triggers t
               WHERE t.id = later.trigger_id AND t.source_type = 'user_message'
             )
         ) AS told`,
      )
      .get(input) as { readonly told: number };
    return found.told === 1;
  }

  private listEndedRuns(input: Input<"listEndedRuns">): readonly EndedProjectRun[] {
    const lines = this.database
      .prepare(
        `SELECT line.thread_id AS threadId, r.id AS runId, r.status FROM project_lines line
         JOIN projects project ON project.id = line.project_id AND project.kind = ?
         JOIN runs r ON r.id = (
           SELECT latest.id FROM runs latest
           WHERE latest.owner_id = line.owner_id AND latest.agent_id = line.agent_id
             AND latest.thread_id = line.thread_id
             AND (project.kind <> 'project' OR NOT EXISTS (
               SELECT 1 FROM triggers t
               WHERE t.id = latest.trigger_id AND t.source_type = 'user_message'
             ))
           ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1
         )
         WHERE line.owner_id = ? AND line.agent_id = ?
           AND r.status IN ('completed', 'failed', 'cancelled')
           AND line.reported_run_id IS NOT r.id
         ORDER BY r.updated_at, r.id LIMIT ?`,
      )
      .all(input.kind, input.ownerId, input.agentId, ENDED_RUNS_LIMIT) as Omit<
      EndedProjectRun,
      "failuresInARow" | "brokeInARow" | "modelRefusedAt"
    >[];
    const failures = this.database.prepare(
      `SELECT failed.id AS runId, (
         SELECT rejection.rejected_at FROM model_invocation_identities called
         JOIN model_invocation_rejections rejection
           ON rejection.owner_id = called.owner_id AND rejection.agent_id = called.agent_id
             AND rejection.invocation_id = called.invocation_id
         LEFT JOIN model_unavailability unavailable
           ON unavailable.owner_id = called.owner_id AND unavailable.agent_id = called.agent_id
             AND unavailable.model_ref = called.model_ref
             AND unavailable.http_status = rejection.http_status
         WHERE called.owner_id = failed.owner_id AND called.agent_id = failed.agent_id
           AND called.run_id = failed.id
           AND (rejection.http_status IN (402, 429) OR unavailable.reason = 'quota_exceeded')
           AND NOT EXISTS (
             SELECT 1 FROM model_invocation_identities later
             WHERE later.owner_id = called.owner_id AND later.agent_id = called.agent_id
               AND later.run_id = called.run_id AND later.settled_at > called.settled_at
           )
         ORDER BY rejection.rejected_at DESC LIMIT 1
       ) AS modelRefusedAt
       FROM runs failed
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
      const failed = failures.all(input.ownerId, input.agentId, line.threadId) as {
        runId: string;
        modelRefusedAt: string | null;
      }[];
      return Object.freeze({
        ...line,
        failuresInARow: failed.length,
        brokeInARow: failed.flatMap(({ runId, modelRefusedAt }) =>
          modelRefusedAt === null ? [runId] : [],
        ),
        modelRefusedAt: failed.find(({ runId }) => runId === line.runId)?.modelRefusedAt ?? null,
      });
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
