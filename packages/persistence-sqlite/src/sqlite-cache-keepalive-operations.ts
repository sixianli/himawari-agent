import {
  CACHE_KEEPALIVE_STOP_REASONS,
  type CacheKeepaliveScope,
  type CacheKeepaliveStart,
  type CacheKeepaliveState,
  type CacheKeepaliveStorePort,
} from "@himawari-agent/application/cache-keepalive";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.ts";
import { parseRunPayloadArtifactPayload } from "./sqlite-run-payload-artifact-operations.ts";

type WarmedInput = Parameters<CacheKeepaliveStorePort["warmed"]>[0];
type StopInput = Parameters<CacheKeepaliveStorePort["stop"]>[0];

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function count(value: unknown, positive = false): value is number {
  return Number.isSafeInteger(value) && (value as number) >= (positive ? 1 : 0);
}

function validStart(input: CacheKeepaliveStart): boolean {
  return (
    [
      input.ownerId,
      input.agentId,
      input.threadId,
      input.modelRef,
      input.provider,
      input.model,
    ].every(text) &&
    count(input.retentionMs, true) &&
    count(input.promptTokens, true) &&
    count(input.rewriteCostMicros) &&
    validTime(input.sentAt) &&
    validTime(input.nextAt)
  );
}

interface Row {
  readonly ownerId: string;
  readonly agentId: string;
  readonly threadId: string;
  readonly modelRef: string;
  readonly provider: string;
  readonly model: string;
  readonly payloadRef: string | null;
  readonly retentionMs: number;
  readonly promptTokens: number;
  readonly sentAt: string;
  readonly nextAt: string;
  readonly rewriteCostMicros: number;
  readonly spentMicros: number;
  readonly warmCount: number;
  readonly stoppedAt: string | null;
  readonly stopReason: CacheKeepaliveState["stopReason"];
}

