import type { PayloadProtectorPort } from "@himawari-agent/application";
import type { ExportTextPolicy, openReadOnlyDatabase } from "@himawari-agent/persistence-sqlite";
import { payloadOf } from "./run-trace-export.js";

type Database = ReturnType<typeof openReadOnlyDatabase>;
type Unprotect = Parameters<PayloadProtectorPort["unprotect"]>[0];
type Row = Record<string, unknown>;

export const BROWSER_USE_FILE = "browser-use.json";
const BROWSER_TOOL = "browser";
const MAXIMUM_RUNS = 100;
const MAXIMUM_MESSAGES = 500;

export interface BrowserStep {
  readonly action: string;
  readonly url: string | null;
}

export interface BrowserUse {
  readonly at: string;
  readonly said: string;
  readonly steps: readonly BrowserStep[];
  readonly endedAt: string | null;
}

const LANDED_PAGE = /"page":\{"url":("(?:[^"\\]|\\.)*")/;

const decoder = new TextDecoder("utf-8", { fatal: true });

function object(value: unknown): Row {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
}

function parsed(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function blocks(message: Row): Row[] {
  return Array.isArray(message["content"]) ? message["content"].map(object) : [];
}

function word(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

export function browserStepsOf(messages: readonly unknown[]): Omit<BrowserUse, "at" | "said"> {
  const steps: BrowserStep[] = [];
  let endedAt: string | null = null;
  for (const message of messages.map(object)) {
    if (message["role"] === "assistant")
      for (const block of blocks(message)) {
        if (block["type"] !== "toolCall" || block["name"] !== BROWSER_TOOL) continue;
        const input = object(block["arguments"]);
        steps.push({ action: word(input["action"]) ?? "", url: word(input["url"]) });
      }
    if (message["role"] === "toolResult" && message["toolName"] === BROWSER_TOOL)
      for (const block of blocks(message))
        endedAt = word(parsed(LANDED_PAGE.exec(word(block["text"]) ?? "")?.[1] ?? null)) ?? endedAt;
  }
  return { steps, endedAt };
}

export async function buildBrowserUseExport(options: {
  readonly database: Database;
  readonly scope: {
    readonly ownerId: Unprotect["ownerId"];
    readonly agentId: Unprotect["agentId"];
  };
  readonly protector: PayloadProtectorPort;
  readonly policy: ExportTextPolicy;
  readonly since: string;
}) {
  const { database, scope, protector, policy } = options;
  const since = new Date(options.since);
  if (!Number.isFinite(since.getTime())) throw new Error("BROWSER_USE_SINCE_INVALID");
  const all = (sql: string, ...values: unknown[]): Row[] =>
    database.prepare(sql).all(scope.ownerId, scope.agentId, ...values) as Row[];
  let withheld = 0;
  let unreadable = 0;
  const text = async (ref: unknown): Promise<string | null> => {
    const [row] = all(
      `SELECT ref, classification, content_type, storage_kind, ciphertext, encryption_algorithm,
        key_ref, encryption_metadata_json, content_digest, created_at, lifecycle_state
      FROM payloads WHERE owner_id = ? AND agent_id = ? AND ref = ?`,
      ref,
    );
    const payload = row ? payloadOf(row) : null;
    if (!payload) return null;
    let plain: string;
    try {
      plain = decoder.decode(await protector.unprotect({ ...scope, payload }));
    } catch {
      unreadable += 1;
      return null;
    }
    if (!policy.hasSecret(plain)) return plain;
    withheld += 1;
    return null;
  };
  const uses: BrowserUse[] = [];
  for (const run of all(
    `SELECT r.id, r.created_at FROM runs r WHERE r.owner_id = ? AND r.agent_id = ?
      AND r.created_at >= ? AND EXISTS (SELECT 1 FROM tool_call_observations c
        WHERE c.owner_id = r.owner_id AND c.agent_id = r.agent_id AND c.run_id = r.id AND c.tool = ?)
    ORDER BY r.created_at DESC LIMIT ?`,
    since.toISOString(),
    BROWSER_TOOL,
    MAXIMUM_RUNS,
  )) {
    const [message] = all(
      `SELECT content_ref FROM thread_messages WHERE owner_id = ? AND agent_id = ? AND run_id = ?
        AND role = 'owner' AND internal = 0 ORDER BY sequence LIMIT 1`,
      run["id"],
    );
    const said = message ? await text(message["content_ref"]) : null;
    if (said === null) continue;
    const history: unknown[] = [];
    for (const entry of all(
      `SELECT payload_ref FROM run_payload_artifacts WHERE owner_id = ? AND agent_id = ?
        AND run_id = ? AND purpose = 'runtime_history' ORDER BY history_sequence, created_at`,
      run["id"],
    ))
      history.push(parsed(await text(entry["payload_ref"])));
    uses.push({
      at: String(run["created_at"]),
      said,
      ...browserStepsOf(history),
    });
  }
  const counts = { uses: uses.length, withheld, unreadable };
  let answeredBy: string | null = null;
  for (const event of all(
    `SELECT e.payload_ref FROM trace_events e WHERE e.owner_id = ? AND e.agent_id = ?
      AND e.event_type = 'runtime.message' AND e.payload_ref IS NOT NULL AND EXISTS (
        SELECT 1 FROM thread_messages m WHERE m.owner_id = e.owner_id AND m.agent_id = e.agent_id
          AND m.run_id = e.run_id AND m.role = 'owner' AND m.internal = 0)
    ORDER BY e.occurred_at DESC, e.sequence DESC LIMIT ?`,
    MAXIMUM_MESSAGES,
  )) {
    answeredBy = word(object(parsed(await text(event["payload_ref"])))["servedModel"]);
    if (answeredBy !== null) break;
  }
  return {
    file: new TextEncoder().encode(
      JSON.stringify({ since: since.toISOString(), answeredBy, uses }),
    ),
    counts,
  };
}
