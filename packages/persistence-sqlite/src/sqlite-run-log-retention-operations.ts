import type {
  ExpireRunLogsInput,
  ExpireRunLogsResult,
  ExpireThreadEventsInput,
  ExpireThreadEventsResult,
  PurgeLegacyRunArtifactsInput,
  PurgeLegacyRunArtifactsResult,
  RunLogArtifactRule,
  RunLogPurgeRule,
} from "@himawari-agent/application";
import type { ProductAuthorityFence } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

const MAXIMUM_RUNS = 200;
const MAXIMUM_RULES = 500;
const MAXIMUM_THREAD_EVENTS = 1_000;
const PURPOSES = new Set(["trace", "runtime_history", "context", "final_answer", "worker_result"]);

type FenceCheck = (ownerId: string, agentId: string, fence: ProductAuthorityFence) => void;

interface ArtifactRow {
  readonly purpose: string;
  readonly operationKey: string;
  readonly payloadRef: string;
}

function isoTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function filled(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 512;
}

function validRules(value: unknown): value is readonly RunLogArtifactRule[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= MAXIMUM_RULES &&
    value.every(
      (rule: RunLogArtifactRule) =>
        rule !== null &&
        typeof rule === "object" &&
        PURPOSES.has(rule.purpose) &&
        filled(rule.prefix) &&
        typeof rule.expires === "boolean" &&
        typeof rule.keptWhileUndoable === "boolean",
    )
  );
}

const PURGE_WHEN = new Set(["always", "run-ended", "conversation-recorded"]);
const ENDED = new Set(["completed", "failed", "cancelled"]);

function validPurgeRules(value: unknown): value is readonly RunLogPurgeRule[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= MAXIMUM_RULES &&
    value.every(
      (rule: RunLogPurgeRule) =>
        rule !== null &&
        typeof rule === "object" &&
        PURPOSES.has(rule.purpose) &&
        filled(rule.prefix) &&
        PURGE_WHEN.has(rule.when),
    )
  );
}

function ruleFor<Rule extends { readonly purpose: string; readonly prefix: string }>(
  rules: readonly Rule[],
  artifact: ArtifactRow,
): Rule | undefined {
  let found: Rule | undefined;
  for (const rule of rules) {
    if (rule.purpose !== artifact.purpose || !artifact.operationKey.startsWith(rule.prefix))
      continue;
    if (found === undefined || rule.prefix.length > found.prefix.length) found = rule;
  }
  return found;
}

function foreignKeyRefusal(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return (
    code === "SQLITE_CONSTRAINT_FOREIGNKEY" ||
    (code === "SQLITE_CONSTRAINT_TRIGGER" && message === "FOREIGN KEY constraint failed")
  );
}

export class SqliteRunLogRetentionOperations {
  private readonly database: Database.Database;
  private readonly fail: SqliteApplicationFailure;
  private readonly assertFence: FenceCheck;

  constructor(
    database: Database.Database,
    fail: SqliteApplicationFailure,
    assertFence: FenceCheck,
  ) {
    this.database = database;
    this.fail = fail;
    this.assertFence = assertFence;
  }

  execute(operation: string, payload: unknown): unknown {
    if (operation === "runLogRetention.expire") return this.expire(payload as ExpireRunLogsInput);
    if (operation === "runLogRetention.expireThreadEvents")
      return this.expireThreadEvents(payload as ExpireThreadEventsInput);
    if (operation === "runLogRetention.purgeLegacy")
      return this.purgeLegacy(payload as PurgeLegacyRunArtifactsInput);
    return this.fail("PORT_INVALID_OPERATION", `Unknown run log retention operation ${operation}`);
  }

