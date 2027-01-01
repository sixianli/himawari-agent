import type { PayloadProtectorPort } from "@himawari-agent/application";
import {
  type ExportTextPolicy,
  type openReadOnlyDatabase,
  payloadOf,
  WITHHELD_PLACEHOLDER,
} from "@himawari-agent/persistence-sqlite";

export { payloadOf };

type Database = ReturnType<typeof openReadOnlyDatabase>;
type Unprotect = Parameters<PayloadProtectorPort["unprotect"]>[0];
type Row = Record<string, unknown>;

export const RUN_TRACE_WINDOW_MS = 3 * 3600 * 1000;
export const RUN_TRACE_MAXIMUM_RUNS = 40;
export const RUN_TRACE_FILE = "run-trace.json";

export type RunTraceChoice = { readonly since: string } | { readonly realJobs: string };

export type RunTraceExportOptions = PayloadTextOptions & RunTraceChoice;

const REAL_JOB_KIND = "real_job";

export interface TracedText {
  readonly text: string | null;
  readonly withheld?: true;
  readonly unavailable?: true;
  readonly unreadable?: { readonly code: string; readonly algorithm: string };
}

const decoder = new TextDecoder("utf-8", { fatal: true });

export function nestedPayloadRef(envelope: string | null): string | null {
  if (envelope === null) return null;
  try {
    const parsed: unknown = JSON.parse(envelope);
    const ref = parsed && typeof parsed === "object" ? (parsed as Row)["payloadRef"] : undefined;
    return typeof ref === "string" && ref.length > 0 ? ref : null;
  } catch {
    return null;
  }
}

export interface PayloadTextOptions {
  readonly database: Database;
  readonly scope: {
    readonly ownerId: Unprotect["ownerId"];
    readonly agentId: Unprotect["agentId"];
  };
  readonly protector: PayloadProtectorPort;
  readonly policy: ExportTextPolicy;
}

export function payloadTextReader(options: PayloadTextOptions) {
  const { database, scope, protector, policy } = options;
  const readPayload = database.prepare(
    `SELECT ref, classification, content_type, storage_kind, ciphertext, encryption_algorithm,
      key_ref, encryption_metadata_json, content_digest, created_at, lifecycle_state
    FROM payloads WHERE ref = ? AND owner_id = ? AND agent_id = ?`,
  );
  let withheld = 0;
  let unreadable = 0;
  const read = async (ref: unknown): Promise<TracedText> => {
    if (typeof ref !== "string") return { text: null, unavailable: true };
    const row = readPayload.get(ref, scope.ownerId, scope.agentId) as Row | undefined;
    const payload = row ? payloadOf(row) : null;
    if (!payload) return { text: null, unavailable: true };
    let plain: string;
    try {
      plain = decoder.decode(
        await protector.unprotect({ ownerId: scope.ownerId, agentId: scope.agentId, payload }),
      );
    } catch (error) {
      unreadable += 1;
      return {
        text: null,
        unreadable: {
          code: String((error as { readonly code?: unknown }).code ?? "UNREADABLE"),
          algorithm: payload.encryption.algorithm,
        },
      };
    }
    if (!policy.hasSecret(plain)) return { text: plain };
    withheld += 1;
    const masked = policy.mask(plain);
    return { text: policy.hasSecret(masked) ? WITHHELD_PLACEHOLDER : masked, withheld: true };
  };
  return { read, counts: () => ({ withheld, unreadable }) };
}

function windowFrom(text: string): { readonly from: string; readonly until: string } {
  const since = new Date(text);
  if (!Number.isFinite(since.getTime())) throw new Error("RUN_TRACE_SINCE_INVALID");
  return {
    from: since.toISOString(),
    until: new Date(since.getTime() + RUN_TRACE_WINDOW_MS).toISOString(),
  };
}

