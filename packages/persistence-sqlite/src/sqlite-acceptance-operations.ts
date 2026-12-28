import {
  ACCEPTANCE_EVIDENCE_KINDS,
  ACCEPTANCE_OUTCOMES,
  ACCEPTANCE_SUBJECT_KINDS,
  type AcceptanceAnswer,
  type AcceptanceCheckRecord,
  type AcceptanceEvidenceRecord,
  type AcceptanceRefusal,
  type AcceptanceResultRecord,
  type AcceptanceStorePort,
  PUBLISHES_NOTHING_REQUIREMENT_ID,
} from "@himawari-agent/application/acceptance";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<Method extends keyof AcceptanceStorePort> = Parameters<AcceptanceStorePort[Method]>[0];

interface CheckRow {
  readonly id: string;
  readonly subjectKind: AcceptanceCheckRecord["subject"]["kind"];
  readonly subjectId: string;
  readonly version: string | null;
  readonly makerRunId: string;
  readonly requirementsRef: string;
  readonly status: AcceptanceCheckRecord["status"];
  readonly startedAt: string;
  readonly endedAt: string | null;
}

const REQUIREMENTS_LIMIT = 10_000;
const EVIDENCE_LIMIT = 20;
const LIST_LIMIT = 100;

const checkColumns = `id, subject_kind AS subjectKind, subject_id AS subjectId, version,
  maker_run_id AS makerRunId, requirements_ref AS requirementsRef, status,
  started_at AS startedAt, ended_at AS endedAt`;

function filled(value: unknown, maximum = 256): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

const refused = (reason: AcceptanceRefusal): AcceptanceAnswer => ({ accepted: false, reason });