  private expire(input: ExpireRunLogsInput): ExpireRunLogsResult {
    if (
      !filled(input?.ownerId) ||
      !filled(input.agentId) ||
      !isoTime(input.normalEndedBefore) ||
      !isoTime(input.problemEndedBefore) ||
      !isoTime(input.expiredAt) ||
      !Number.isSafeInteger(input.runLimit) ||
      input.runLimit < 1 ||
      input.runLimit > MAXIMUM_RUNS ||
      !validRules(input.rules)
    )
      this.fail("PORT_INVALID_OPERATION", "Run log expiry input is invalid");
    return this.database.transaction(() => {
      this.assertFence(input.ownerId, input.agentId, input.authority);
      const runIds = this.database
        .prepare(
          `SELECT r.id FROM runs r
          WHERE r.owner_id = ? AND r.agent_id = ?
            AND (
              (r.status = 'failed' AND r.updated_at < ?)
              OR (r.status IN ('completed', 'cancelled') AND r.updated_at < ?)
            )
            AND NOT EXISTS (
              SELECT 1 FROM run_log_expiries e
              WHERE e.owner_id = r.owner_id AND e.agent_id = r.agent_id AND e.run_id = r.id
            )
          ORDER BY r.updated_at, r.id
          LIMIT ?`,
        )
        .pluck()
        .all(
          input.ownerId,
          input.agentId,
          input.problemEndedBefore,
          input.normalEndedBefore,
          input.runLimit + 1,
        ) as string[];
      const batch = runIds.slice(0, input.runLimit);
      const totals = {
        runs: 0,
        traceEvents: 0,
        artifacts: 0,
        payloads: 0,
        payloadsStillReferenced: 0,
        unregisteredArtifacts: 0,
      };
      for (const runId of batch) {
        const removed = this.expireRun(input, runId);
        totals.runs += 1;
        totals.traceEvents += removed.traceEvents;
        totals.artifacts += removed.artifacts;
        totals.payloads += removed.payloads;
        totals.payloadsStillReferenced += removed.payloadsStillReferenced;
        totals.unregisteredArtifacts += removed.unregisteredArtifacts;
      }
      return { ...totals, more: runIds.length > input.runLimit };
    })();
  }

  private expireThreadEvents(input: ExpireThreadEventsInput): ExpireThreadEventsResult {
    if (
      !filled(input?.ownerId) ||
      !filled(input.agentId) ||
      !isoTime(input.occurredBefore) ||
      !Number.isSafeInteger(input.eventLimit) ||
      input.eventLimit < 1 ||
      input.eventLimit > MAXIMUM_THREAD_EVENTS
    )
      this.fail("PORT_INVALID_OPERATION", "Thread event expiry input is invalid");
    return this.database.transaction(() => {
      this.assertFence(input.ownerId, input.agentId, input.authority);
      const oldest = this.database
        .prepare(
          `SELECT cursor_sequence AS sequence, occurred_at AS occurredAt
          FROM thread_gateway_events WHERE owner_id = ? AND agent_id = ?
          ORDER BY cursor_sequence LIMIT ?`,
        )
        .all(input.ownerId, input.agentId, input.eventLimit + 1) as {
        readonly sequence: number;
        readonly occurredAt: string;
      }[];
      const removable = oldest.slice(0, -1);
      const firstKept = removable.findIndex(({ occurredAt }) => occurredAt >= input.occurredBefore);
      const last = (firstKept === -1 ? removable : removable.slice(0, firstKept)).at(-1);
      if (last === undefined) return { events: 0, more: false };
      const events = this.database
        .prepare(
          `DELETE FROM thread_gateway_events
          WHERE owner_id = ? AND agent_id = ? AND cursor_sequence <= ?`,
        )
        .run(input.ownerId, input.agentId, last.sequence).changes;
      return { events, more: firstKept === -1 && oldest.length > input.eventLimit };
    })();
  }

  private expireRun(input: ExpireRunLogsInput, runId: string) {
    const scope = [input.ownerId, input.agentId, runId] as const;
    const undoable =
      this.database
        .prepare(
          `SELECT 1 FROM action_ledger
          WHERE owner_id = ? AND agent_id = ? AND run_id = ? AND undo <> 'none' LIMIT 1`,
        )
        .get(...scope) !== undefined;
    const payloadRefs = new Set(
      this.database
        .prepare(
          `SELECT payload_ref FROM trace_events
          WHERE owner_id = ? AND agent_id = ? AND run_id = ? AND payload_ref IS NOT NULL`,
        )
        .pluck()
        .all(...scope) as string[],
    );
    const traceEvents = this.database
      .prepare("DELETE FROM trace_events WHERE owner_id = ? AND agent_id = ? AND run_id = ?")
      .run(...scope).changes;
    const artifacts = this.database
      .prepare(
        `SELECT purpose, operation_key AS operationKey, payload_ref AS payloadRef
        FROM run_payload_artifacts WHERE owner_id = ? AND agent_id = ? AND run_id = ?`,
      )
      .all(...scope) as ArtifactRow[];
    const removeArtifact = this.database.prepare(
      `DELETE FROM run_payload_artifacts
      WHERE owner_id = ? AND agent_id = ? AND run_id = ? AND purpose = ? AND operation_key = ?`,
    );
    let removedArtifacts = 0;
    let unregisteredArtifacts = 0;
    for (const artifact of artifacts) {
      const rule = ruleFor(input.rules, artifact);
      if (rule === undefined) {
        unregisteredArtifacts += 1;
        continue;
      }
      if (!rule.expires || (rule.keptWhileUndoable && undoable)) continue;
      removedArtifacts += removeArtifact.run(
        ...scope,
        artifact.purpose,
        artifact.operationKey,
      ).changes;
      payloadRefs.add(artifact.payloadRef);
    }
    this.database
      .prepare(
        "INSERT INTO run_log_expiries (owner_id, agent_id, run_id, expired_at) VALUES (?, ?, ?, ?)",
      )
      .run(...scope, input.expiredAt);
    const removed = this.removePayloads(input.ownerId, input.agentId, payloadRefs);
    return {
      traceEvents,
      artifacts: removedArtifacts,
      payloads: removed.payloads,
      payloadsStillReferenced: removed.payloadsStillReferenced,
      unregisteredArtifacts,
    };
  }

