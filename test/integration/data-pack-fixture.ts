import type { PayloadRecord, PhoneCallPapers, PhoneMessage } from "@himawari-agent/application";
import type { OwedContent } from "../../apps/agent-service/src/production-owed.ts";
import {
  encodeSkillFiles,
  type SkillFile,
  skillDigest,
} from "../../apps/agent-service/src/skill-package.ts";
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

export async function seedMail(
  side: Side,
  seed: {
    readonly id: string;
    readonly sender: "site" | "himawari";
    readonly subject: string;
    readonly text: string | null;
    readonly truncated?: boolean;
    readonly receivedAt: string;
    readonly files?: readonly { readonly filename: string; readonly text: string | null }[];
  },
): Promise<void> {
  const address = "agent@siyi.example";
  side.database
    .prepare(
      `INSERT OR IGNORE INTO own_mail_addresses (address, owner_id, agent_id, created_at)
      VALUES (?, ?, ?, ?)`,
    )
    .run(address, side.ownerId, side.agentId, T0);
  const theirs = "shop@shop.example";
  const files = seed.files ?? [];
  await putPayload(
    side,
    seed.id,
    JSON.stringify({
      from: seed.sender === "himawari" ? "Himawari" : "小店",
      fromAddress: seed.sender === "himawari" ? address : theirs,
      to: [seed.sender === "himawari" ? theirs : address],
      cc: [],
      subject: seed.subject,
      text: seed.text,
      truncated: seed.truncated ?? false,
      messageId: null,
      files: files.map(({ filename }) => ({ filename, mimeType: "text/plain", size: 10 })),
    }),
    "private",
    "application/vnd.himawari.own-mail+json",
  );
  side.database
    .prepare(
      `INSERT INTO own_mails (id, owner_id, agent_id, address, sender, conversation, identity,
        content_ref, bytes, received_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 10, ?)`,
    )
    .run(
      seed.id,
      side.ownerId,
      side.agentId,
      address,
      seed.sender,
      seed.id,
      seed.id.padEnd(64, "0"),
      seed.id,
      seed.receivedAt,
    );
  for (const [index, { text }] of files.entries()) {
    const ref = `${seed.id}:file:${index + 1}`;
    await putPayload(side, ref, text ?? "", "private", "application/octet-stream");
    side.database
      .prepare(
        "INSERT INTO own_mail_files (mail_id, position, content_ref, bytes) VALUES (?, ?, ?, 10)",
      )
      .run(seed.id, index + 1, ref);
  }
}

export async function seedLook(
  side: Side,
  id: string,
  keptAt: string | null,
  pictures: readonly string[],
): Promise<void> {
  await putPayload(side, `${id}:drawn`, "drawn", "private", "image/webp");
  side.database
    .prepare(
      `INSERT INTO made_looks (id, owner_id, agent_id, drawn_ref, place_json, made_at, kept_at)
      VALUES (?, ?, ?, ?, '{}', '2026-12-20T00:00:00.000Z', ?)`,
    )
    .run(id, side.ownerId, side.agentId, `${id}:drawn`, keptAt);
  for (const picture of pictures) {
    await putPayload(side, `${id}:${picture}`, `${id} ${picture}`, "private", "image/webp");
    side.database
      .prepare(
        "INSERT INTO made_look_pictures (look_id, picture, digest, content_ref) VALUES (?, ?, ?, ?)",
      )
      .run(id, picture, picture.padEnd(64, "0"), `${id}:${picture}`);
  }
}

