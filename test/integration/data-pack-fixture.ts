import type { PayloadRecord } from "@himawari-agent/application";
import { putPayload, type Side, T0 } from "./data-export-fixture.ts";

export function storedPayloads(side: Side) {
  return {
    get: async (ref: string): Promise<PayloadRecord | undefined> => {
      const row = side.database.prepare("SELECT * FROM payloads WHERE ref = ?").get(ref) as
        | Record<string, string>
        | undefined;
      if (!row) return undefined;
      return {
        ref,
        dataClassification: row["classification"] as PayloadRecord["dataClassification"],
        contentType: row["content_type"] ?? "",
        ciphertext: new Uint8Array(row["ciphertext"] as unknown as Uint8Array),
        encryption: JSON.parse(row["encryption_metadata_json"] ?? "{}"),
        storage: { kind: "inline" },
        contentDigest: row["content_digest"] ?? "",
        createdAt: row["created_at"] ?? "",
      };
    },
  };
}

export async function seedRun(side: Side, runId: string, threadId: string): Promise<void> {
  if (side.database.prepare("SELECT 1 FROM runs WHERE id = ?").get(runId)) return;
  const trigger = await putPayload(side, `payload-trigger-${runId}`, "fixture");
  side.database
    .prepare(
      `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
        source_id, payload_ref, source_proof_ref, occurred_at)
      VALUES (?, ?, ?, ?, ?, 'user_message', 'fixture', ?, 'fixture-proof', ?)`,
    )
    .run(`trigger-${runId}`, side.ownerId, side.agentId, threadId, `trigger-${runId}`, trigger, T0);
  side.database
    .prepare(
      `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
        status, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'session-fixture', ?, 0, 'completed', ?, ?)`,
    )
    .run(runId, side.ownerId, side.agentId, threadId, `trigger-${runId}`, T0, T0);
}

export function seedAction(
  side: Side,
  seed: {
    readonly id: string;
    readonly title: string;
    readonly detail: string;
    readonly reason?: string;
  },
): void {
  side.database
    .prepare(
      `INSERT INTO action_ledger (id, owner_id, agent_id, run_id, tool_call_id, thread_id, tool,
        capability_ref, detail, title, undo, state, basis, created_at, started_at, settled_at,
        reason)
      VALUES (?, ?, ?, 'run', ?, 'thread-a', 'calendar_create', 'capability:calendar', ?, ?, 'none',
        'done', 'approved', ?, ?, ?, ?)`,
    )
    .run(
      seed.id,
      side.ownerId,
      side.agentId,
      `call-${seed.id}`,
      JSON.stringify({ zh: seed.detail, en: seed.detail, ja: seed.detail }),
      seed.title,
      T0,
      T0,
      T0,
      seed.reason ?? null,
    );
}

let sequence = 0;
export async function seedArtifact(
  side: Side,
  seed: {
    readonly path: string;
    readonly copyRef: string | null;
    readonly threadId?: string;
    readonly uploadRef?: string;
    readonly kind?: string;
    readonly mediaType?: string;
    readonly bytes?: number;
    readonly version?: number;
    readonly deleted?: boolean;
    readonly createdAt?: string;
  },
): Promise<void> {
  sequence += 1;
  const threadId = seed.threadId ?? "thread-a";
  const runId = `run-${threadId}`;
  await seedRun(side, runId, threadId);
  side.database
    .prepare(
      `INSERT INTO thread_artifacts (id, owner_id, agent_id, thread_id, run_id, tool_call_id, source,
        path, kind, media_type, size_bytes, version, copy_ref, overlapped, created_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .run(
      `artifact-${sequence}`,
      side.ownerId,
      side.agentId,
      threadId,
      runId,
      seed.uploadRef ? `upload:${seed.uploadRef}` : `call-${sequence}`,
      seed.uploadRef ? "upload" : "write",
      seed.path,
      seed.kind ?? "document",
      seed.mediaType ?? "text/plain",
      seed.bytes ?? 10,
      seed.version ?? 1,
      seed.copyRef,
      seed.createdAt ?? "2026-11-01T00:00:01.500Z",
      seed.deleted ? T0 : null,
    );
}
