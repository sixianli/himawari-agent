import {
  type HandedBackArtifact,
  HELD_FILE_CHANGE_STATES,
  type HeldFileChange,
  type HeldFileChangeRegistration,
  type HeldFileChangeState,
  type HeldFileRegistration,
  type MatterFile,
  THREAD_ARTIFACT_KINDS,
  THREAD_ARTIFACT_LIST_LIMIT,
  THREAD_ARTIFACT_ORIGINS,
  THREAD_ARTIFACT_SECTIONS,
  THREAD_ARTIFACT_SOURCES,
  type ThreadArtifact,
  type ThreadArtifactListQuery,
  type ThreadArtifactPage,
  type ThreadArtifactRegistration,
  type ThreadArtifactScope,
  type ThreadArtifactSection,
  type ThreadArtifactSource,
} from "@himawari-agent/application/thread-artifacts";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";
import { matterRounds } from "./sqlite-round-questions.ts";

type LiveVersion = Pick<ThreadArtifact, "path" | "source" | "runId" | "toolCallId"> & {
  readonly beganFile: 0 | 1;
};

const OWNER_SOURCES: ReadonlySet<ThreadArtifactSource> = new Set(["upload", "undo"]);

export const threadArtifactColumns = `a.id, a.thread_id AS threadId, a.run_id AS runId, a.tool_call_id AS toolCallId,
  a.source, a.path, a.kind, a.media_type AS mediaType, a.size_bytes AS sizeBytes, a.sha256,
  a.version, a.copy_ref AS copyRef, a.overlapped, a.created_at AS createdAt, a.deleted_at AS deletedAt,
  a.deleted_run_id AS deletedRunId, a.deleted_tool_call_id AS deletedToolCallId,
  (SELECT count(*) FROM runs run JOIN runs earlier ON earlier.owner_id = run.owner_id
     AND earlier.agent_id = run.agent_id AND earlier.thread_id = run.thread_id
     AND (earlier.created_at < run.created_at OR (earlier.created_at = run.created_at AND earlier.id <= run.id))
   WHERE run.id = a.run_id AND run.owner_id = a.owner_id AND run.agent_id = a.agent_id) AS turn`;
const columns = threadArtifactColumns;
const source = "thread_artifacts a";
export const latestVersion = `a.version = (SELECT max(newest.version) FROM thread_artifacts newest
  WHERE newest.owner_id = a.owner_id AND newest.agent_id = a.agent_id
    AND newest.thread_id = a.thread_id AND newest.path = a.path)`;
const working = `EXISTS (SELECT 1 FROM file_labels label JOIN thread_artifacts labelled ON labelled.id = label.artifact_id
  WHERE label.role = 'working' AND labelled.owner_id = a.owner_id AND labelled.agent_id = a.agent_id
    AND labelled.thread_id = a.thread_id AND labelled.path = a.path
    AND labelled.version = (SELECT max(judged.version) FROM file_labels known
      JOIN thread_artifacts judged ON judged.id = known.artifact_id
      WHERE judged.owner_id = a.owner_id AND judged.agent_id = a.agent_id
        AND judged.thread_id = a.thread_id AND judged.path = a.path AND judged.version <= a.version))`;
const sections: Readonly<Record<ThreadArtifactSection, string>> = Object.freeze({
  finished: `NOT ${working}`,
  photos: `a.kind = 'image' AND NOT ${working}`,
  files: `a.kind != 'image' AND NOT ${working}`,
  working,
});
const heldColumns = `id, thread_id AS threadId, run_id AS runId, tool_call_id AS toolCallId,
  approval_id AS approvalId, path, kind, before_artifact_id AS beforeArtifactId,
  sha256_before AS sha256Before, sha256_after AS sha256After, size_bytes AS sizeBytes,
  proposed_copy_ref AS proposedCopyRef, state, created_at AS createdAt,
  expires_at AS expiresAt, settled_at AS settledAt`;
const SHA256 = /^[0-9a-f]{64}$/;