  private purgeLegacy(input: PurgeLegacyRunArtifactsInput): PurgeLegacyRunArtifactsResult {
    if (
      !filled(input?.ownerId) ||
      !filled(input.agentId) ||
      !(input.afterRunId === null || filled(input.afterRunId)) ||
      !Number.isSafeInteger(input.runLimit) ||
      input.runLimit < 1 ||
      input.runLimit > MAXIMUM_RUNS ||
      !validPurgeRules(input.rules)
    )
      this.fail("PORT_INVALID_OPERATION", "Legacy run artifact purge input is invalid");
    return this.database.transaction(() => {
      this.assertFence(input.ownerId, input.agentId, input.authority);
      const matches = input.rules
        .map(() => "(a.purpose = ? AND substr(a.operation_key, 1, ?) = ?)")
        .join(" OR ");
      const runs = this.database
        .prepare(
          `SELECT r.id, r.status,
            EXISTS (
              SELECT 1 FROM conversation_heads h
              WHERE h.owner_id = r.owner_id AND h.agent_id = r.agent_id AND h.run_id = r.id
            ) AS recorded
          FROM runs r WHERE r.owner_id = ? AND r.agent_id = ? AND r.id > ?
            AND EXISTS (
              SELECT 1 FROM run_payload_artifacts a
              WHERE a.owner_id = r.owner_id AND a.agent_id = r.agent_id AND a.run_id = r.id
                AND (${matches})
            )
          ORDER BY r.id LIMIT ?`,
        )
        .all(
          input.ownerId,
          input.agentId,
          input.afterRunId ?? "",
          ...input.rules.flatMap((rule) => [rule.purpose, rule.prefix.length, rule.prefix]),
          input.runLimit,
        ) as {
        id: string;
        status: string;
        recorded: number;
      }[];
      const removeArtifact = this.database.prepare(
        `DELETE FROM run_payload_artifacts
        WHERE owner_id = ? AND agent_id = ? AND run_id = ? AND purpose = ? AND operation_key = ?`,
      );
      const listArtifacts = this.database.prepare(
        `SELECT purpose, operation_key AS operationKey, payload_ref AS payloadRef
        FROM run_payload_artifacts WHERE owner_id = ? AND agent_id = ? AND run_id = ?`,
      );
      let artifacts = 0;
      const payloadRefs = new Set<string>();
      for (const run of runs) {
        for (const artifact of listArtifacts.all(
          input.ownerId,
          input.agentId,
          run.id,
        ) as ArtifactRow[]) {
          const rule = ruleFor(input.rules, artifact);
          if (
            rule === undefined ||
            (rule.when === "run-ended" && !ENDED.has(run.status)) ||
            (rule.when === "conversation-recorded" && run.recorded !== 1)
          )
            continue;
          artifacts += removeArtifact.run(
            input.ownerId,
            input.agentId,
            run.id,
            artifact.purpose,
            artifact.operationKey,
          ).changes;
          payloadRefs.add(artifact.payloadRef);
        }
      }
      const removed = this.removePayloads(input.ownerId, input.agentId, payloadRefs);
      return {
        runs: runs.length,
        artifacts,
        ...removed,
        nextRunId: runs.length === input.runLimit ? (runs.at(-1)?.id ?? null) : null,
      };
    })();
  }

  private removePayloads(ownerId: string, agentId: string, refs: ReadonlySet<string>) {
    const removePayload = this.database.prepare(
      `DELETE FROM payloads
      WHERE ref = ? AND owner_id = ? AND agent_id = ? AND storage_kind = 'sqlite_blob'`,
    );
    let payloads = 0;
    let payloadsStillReferenced = 0;
    for (const ref of refs) {
      try {
        payloads += removePayload.run(ref, ownerId, agentId).changes;
      } catch (error) {
        if (!foreignKeyRefusal(error)) throw error;
        payloadsStillReferenced += 1;
      }
    }
    return { payloads, payloadsStillReferenced };
  }
}