export async function buildRunTraceExport(options: RunTraceExportOptions) {
  const { database, scope, policy } = options;
  const all = (sql: string, ...values: unknown[]): Row[] =>
    database.prepare(sql).all(...values) as Row[];
  const texts = payloadTextReader(options);
  const text = texts.read;
  const chosen = (where: string, ...values: string[]) =>
    all(
      `SELECT id, thread_id, status, created_at, updated_at FROM runs
      WHERE owner_id = ? AND agent_id = ? AND ${where}
      ORDER BY created_at LIMIT ?`,
      scope.ownerId,
      scope.agentId,
      ...values,
      RUN_TRACE_MAXIMUM_RUNS,
    );
  const asked = "realJobs" in options ? { realJobs: options.realJobs } : windowFrom(options.since);
  const runs =
    "realJobs" in asked
      ? chosen(
          `thread_id IN (SELECT thread_id FROM trials
            WHERE owner_id = ? AND agent_id = ? AND kind = ? AND subject_ref = ?)`,
          scope.ownerId,
          scope.agentId,
          REAL_JOB_KIND,
          asked.realJobs,
        )
      : chosen("created_at >= ? AND created_at < ?", asked.from, asked.until);
  const exported = [];
  for (const run of runs) {
    const runId = run["id"];
    const inbox = [];
    for (const event of all(
      `SELECT source_kind, external_content, from_owner, status, outcome, reason_code, summary_ref,
        created_at FROM inbox_events WHERE owner_id = ? AND agent_id = ? AND run_id = ?
      ORDER BY created_at`,
      scope.ownerId,
      scope.agentId,
      runId,
    ))
      inbox.push({
        sourceKind: event["source_kind"],
        externalContent: event["external_content"] === 1,
        fromOwner: event["from_owner"] === 1,
        status: event["status"],
        outcome: event["outcome"],
        reasonCode: event["reason_code"],
        createdAt: event["created_at"],
        summary: await text(event["summary_ref"]),
      });
    const events = [];
    const details: Record<string, TracedText> = {};
    for (const event of all(
      `SELECT sequence, event_type, occurred_at, payload_ref FROM trace_events
      WHERE owner_id = ? AND agent_id = ? AND run_id = ? ORDER BY sequence`,
      scope.ownerId,
      scope.agentId,
      runId,
    )) {
      const payload = event["payload_ref"] === null ? null : await text(event["payload_ref"]);
      const detailRef = nestedPayloadRef(payload?.text ?? null);
      if (detailRef !== null && !(detailRef in details)) details[detailRef] = await text(detailRef);
      events.push({
        sequence: event["sequence"],
        type: event["event_type"],
        occurredAt: event["occurred_at"],
        payload,
        ...(detailRef === null ? {} : { detailRef }),
      });
    }
    const messages = [];
    for (const message of all(
      `SELECT sequence, role, internal, message_status, committed_at, content_ref
      FROM thread_messages WHERE owner_id = ? AND agent_id = ? AND run_id = ? ORDER BY sequence`,
      scope.ownerId,
      scope.agentId,
      runId,
    ))
      messages.push({
        sequence: message["sequence"],
        role: message["role"],
        internal: message["internal"] === 1,
        status: message["message_status"],
        committedAt: message["committed_at"],
        content: await text(message["content_ref"]),
      });
    const history = [];
    for (const entry of all(
      `SELECT history_sequence, payload_ref, created_at FROM run_payload_artifacts
      WHERE owner_id = ? AND agent_id = ? AND run_id = ? AND purpose = 'runtime_history'
      ORDER BY history_sequence, created_at`,
      scope.ownerId,
      scope.agentId,
      runId,
    ))
      history.push({
        sequence: entry["history_sequence"],
        createdAt: entry["created_at"],
        message: await text(entry["payload_ref"]),
      });
    exported.push({
      id: runId,
      threadId: run["thread_id"],
      status: run["status"],
      createdAt: run["created_at"],
      updatedAt: run["updated_at"],
      inbox,
      events,
      details,
      history,
      messages,
      tools: all(
        `SELECT tool_call_id, tool, outcome, duration_ms, occurred_at FROM tool_call_observations
        WHERE owner_id = ? AND agent_id = ? AND run_id = ? ORDER BY occurred_at`,
        scope.ownerId,
        scope.agentId,
        runId,
      ),
      files: all(
        `SELECT tool_call_id, source, path, size_bytes, version, sha256, deleted_at, created_at
        FROM thread_artifacts WHERE owner_id = ? AND agent_id = ? AND run_id = ? ORDER BY created_at`,
        scope.ownerId,
        scope.agentId,
        runId,
      ),
    });
  }
  return {
    file: new TextEncoder().encode(
      JSON.stringify({ ...asked, egressRuleset: policy.rulesetVersion, runs: exported }),
    ),
    counts: { runs: exported.length, ...texts.counts() },
  };
}