export class SqliteAcceptanceOperations {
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
      case "acceptance.begin":
        return this.begin(payload as Input<"begin">);
      case "acceptance.addRun":
        return this.addRun(payload as Input<"addRun">);
      case "acceptance.report":
        return this.report(payload as Input<"report">);
      case "acceptance.finish":
        return this.finish(payload as Input<"finish">);
      case "acceptance.read":
        return this.read(payload as Input<"read">);
      case "acceptance.list":
        return this.list(payload as Input<"list">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown acceptance operation ${operation}`);
    }
  }

  private begin(input: Input<"begin">): AcceptanceCheckRecord {
    const ids = input.requirementIds;
    if (
      !filled(input.id) ||
      !ACCEPTANCE_SUBJECT_KINDS.includes(input.subject.kind) ||
      !filled(input.subject.id) ||
      (input.version !== null && !filled(input.version)) ||
      !filled(input.makerRunId) ||
      !filled(input.requirementsRef) ||
      ids.length === 0 ||
      ids.length > REQUIREMENTS_LIMIT ||
      new Set(ids).size !== ids.length ||
      !ids.every((id) => filled(id, 128)) ||
      !validTime(input.now)
    )
      this.fail("PORT_INVALID_OPERATION", "Acceptance check is invalid");
    this.assertDiskHeadroom();
    return this.database.transaction(() => {
      const existing = this.read(input);
      if (existing) {
        if (
          existing.subject.kind !== input.subject.kind ||
          existing.subject.id !== input.subject.id ||
          existing.version !== input.version ||
          existing.makerRunId !== input.makerRunId
        )
          return this.fail("PORT_CONFLICT", "ACCEPTANCE_CHECK_REUSED");
        return existing;
      }
      this.database
        .prepare(
          `UPDATE acceptance_checks SET status = 'void', ended_at = ?
           WHERE owner_id = ? AND agent_id = ? AND subject_kind = ? AND subject_id = ?
             AND status = 'open' AND id NOT IN (SELECT value FROM json_each(?))`,
        )
        .run(
          input.now,
          input.ownerId,
          input.agentId,
          input.subject.kind,
          input.subject.id,
          JSON.stringify(input.alongside ?? []),
        );
      this.database
        .prepare(
          `INSERT INTO acceptance_checks (
             id, owner_id, agent_id, subject_kind, subject_id, version, maker_run_id,
             requirements_ref, status, started_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
        )
        .run(
          input.id,
          input.ownerId,
          input.agentId,
          input.subject.kind,
          input.subject.id,
          input.version,
          input.makerRunId,
          input.requirementsRef,
          input.now,
        );
      const requirement = this.database.prepare(
        "INSERT INTO acceptance_requirements (check_id, requirement_id, ordinal) VALUES (?, ?, ?)",
      );
      for (const [index, id] of ids.entries()) requirement.run(input.id, id, index + 1);
      return this.known(input);
    })();
  }

  private addRun(input: Input<"addRun">): AcceptanceAnswer {
    if (!filled(input.runId) || !validTime(input.now))
      this.fail("PORT_INVALID_OPERATION", "Acceptance run is invalid");
    return this.database.transaction((): AcceptanceAnswer => {
      const check = this.read(input);
      if (!check) return refused("ACCEPTANCE_CHECK_MISSING");
      if (check.runIds.includes(input.runId)) return { accepted: true, check };
      if (check.status !== "open") return refused("ACCEPTANCE_CHECK_CLOSED");
      if (this.madeBy(check.makerRunId, input.runId)) return refused("ACCEPTANCE_CHECKER_IS_MAKER");
      const added = this.database
        .prepare(
          `INSERT INTO acceptance_runs (run_id, check_id, added_at)
           SELECT id, ?, ? FROM runs WHERE id = ? AND owner_id = ? AND agent_id = ?
           ON CONFLICT (run_id) DO NOTHING`,
        )
        .run(input.id, input.now, input.runId, input.ownerId, input.agentId);
      if (added.changes !== 1) return refused("ACCEPTANCE_RUN_NOT_CHECKER");
      return { accepted: true, check: this.known(input) };
    })();
  }

  private report(input: Input<"report">): AcceptanceAnswer {
    if (
      !filled(input.runId) ||
      !filled(input.requirementId, 128) ||
      !ACCEPTANCE_OUTCOMES.includes(input.outcome) ||
      !filled(input.reasonRef) ||
      input.evidence.length > EVIDENCE_LIMIT ||
      !input.evidence.every(
        (evidence) =>
          ACCEPTANCE_EVIDENCE_KINDS.includes(evidence.kind) &&
          filled(evidence.contentRef) &&
          filled(evidence.toolCallId, 512),
      ) ||
      !validTime(input.now)
    )
      this.fail("PORT_INVALID_OPERATION", "Acceptance result is invalid");
    this.assertDiskHeadroom();
    return this.database.transaction((): AcceptanceAnswer => {
      const check = this.read(input);
      if (!check) return refused("ACCEPTANCE_CHECK_MISSING");
      if (check.status !== "open") return refused("ACCEPTANCE_CHECK_CLOSED");
      if (!check.runIds.includes(input.runId)) return refused("ACCEPTANCE_RUN_NOT_CHECKER");
      if (!check.requirementIds.includes(input.requirementId))
        return refused("ACCEPTANCE_REQUIREMENT_UNKNOWN");
      if (input.outcome !== "unchecked" && input.evidence.length === 0)
        return refused("ACCEPTANCE_EVIDENCE_MISSING");
      const producers = input.evidence.map(({ toolCallId }) => this.producedBy(input, toolCallId));
      if (producers.includes(undefined)) return refused("ACCEPTANCE_EVIDENCE_NOT_FROM_CHECK");
      this.database
        .prepare("DELETE FROM acceptance_results WHERE check_id = ? AND requirement_id = ?")
        .run(input.id, input.requirementId);
      this.database
        .prepare(
          `INSERT INTO acceptance_results (
             check_id, requirement_id, outcome, reason_ref, run_id, recorded_at
           ) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(input.id, input.requirementId, input.outcome, input.reasonRef, input.runId, input.now);
      const evidence = this.database.prepare(
        `INSERT INTO acceptance_evidence (
           check_id, requirement_id, ordinal, kind, content_ref, run_id, tool_call_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const [index, item] of input.evidence.entries())
        evidence.run(
          input.id,
          input.requirementId,
          index + 1,
          item.kind,
          item.contentRef,
          producers[index],
          item.toolCallId,
        );
      return { accepted: true, check: this.known(input) };
    })();
  }

  private finish(input: Input<"finish">): AcceptanceAnswer {
    if (
      (input.version !== null && !filled(input.version)) ||
      !filled(input.unreportedReasonRef) ||
      !validTime(input.now)
    )
      this.fail("PORT_INVALID_OPERATION", "Acceptance ending is invalid");
    return this.database.transaction((): AcceptanceAnswer => {
      const check = this.read(input);
      if (!check) return refused("ACCEPTANCE_CHECK_MISSING");
      if (check.status !== "open") return { accepted: true, check };
      const reported = new Set(check.results.map((result) => result.requirementId));
      const unreported = this.database.prepare(
        `INSERT INTO acceptance_results (
           check_id, requirement_id, outcome, reason_ref, run_id, recorded_at
         ) VALUES (?, ?, 'unchecked', ?, NULL, ?)`,
      );
      for (const id of check.requirementIds)
        if (!reported.has(id)) unreported.run(input.id, id, input.unreportedReasonRef, input.now);
      this.database
        .prepare("UPDATE acceptance_checks SET status = ?, ended_at = ? WHERE id = ?")
        .run(input.version === check.version ? "finished" : "void", input.now, input.id);
      return { accepted: true, check: this.known(input) };
    })();
  }

  private read(input: Input<"read">): AcceptanceCheckRecord | undefined {
    const row = this.database
      .prepare(
        `SELECT ${checkColumns} FROM acceptance_checks
         WHERE owner_id = ? AND agent_id = ? AND id = ?`,
      )
      .get(input.ownerId, input.agentId, input.id) as CheckRow | undefined;
    return row && this.record(row);
  }

  private list(input: Input<"list">): readonly AcceptanceCheckRecord[] {
    const rows = this.database
      .prepare(
        `SELECT ${checkColumns} FROM acceptance_checks
         WHERE owner_id = ? AND agent_id = ? AND subject_kind = ? AND subject_id = ?
         ORDER BY started_at DESC, id DESC LIMIT ?`,
      )
      .all(
        input.ownerId,
        input.agentId,
        input.subject.kind,
        input.subject.id,
        Math.min(LIST_LIMIT, Math.max(1, input.limit)),
      ) as CheckRow[];
    return rows.map((row) => this.record(row));
  }

  private known(input: Input<"read">): AcceptanceCheckRecord {
    return this.read(input) ?? this.fail("PORT_CONFLICT", "ACCEPTANCE_CHECK_MISSING");
  }

  private record(row: CheckRow): AcceptanceCheckRecord {
    const requirementIds = this.database
      .prepare(
        "SELECT requirement_id FROM acceptance_requirements WHERE check_id = ? ORDER BY ordinal",
      )
      .pluck()
      .all(row.id) as string[];
    const runIds = this.database
      .prepare("SELECT run_id FROM acceptance_runs WHERE check_id = ? ORDER BY added_at, run_id")
      .pluck()
      .all(row.id) as string[];
    const evidence = this.database
      .prepare(
        `SELECT requirement_id AS requirementId, kind, content_ref AS contentRef,
           run_id AS runId, tool_call_id AS toolCallId
         FROM acceptance_evidence WHERE check_id = ? ORDER BY requirement_id, ordinal`,
      )
      .all(row.id) as (AcceptanceEvidenceRecord & { readonly requirementId: string })[];
    const results = this.database
      .prepare(
        `SELECT result.requirement_id AS requirementId, outcome, reason_ref AS reasonRef,
           run_id AS runId, recorded_at AS recordedAt
         FROM acceptance_results result
         JOIN acceptance_requirements requirement
           ON requirement.check_id = result.check_id
             AND requirement.requirement_id = result.requirement_id
         WHERE result.check_id = ? ORDER BY requirement.ordinal`,
      )
      .all(row.id) as Omit<AcceptanceResultRecord, "evidence">[];
    return Object.freeze({
      id: row.id,
      subject: { kind: row.subjectKind, id: row.subjectId },
      version: row.version,
      makerRunId: row.makerRunId,
      requirementsRef: row.requirementsRef,
      requirementIds,
      runIds,
      results: results.map((result) => ({
        ...result,
        evidence: evidence
          .filter((item) => item.requirementId === result.requirementId)
          .map(({ requirementId: _, ...item }) => item),
      })),
      status: row.status,
      passed:
        row.status === "finished" &&
        results.length === requirementIds.length &&
        results.every(
          ({ outcome, requirementId }) =>
            outcome === "met" || requirementId === PUBLISHES_NOTHING_REQUIREMENT_ID,
        ),
      startedAt: row.startedAt,
      endedAt: row.endedAt,
    });
  }

  private madeBy(makerRunId: string, runId: string): boolean {
    return (
      this.database
        .prepare(
          `WITH RECURSIVE made (run_id) AS (
             SELECT @makerRunId
             UNION
             SELECT below.id FROM made
             JOIN subthreads opened ON opened.opened_by_run_id = made.run_id
             JOIN runs below ON below.thread_id = opened.thread_id
           )
           SELECT 1 FROM runs checker
           WHERE checker.id = @runId AND (
             checker.id IN (SELECT run_id FROM made)
             OR checker.thread_id = (SELECT thread_id FROM runs WHERE id = @makerRunId)
           )`,
        )
        .get({ makerRunId, runId }) !== undefined
    );
  }

  private producedBy(input: Input<"report">, toolCallId: string): string | undefined {
    return this.database
      .prepare(
        `SELECT observed.run_id FROM tool_call_observations observed
         JOIN acceptance_runs checking
           ON checking.run_id = observed.run_id AND checking.check_id = ?
         WHERE observed.owner_id = ? AND observed.agent_id = ? AND observed.tool_call_id = ?
           AND observed.outcome IN ('succeeded', 'failed')
         ORDER BY observed.run_id = ? DESC, checking.added_at DESC LIMIT 1`,
      )
      .pluck()
      .get(input.id, input.ownerId, input.agentId, toolCallId, input.runId) as string | undefined;
  }
}