export async function seedSkill(
  side: Side,
  name: string,
  versions: readonly (readonly SkillFile[])[],
  enabled = true,
  reasons: readonly string[] = [],
): Promise<void> {
  side.database
    .prepare(
      `INSERT INTO owner_skills (id, owner_id, agent_id, name, enabled, revision, created_at,
        updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(name, side.ownerId, side.agentId, name, enabled ? 1 : 0, T0, T0);
  for (const [index, files] of versions.entries()) {
    const ref = await putPayload(
      side,
      `skill:${name}:${index + 1}`,
      encodeSkillFiles(files),
      "private",
      "application/json",
    );
    const evidence = await putPayload(
      side,
      `skill-evidence:${name}:${index + 1}`,
      JSON.stringify({ reason: reasons[index] ?? "你让存的" }),
      "private",
      "application/json",
    );
    side.database
      .prepare(
        `INSERT INTO owner_skill_versions (skill_id, version, content_ref, digest, source,
          evidence_ref, run_id, tool_call_id, created_at)
        VALUES (?, ?, ?, ?, 'owner_asked', ?, 'run', ?, ?)`,
      )
      .run(name, index + 1, ref, skillDigest(files), evidence, `call-${index}`, T0);
  }
  side.database
    .prepare("UPDATE owner_skills SET current_version = ? WHERE id = ?")
    .run(versions.length, name);
}

export async function seedOwed(
  side: Side,
  id: string,
  status: string,
  content: OwedContent,
  messageIds: readonly string[] = [],
): Promise<void> {
  side.database
    .prepare(
      `INSERT INTO owed_things (id, owner_id, agent_id, status, seen_seq, revision, created_at,
        updated_at) VALUES (?, ?, ?, ?, 0, 1, ?, ?)`,
    )
    .run(id, side.ownerId, side.agentId, status, T0, T0);
  const ref = await putPayload(
    side,
    `owed:${id}`,
    JSON.stringify(content),
    "private",
    "application/json",
  );
  side.database
    .prepare(
      `INSERT INTO owed_changes (owed_id, revision, change_key, run_id, status, content_ref,
        owner_message_id, changed_at) VALUES (?, 1, 'call', 'run', ?, ?, NULL, ?)`,
    )
    .run(id, status, ref, T0);
  for (const messageId of messageIds)
    side.database
      .prepare(
        `INSERT INTO owed_requests (owed_id, message_id, change_key, run_id, recorded_at)
        VALUES (?, ?, 'call', 'run', ?)`,
      )
      .run(id, messageId, T0);
}

export async function seedPhoneCall(
  side: Side,
  seed: {
    readonly id: string;
    readonly papers: PhoneCallPapers | PhoneMessage;
    readonly callAt?: string;
    readonly createdAt: string;
  },
): Promise<void> {
  const ref = `phone-call:${seed.id}`;
  await putPayload(side, ref, JSON.stringify(seed.papers), "private", "application/json");
  side.database
    .prepare(
      `INSERT INTO phone_calls (id, owner_id, agent_id, direction, content_ref, tries,
        tries_allowed, yen_hundredths, held_yen_hundredths, call_at, ended_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 2, ?, 0, ?, ?, ?)`,
    )
    .run(
      seed.id,
      side.ownerId,
      side.agentId,
      "plan" in seed.papers ? "placed" : "received",
      ref,
      "plan" in seed.papers ? seed.papers.tries.length : 1,
      "plan" in seed.papers ? 1056 : 0,
      seed.callAt ?? null,
      seed.callAt ? null : seed.createdAt,
      seed.createdAt,
    );
}

export async function seedProject(
  side: Side,
  name: string,
  lines: readonly {
    readonly threadId: string;
    readonly matter: string;
    readonly checks?: string;
  }[],
  order: {
    readonly goal: string;
    readonly background: string;
    readonly avoid: string;
    readonly requirements: readonly string[];
  },
  versionTitle: string,
): Promise<void> {
  side.database
    .prepare(
      "INSERT INTO projects (id, owner_id, agent_id, name, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run(`project-${name}`, side.ownerId, side.agentId, name, T0);
  for (const { threadId, matter, checks } of lines) {
    side.database
      .prepare(
        `INSERT INTO subthreads (thread_id, owner_id, agent_id, parent_thread_id, matter, open_key,
          opened_by_run_id, brief_ref, classification, status, created_at, updated_at)
        VALUES (?, ?, ?, 'thread-a', ?, ?, 'run', 'brief', 'private', 'returned', ?, ?)`,
      )
      .run(threadId, side.ownerId, side.agentId, matter, threadId, T0, T0);
    side.database
      .prepare(
        `INSERT INTO project_lines (thread_id, project_id, owner_id, agent_id, created_at,
          checks_thread_id)
        VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(threadId, `project-${name}`, side.ownerId, side.agentId, T0, checks ?? null);
  }
  const requirements = order.requirements.map((text, index) => ({ id: `r${index + 1}`, text }));
  await putPayload(
    side,
    `project-order:${lines[0]?.threadId}`,
    JSON.stringify({ title: name, ...order, requirements }),
    "private",
    "application/json",
  );
  side.database
    .prepare(
      `INSERT INTO project_orders (project_id, number, order_key, content_ref, budget_micros,
        spent_before_micros, agreed_at)
      VALUES (?, 1, ?, ?, 1000000, 0, ?)`,
    )
    .run(`project-${name}`, `order-${name}`, `project-order:${lines[0]?.threadId}`, T0);
  await putPayload(
    side,
    `project-version-title:${lines[0]?.threadId}`,
    JSON.stringify(versionTitle),
    "private",
    "application/json",
  );
  side.database
    .prepare(
      `INSERT INTO acceptance_checks (id, owner_id, agent_id, subject_kind, subject_id,
        maker_run_id, requirements_ref, status, started_at, ended_at)
      VALUES ('check', ?, ?, 'project_line', ?, 'run', 'round', 'finished', ?, ?)`,
    )
    .run(side.ownerId, side.agentId, lines[0]?.threadId, T0, T0);
  side.database
    .prepare(
      `INSERT INTO project_versions (project_id, number, commit_id, check_id, line_thread_id,
        title_ref, created_at)
      VALUES (?, 1, 'abcdefa', 'check', ?, ?, ?)`,
    )
    .run(`project-${name}`, lines[0]?.threadId, `project-version-title:${lines[0]?.threadId}`, T0);
}