export class SqliteCacheKeepaliveOperations {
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
      case "cacheKeepalive.remember":
        return this.remember(payload as CacheKeepaliveStart);
      case "cacheKeepalive.active":
        return this.active(payload as CacheKeepaliveScope);
      case "cacheKeepalive.warmed":
        return this.warmed(payload as WarmedInput);
      case "cacheKeepalive.stop":
        return this.stop(payload as StopInput);
      default:
        return this.fail(
          "PORT_INVALID_OPERATION",
          `Unknown cache keepalive operation ${operation}`,
        );
    }
  }

  private remember(input: CacheKeepaliveStart): void {
    if (!validStart(input))
      this.fail("PORT_INVALID_OPERATION", "Cache keepalive state is invalid", {
        threadId: input.threadId,
      });
    const payload = parseRunPayloadArtifactPayload(input.payload);
    this.assertDiskHeadroom();
    this.database
      .transaction(() => {
        const replaced = this.database
          .prepare(
            `SELECT thread_id AS threadId, payload_ref AS payloadRef FROM cache_keepalive_states
              WHERE owner_id = ? AND agent_id = ? AND payload_ref IS NOT NULL`,
          )
          .all(input.ownerId, input.agentId) as Array<{ threadId: string; payloadRef: string }>;
        this.database
          .prepare(
            `UPDATE cache_keepalive_states
                SET payload_ref = NULL, stopped_at = ?, stop_reason = 'superseded'
              WHERE owner_id = ? AND agent_id = ? AND thread_id <> ? AND stopped_at IS NULL`,
          )
          .run(input.sentAt, input.ownerId, input.agentId, input.threadId);
        this.insertPayload(input, payload);
        this.database
          .prepare(
            `INSERT INTO cache_keepalive_states (owner_id, agent_id, thread_id, model_ref, provider,
               model, payload_ref, retention_ms, prompt_tokens, sent_at, next_at,
               rewrite_cost_micros, spent_micros, warm_count, stopped_at, stop_reason)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, NULL)
             ON CONFLICT (owner_id, agent_id, thread_id) DO UPDATE SET
               model_ref = excluded.model_ref, provider = excluded.provider,
               model = excluded.model, payload_ref = excluded.payload_ref,
               retention_ms = excluded.retention_ms, prompt_tokens = excluded.prompt_tokens,
               sent_at = excluded.sent_at, next_at = excluded.next_at,
               rewrite_cost_micros = excluded.rewrite_cost_micros,
               spent_micros = 0, warm_count = 0, stopped_at = NULL, stop_reason = NULL`,
          )
          .run(
            input.ownerId,
            input.agentId,
            input.threadId,
            input.modelRef,
            input.provider,
            input.model,
            payload.ref,
            input.retentionMs,
            input.promptTokens,
            input.sentAt,
            input.nextAt,
            input.rewriteCostMicros,
          );
        for (const { payloadRef } of replaced) this.deletePayload(payloadRef);
      })
      .immediate();
  }

  private active(scope: CacheKeepaliveScope): readonly CacheKeepaliveState[] {
    return this.database
      .prepare(
        `SELECT owner_id AS ownerId, agent_id AS agentId, thread_id AS threadId,
                model_ref AS modelRef, provider, model, payload_ref AS payloadRef,
                retention_ms AS retentionMs, prompt_tokens AS promptTokens, sent_at AS sentAt,
                next_at AS nextAt, rewrite_cost_micros AS rewriteCostMicros,
                spent_micros AS spentMicros, warm_count AS warmCount, stopped_at AS stoppedAt,
                stop_reason AS stopReason
           FROM cache_keepalive_states
          WHERE owner_id = ? AND agent_id = ? AND stopped_at IS NULL
          ORDER BY next_at, thread_id`,
      )
      .all(scope.ownerId, scope.agentId) as Row[];
  }

  private warmed(input: WarmedInput): boolean {
    if (
      ![input.ownerId, input.agentId, input.threadId, input.payloadRef].every(text) ||
      !validTime(input.sentAt) ||
      !validTime(input.nextAt) ||
      !count(input.costMicros)
    )
      this.fail("PORT_INVALID_OPERATION", "Cache keepalive warm-up is invalid", {
        threadId: input.threadId,
      });
    return (
      this.database
        .prepare(
          `UPDATE cache_keepalive_states
              SET sent_at = ?, next_at = ?, spent_micros = spent_micros + ?,
                  warm_count = warm_count + 1
            WHERE owner_id = ? AND agent_id = ? AND thread_id = ? AND payload_ref = ?
              AND stopped_at IS NULL`,
        )
        .run(
          input.sentAt,
          input.nextAt,
          input.costMicros,
          input.ownerId,
          input.agentId,
          input.threadId,
          input.payloadRef,
        ).changes === 1
    );
  }

  private stop(input: StopInput): boolean {
    if (
      ![input.ownerId, input.agentId, input.threadId, input.payloadRef].every(text) ||
      !validTime(input.at) ||
      !(CACHE_KEEPALIVE_STOP_REASONS as readonly string[]).includes(input.reason)
    )
      this.fail("PORT_INVALID_OPERATION", "Cache keepalive stop is invalid", {
        threadId: input.threadId,
      });
    return this.database
      .transaction(() => {
        const stopped =
          this.database
            .prepare(
              `UPDATE cache_keepalive_states
                  SET payload_ref = NULL, stopped_at = ?, stop_reason = ?
                WHERE owner_id = ? AND agent_id = ? AND thread_id = ? AND payload_ref = ?
                  AND stopped_at IS NULL`,
            )
            .run(
              input.at,
              input.reason,
              input.ownerId,
              input.agentId,
              input.threadId,
              input.payloadRef,
            ).changes === 1;
        if (stopped) this.deletePayload(input.payloadRef);
        return stopped;
      })
      .immediate();
  }

  private insertPayload(
    scope: CacheKeepaliveScope,
    payload: ReturnType<typeof parseRunPayloadArtifactPayload>,
  ): void {
    if (this.database.prepare("SELECT 1 FROM payloads WHERE ref = ?").get(payload.ref))
      this.fail("PORT_DUPLICATE", "Cache keepalive payload already exists");
    this.database
      .prepare(
        `INSERT INTO payloads (
          ref, owner_id, agent_id, classification, storage_kind, ciphertext,
          ciphertext_path, content_digest, encryption_algorithm, key_ref,
          lifecycle_state, created_at, content_type, encryption_metadata_json
        ) VALUES (?, ?, ?, ?, 'sqlite_blob', ?, NULL, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run(
        payload.ref,
        scope.ownerId,
        scope.agentId,
        payload.dataClassification,
        payload.ciphertext,
        payload.contentDigest,
        payload.encryption.algorithm,
        payload.encryption.keyRef,
        payload.createdAt,
        payload.contentType,
        JSON.stringify(payload.encryption),
      );
  }

  private deletePayload(ref: string): void {
    if (
      this.database
        .prepare("SELECT 1 FROM cache_keepalive_states WHERE payload_ref = ?")
        .get(ref) === undefined
    )
      this.database.prepare("DELETE FROM payloads WHERE ref = ?").run(ref);
  }
}
