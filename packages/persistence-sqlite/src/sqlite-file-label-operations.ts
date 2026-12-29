import {
  FILE_LABEL_QUERY_LIMIT,
  FILE_ROLES,
  type FileLabel,
  type FileLabelStorePort,
  type UnlabeledFile,
} from "@himawari-agent/application/thread-artifacts";
import { storedClassification } from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";
import {
  latestVersion,
  type ThreadArtifactRow,
  threadArtifactColumns,
  threadArtifactFromRow,
} from "./sqlite-thread-artifact-operations.ts";

type Input<Name extends keyof FileLabelStorePort> = Parameters<FileLabelStorePort[Name]>[0];

export class SqliteFileLabelOperations {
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
      case "fileLabel.unlabeled":
        return this.unlabeled(payload as Input<"unlabeled">);
      case "fileLabel.record":
        return this.record(payload as Input<"record">);
      case "fileLabel.labels":
        return this.labels(payload as Input<"labels">);
      default:
        return this.fail("PORT_INVALID_OPERATION", "Unknown file label operation");
    }
  }

  private unlabeled(input: Input<"unlabeled">): readonly UnlabeledFile[] {
    if (
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > FILE_LABEL_QUERY_LIMIT
    )
      return this.fail("PORT_INVALID_OPERATION", "Unlabeled file query is invalid");
    const rows = this.database
      .prepare(
        `SELECT ${threadArtifactColumns}, asked.content_ref AS askedRef,
           asked.classification AS askedClassification
         FROM thread_artifacts a
         JOIN runs run ON run.id = a.run_id AND run.status IN ('completed', 'failed', 'cancelled')
         LEFT JOIN thread_messages asked ON asked.owner_id = a.owner_id AND asked.agent_id = a.agent_id
           AND asked.sequence = (SELECT min(first.sequence) FROM thread_messages first
             WHERE first.owner_id = a.owner_id AND first.agent_id = a.agent_id
               AND first.thread_id = a.thread_id AND first.run_id = a.run_id
               AND first.role = 'owner' AND first.message_status = 'committed')
           AND asked.thread_id = a.thread_id
         WHERE a.owner_id = ? AND a.agent_id = ? AND a.deleted_at IS NULL AND ${latestVersion}
           AND NOT EXISTS (SELECT 1 FROM file_labels known WHERE known.artifact_id = a.id)
         ORDER BY a.created_at DESC, a.run_id, a.id LIMIT ?`,
      )
      .all(input.ownerId, input.agentId, input.limit) as (ThreadArtifactRow & {
      readonly askedRef: string | null;
      readonly askedClassification: string | null;
    })[];
    return rows.map(({ askedRef, askedClassification, ...row }) =>
      Object.freeze({
        artifact: threadArtifactFromRow(row),
        askedRef,
        askedClassification:
          askedClassification === null ? null : storedClassification(askedClassification),
      }),
    );
  }

  private record(input: Input<"record">): void {
    const { label } = input;
    if (
      !FILE_ROLES.includes(label.role) ||
      (label.titleRef !== null && (label.titleRef.length < 1 || label.titleRef.length > 256)) ||
      Number.isNaN(Date.parse(input.now))
    )
      this.fail("PORT_INVALID_OPERATION", "File label is invalid");
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO file_labels (artifact_id, owner_id, agent_id, run_id, title_ref, role, created_at)
         SELECT a.id, a.owner_id, a.agent_id, a.run_id, ?, ?, ? FROM thread_artifacts a
         WHERE a.id = ? AND a.owner_id = ? AND a.agent_id = ?
         ON CONFLICT (artifact_id) DO NOTHING`,
      )
      .run(label.titleRef, label.role, input.now, label.artifactId, input.ownerId, input.agentId);
  }

  private labels(input: Input<"labels">): readonly FileLabel[] {
    if (!Array.isArray(input.artifactIds) || input.artifactIds.length > FILE_LABEL_QUERY_LIMIT)
      return this.fail("PORT_INVALID_OPERATION", "File label query is invalid");
    const read = this.database.prepare(
      `SELECT a.id AS artifactId, label.title_ref AS titleRef, label.role
       FROM thread_artifacts a
       JOIN thread_artifacts judged ON judged.owner_id = a.owner_id AND judged.agent_id = a.agent_id
         AND judged.thread_id = a.thread_id AND judged.path = a.path AND judged.version <= a.version
       JOIN file_labels label ON label.artifact_id = judged.id
       WHERE a.id = ? AND a.owner_id = ? AND a.agent_id = ?
       ORDER BY judged.version DESC LIMIT 1`,
    );
    return [...new Set(input.artifactIds)].flatMap((id) => {
      const row = read.get(id, input.ownerId, input.agentId) as FileLabel | undefined;
      return row ? [Object.freeze({ ...row })] : [];
    });
  }
}