export type ThreadArtifactRow = Omit<ThreadArtifact, "overlapped"> & {
  readonly overlapped: number;
};

type Row = ThreadArtifactRow;

export function threadArtifactFromRow(row: Row): ThreadArtifact {
  return Object.freeze({ ...row, overlapped: row.overlapped === 1 });
}

function encodeCursor(artifact: ThreadArtifact): string {
  return Buffer.from(JSON.stringify([artifact.createdAt, artifact.id])).toString("base64url");
}

function decodeCursor(cursor: string): readonly [string, string] | null {
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    return Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === "string" &&
      typeof value[1] === "string"
      ? [value[0], value[1]]
      : null;
  } catch {
    return null;
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

export class SqliteThreadArtifactOperations {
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

  readonly operations = {
    "threadArtifact.register": (
      payload: ThreadArtifactScope & { readonly artifact: ThreadArtifactRegistration },
    ) => this.register(payload),
    "threadArtifact.latest": (
      payload: ThreadArtifactScope & { readonly threadId: string; readonly path: string },
    ) => this.latest(payload),
    "threadArtifact.get": (payload: ThreadArtifactScope & { readonly id: string }) =>
      this.get(payload),
    "threadArtifact.versions": (
      payload: ThreadArtifactScope & { readonly threadId: string | null; readonly path: string },
    ) => this.versions(payload),
    "threadArtifact.list": (payload: ThreadArtifactListQuery) => this.list(payload),
    "threadArtifact.handedBack": (
      payload: ThreadArtifactScope & { readonly runIds: readonly string[] },
    ) => this.handedBack(payload),
    "threadArtifact.madeInSameMatter": (
      payload: ThreadArtifactScope & { readonly runId: string },
    ) => this.madeInSameMatter(payload),
    "threadArtifact.markDeleted": (
      payload: ThreadArtifactScope & {
        readonly paths: readonly string[];
        readonly deletedAt: string;
        readonly runId: string;
        readonly toolCallId: string;
      },
    ) => this.markDeleted(payload),
    "threadArtifact.hold": (
      payload: ThreadArtifactScope & { readonly change: HeldFileChangeRegistration },
    ) => this.hold(payload),
    "threadArtifact.held": (
      payload: ThreadArtifactScope &
        ({ readonly approvalId: string } | { readonly ids: readonly string[] }),
    ) => this.held(payload),
    "threadArtifact.deletionCard": (
      payload: ThreadArtifactScope & { readonly runId: string; readonly now: string },
    ) => this.deletionCard(payload),
    "threadArtifact.settleHeld": (
      payload: ThreadArtifactScope & {
        readonly id: string;
        readonly state: Exclude<HeldFileChangeState, "pending">;
        readonly settledAt: string;
      },
    ) => this.settleHeld(payload),
  };

  private register(
    input: ThreadArtifactScope & { readonly artifact: ThreadArtifactRegistration },
  ): { readonly artifact: ThreadArtifact; readonly created: boolean } {
    const artifact = input.artifact;
    if (
      !THREAD_ARTIFACT_SOURCES.includes(artifact.source) ||
      !THREAD_ARTIFACT_KINDS.includes(artifact.kind) ||
      (artifact.sha256 !== null && !/^[0-9a-f]{64}$/.test(artifact.sha256)) ||
      !Number.isSafeInteger(artifact.sizeBytes) ||
      artifact.sizeBytes < 0 ||
      artifact.path.length === 0 ||
      artifact.path.length > 1024
    )
      return this.fail("PORT_INVALID_OPERATION", "Thread artifact registration is invalid");
    this.assertDiskHeadroom();
    return this.database
      .transaction(() => {
        const replayed = this.database
          .prepare(
            `SELECT ${columns} FROM ${source}
             WHERE a.owner_id = ? AND a.agent_id = ? AND a.run_id = ? AND a.tool_call_id = ? AND a.path = ?`,
          )
          .get(input.ownerId, input.agentId, artifact.runId, artifact.toolCallId, artifact.path) as
          | Row
          | undefined;
        if (replayed) return { artifact: threadArtifactFromRow(replayed), created: false };
        const latest = this.latest({
          ownerId: input.ownerId,
          agentId: input.agentId,
          threadId: artifact.threadId,
          path: artifact.path,
        });
        if (
          latest &&
          latest.deletedAt === null &&
          artifact.sha256 !== null &&
          latest.sha256 === artifact.sha256
        )
          return { artifact: latest, created: false };
        const version = (latest?.version ?? 0) + 1;
        this.database
          .prepare(
            `INSERT INTO thread_artifacts (
               id, owner_id, agent_id, thread_id, run_id, tool_call_id, source, path, kind,
               media_type, size_bytes, sha256, version, copy_ref, overlapped, created_at,
               began_file
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            artifact.id,
            input.ownerId,
            input.agentId,
            artifact.threadId,
            artifact.runId,
            artifact.toolCallId,
            artifact.source,
            artifact.path,
            artifact.kind,
            artifact.mediaType,
            artifact.sizeBytes,
            artifact.sha256,
            version,
            artifact.copyRef,
            artifact.overlapped ? 1 : 0,
            artifact.createdAt,
            artifact.beganFile ? 1 : 0,
          );
        const created = this.get({
          ownerId: input.ownerId,
          agentId: input.agentId,
          id: artifact.id,
        });
        if (!created) return this.fail("PORT_INVALID_OPERATION", "Thread artifact was not stored");
        return { artifact: created, created: true };
      })
      .immediate();
  }

  private madeInSameMatter(
    input: ThreadArtifactScope & { readonly runId: string },
  ): readonly MatterFile[] {
    const matter = matterRounds(this.database, [input.runId]).get(input.runId);
    const began = this.database
      .prepare(
        `SELECT min(created_at) FROM runs
         WHERE owner_id = ? AND agent_id = ? AND id IN (SELECT value FROM json_each(?))`,
      )
      .pluck()
      .get(input.ownerId, input.agentId, JSON.stringify([...(matter ?? [])])) as string | null;
    if (!matter || began === null) return [];
    const files = new Map<string, Omit<LiveVersion, "path">[]>();
    for (const { path, ...version } of this.database
      .prepare(
        `SELECT live.path, live.source, live.run_id AS runId, live.tool_call_id AS toolCallId,
                live.began_file AS beganFile
         FROM thread_artifacts live
         WHERE live.owner_id = @ownerId AND live.agent_id = @agentId AND live.deleted_at IS NULL
           AND live.path IN (
             SELECT path FROM thread_artifacts
             WHERE owner_id = @ownerId AND agent_id = @agentId AND deleted_at IS NULL
             GROUP BY path HAVING min(created_at) >= @began
           )
         ORDER BY live.created_at, live.version, live.rowid`,
      )
      .all({ ownerId: input.ownerId, agentId: input.agentId, began }) as LiveVersion[])
      files.set(path, [...(files.get(path) ?? []), version]);
    const written = [...files].filter(
      ([, versions]) =>
        versions[0]?.beganFile === 1 && versions.every(({ source }) => !OWNER_SOURCES.has(source)),
    );
    const makers = matterRounds(
      this.database,
      written.flatMap(([, [first]]) => (first ? [first.runId] : [])),
    );
    return written
      .filter(([, [first]]) =>
        [...((first && makers.get(first.runId)) ?? [])].some((round) => matter.has(round)),
      )
      .map(([path, versions]) => ({
        path,
        writes: versions.map(({ runId, toolCallId }) => ({ runId, toolCallId })),
      }));
  }

  private markDeleted(
    input: ThreadArtifactScope & {
      readonly paths: readonly string[];
      readonly deletedAt: string;
      readonly runId: string;
      readonly toolCallId: string;
    },
  ): number {
    if (input.paths.length === 0) return 0;
    this.assertDiskHeadroom();
    return this.database
      .transaction(() => {
        const update = this.database.prepare(
          `UPDATE thread_artifacts SET deleted_at = ?, deleted_run_id = ?, deleted_tool_call_id = ?
           WHERE owner_id = ? AND agent_id = ? AND path = ? AND deleted_at IS NULL`,
        );
        let changed = 0;
        for (const path of input.paths)
          changed += update.run(
            input.deletedAt,
            input.runId,
            input.toolCallId,
            input.ownerId,
            input.agentId,
            path,
          ).changes;
        return changed;
      })
      .immediate();
  }

  private hold(
    input: ThreadArtifactScope & { readonly change: HeldFileChangeRegistration },
  ): HeldFileRegistration {
    const change = input.change;
    if (
      (change.kind !== "modified" && change.kind !== "deleted") ||
      change.path.length === 0 ||
      change.path.length > 1024 ||
      (change.sha256Before !== null && !SHA256.test(change.sha256Before)) ||
      (change.sha256After !== null && !SHA256.test(change.sha256After)) ||
      (change.sizeBytes !== null &&
        !(Number.isSafeInteger(change.sizeBytes) && change.sizeBytes >= 0)) ||
      (change.kind === "deleted" &&
        (change.sha256After !== null ||
          change.sizeBytes !== null ||
          change.proposedCopyRef !== null)) ||
      !(Date.parse(change.expiresAt) > Date.parse(change.createdAt))
    )
      return this.fail("PORT_INVALID_OPERATION", "Held file change is invalid");
    this.assertDiskHeadroom();
    return this.database
      .transaction(() => {
        const existing = this.heldById(input, change.id);
        if (existing) return { change: existing, created: false, replacedOn: [] };
        const answered = this.database
          .prepare("SELECT 1 FROM approval_requests WHERE id = ? AND status <> 'pending'")
          .get(change.approvalId);
        if (answered) return { change: null, created: false, replacedOn: [] };
        const replacedOn = this.database
          .prepare(
            `SELECT DISTINCT approval_id FROM held_file_changes
             WHERE owner_id = ? AND agent_id = ? AND path = ? AND state = 'pending'`,
          )
          .pluck()
          .all(input.ownerId, input.agentId, change.path) as string[];
        this.database
          .prepare(
            `UPDATE held_file_changes SET state = 'replaced', settled_at = ?
             WHERE owner_id = ? AND agent_id = ? AND path = ? AND state = 'pending'`,
          )
          .run(change.createdAt, input.ownerId, input.agentId, change.path);
        this.database
          .prepare(
            `INSERT INTO held_file_changes (id, owner_id, agent_id, thread_id, run_id, tool_call_id,
               approval_id, path, kind, before_artifact_id, sha256_before, sha256_after, size_bytes,
               proposed_copy_ref, state, created_at, expires_at, settled_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, NULL)`,
          )
          .run(
            change.id,
            input.ownerId,
            input.agentId,
            change.threadId,
            change.runId,
            change.toolCallId,
            change.approvalId,
            change.path,
            change.kind,
            change.beforeArtifactId,
            change.sha256Before,
            change.sha256After,
            change.sizeBytes,
            change.proposedCopyRef,
            change.createdAt,
            change.expiresAt,
          );
        return {
          change: this.heldById(input, change.id),
          created: true,
          replacedOn: replacedOn.filter((approvalId) => approvalId !== change.approvalId),
        };
      })
      .immediate();
  }

  private held(
    input: ThreadArtifactScope &
      ({ readonly approvalId: string } | { readonly ids: readonly string[] }),
  ): readonly HeldFileChange[] {
    const [wanted, key] =
      "ids" in input
        ? ["id IN (SELECT value FROM json_each(?))", JSON.stringify(input.ids)]
        : ["approval_id = ?", input.approvalId];
    return (
      this.database
        .prepare(
          `SELECT ${heldColumns} FROM held_file_changes
           WHERE owner_id = ? AND agent_id = ? AND ${wanted} ORDER BY created_at, rowid`,
        )
        .all(input.ownerId, input.agentId, key) as HeldFileChange[]
    ).map((row) => Object.freeze({ ...row }));
  }

  private deletionCard(
    input: ThreadArtifactScope & { readonly runId: string; readonly now: string },
  ): string | null {
    const waiting = this.database
      .prepare(
        `SELECT DISTINCT held.approval_id AS approvalId, held.run_id AS runId
         FROM held_file_changes held
         JOIN approval_requests card ON card.id = held.approval_id AND card.status = 'pending'
         WHERE held.owner_id = ? AND held.agent_id = ? AND held.state = 'pending'
           AND held.kind = 'deleted' AND held.expires_at > ?
         ORDER BY held.created_at DESC, held.rowid DESC`,
      )
      .all(input.ownerId, input.agentId, input.now) as { approvalId: string; runId: string }[];
    if (waiting.length === 0) return null;
    const rounds = matterRounds(this.database, [input.runId, ...waiting.map(({ runId }) => runId)]);
    const matter = rounds.get(input.runId);
    return (
      waiting.find(({ runId }) =>
        [...(rounds.get(runId) ?? [])].some((round) => matter?.has(round)),
      )?.approvalId ?? null
    );
  }

  private settleHeld(
    input: ThreadArtifactScope & {
      readonly id: string;
      readonly state: Exclude<HeldFileChangeState, "pending">;
      readonly settledAt: string;
    },
  ): HeldFileChange | null {
    if (
      (input.state as HeldFileChangeState) === "pending" ||
      !HELD_FILE_CHANGE_STATES.includes(input.state)
    )
      return this.fail("PORT_INVALID_OPERATION", "Held file change state is invalid");
    this.assertDiskHeadroom();
    return this.database
      .transaction(() => {
        this.database
          .prepare(
            `UPDATE held_file_changes SET state = ?, settled_at = ?
             WHERE owner_id = ? AND agent_id = ? AND id = ? AND state = 'pending'`,
          )
          .run(input.state, input.settledAt, input.ownerId, input.agentId, input.id);
        return this.heldById(input, input.id);
      })
      .immediate();
  }

  private heldById(scope: ThreadArtifactScope, id: string): HeldFileChange | null {
    const row = this.database
      .prepare(
        `SELECT ${heldColumns} FROM held_file_changes WHERE owner_id = ? AND agent_id = ? AND id = ?`,
      )
      .get(scope.ownerId, scope.agentId, id) as HeldFileChange | undefined;
    return row ? Object.freeze({ ...row }) : null;
  }

  private latest(
    input: ThreadArtifactScope & { readonly threadId: string; readonly path: string },
  ): ThreadArtifact | null {
    const row = this.database
      .prepare(
        `SELECT ${columns} FROM ${source}
         WHERE a.owner_id = ? AND a.agent_id = ? AND a.thread_id = ? AND a.path = ?
         ORDER BY a.version DESC LIMIT 1`,
      )
      .get(input.ownerId, input.agentId, input.threadId, input.path) as Row | undefined;
    return row ? threadArtifactFromRow(row) : null;
  }

  private get(input: ThreadArtifactScope & { readonly id: string }): ThreadArtifact | null {
    const row = this.database
      .prepare(
        `SELECT ${columns} FROM ${source} WHERE a.owner_id = ? AND a.agent_id = ? AND a.id = ?`,
      )
      .get(input.ownerId, input.agentId, input.id) as Row | undefined;
    return row ? threadArtifactFromRow(row) : null;
  }

  private versions(
    input: ThreadArtifactScope & { readonly threadId: string | null; readonly path: string },
  ): readonly ThreadArtifact[] {
    return (
      this.database
        .prepare(
          `SELECT ${columns} FROM ${source}
           WHERE a.owner_id = ? AND a.agent_id = ? AND (? IS NULL OR a.thread_id = ?)
             AND a.path = ?
           ORDER BY ${input.threadId === null ? "a.created_at, a.rowid" : "a.version"}`,
        )
        .all(input.ownerId, input.agentId, input.threadId, input.threadId, input.path) as Row[]
    ).map(threadArtifactFromRow);
  }

  private handedBack(
    input: ThreadArtifactScope & { readonly runIds: readonly string[] },
  ): readonly HandedBackArtifact[] {
    const rows = this.database
      .prepare(
        `WITH RECURSIVE result AS (
           SELECT id, run_id, subthread_id, created_at FROM inbox_events
           WHERE owner_id = @ownerId AND agent_id = @agentId AND subthread_id IS NOT NULL
             AND run_id IN (SELECT value FROM json_each(@runIds))
             AND source_ref LIKE 'result:%'
         ), below (event_id, thread_id) AS (
           SELECT id, subthread_id FROM result
           UNION
           SELECT below.event_id, child.thread_id FROM subthreads child
           JOIN below ON child.parent_thread_id = below.thread_id
         )
         SELECT result.run_id AS toRunId, ${columns} FROM result
         JOIN below ON below.event_id = result.id
         JOIN project_lines line ON line.thread_id = below.thread_id
         JOIN projects project ON project.id = line.project_id AND project.kind = 'online'
         JOIN ${source} ON a.thread_id = line.thread_id AND a.created_at <= result.created_at
         WHERE NOT EXISTS (
           SELECT 1 FROM inbox_events before
           WHERE before.owner_id = @ownerId AND before.agent_id = @agentId
             AND before.subthread_id = result.subthread_id AND before.source_ref LIKE 'result:%'
             AND before.id <> result.id
             AND before.created_at >= a.created_at AND before.created_at < result.created_at
         )
         ORDER BY a.created_at, a.id`,
      )
      .all({
        ownerId: input.ownerId,
        agentId: input.agentId,
        runIds: JSON.stringify(input.runIds),
      }) as (Row & { readonly toRunId: string })[];
    return rows.map(({ toRunId, ...row }) => ({ toRunId, artifact: threadArtifactFromRow(row) }));
  }

  private list(input: ThreadArtifactListQuery): ThreadArtifactPage {
    if (
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > THREAD_ARTIFACT_LIST_LIMIT ||
      (input.kind !== null && !THREAD_ARTIFACT_KINDS.includes(input.kind)) ||
      (input.origin != null && !THREAD_ARTIFACT_ORIGINS.includes(input.origin)) ||
      (input.section != null && !THREAD_ARTIFACT_SECTIONS.includes(input.section))
    )
      return this.fail("PORT_INVALID_OPERATION", "Thread artifact list query is invalid");
    const cursor = input.before === null ? null : decodeCursor(input.before);
    if (input.before !== null && cursor === null)
      return this.fail("PORT_INVALID_OPERATION", "Thread artifact cursor is invalid");
    const conditions = ["a.owner_id = ?", "a.agent_id = ?"];
    const parameters: (string | number)[] = [input.ownerId, input.agentId];
    if (input.threadId !== null) {
      conditions.push("a.thread_id = ?");
      parameters.push(input.threadId);
    }
    if (input.kind !== null) {
      conditions.push("a.kind = ?");
      parameters.push(input.kind);
    }
    if (input.origin != null)
      conditions.push(input.origin === "uploaded" ? "a.source = 'upload'" : "a.source != 'upload'");
    if (input.latestOnly === true) conditions.push(latestVersion);
    if (input.section != null) conditions.push(sections[input.section]);
    const search = input.search?.trim();
    if (search) {
      conditions.push("a.path LIKE ? ESCAPE '\\'");
      parameters.push(`%${escapeLike(search)}%`);
    }
    if (cursor) {
      conditions.push("(a.created_at < ? OR (a.created_at = ? AND a.id < ?))");
      parameters.push(cursor[0], cursor[0], cursor[1]);
    }
    const rows = this.database
      .prepare(
        `SELECT ${columns} FROM ${source} WHERE ${conditions.join(" AND ")}
         ORDER BY a.created_at DESC, a.id DESC LIMIT ?`,
      )
      .all(...parameters, input.limit + 1) as Row[];
    const items = rows.slice(0, input.limit).map(threadArtifactFromRow);
    const last = items.at(-1);
    return Object.freeze({
      items,
      nextCursor: rows.length > input.limit && last ? encodeCursor(last) : null,
    });
  }
}
