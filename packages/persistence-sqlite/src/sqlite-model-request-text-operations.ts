import type {
  ModelRequestTextEntry,
  ModelRequestTextIndexPort,
  ModelRequestTextScope,
} from "@himawari-agent/application/model-usage";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<K extends keyof ModelRequestTextIndexPort> = Parameters<ModelRequestTextIndexPort[K]>[0];

const DIGEST = /^[0-9a-f]{32}$/u;
const MAXIMUM_BATCH = 2000;

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function filled(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 512;
}

function digests(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAXIMUM_BATCH &&
    value.every((digest) => typeof digest === "string" && DIGEST.test(digest))
  );
}

export class SqliteModelRequestTextOperations {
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
      case "modelRequestTexts.touch":
        return this.touch(payload as Input<"touch">);
      case "modelRequestTexts.record":
        return this.record(payload as Input<"record">);
      case "modelRequestTexts.locate":
        return this.locate(payload as Input<"locate">);
      case "modelRequestTexts.expired":
        return this.expired(payload as Input<"expired">);
      case "modelRequestTexts.forget":
        return this.forget(payload as Input<"forget">);
      default:
        return this.fail(
          "PORT_INVALID_OPERATION",
          `Unknown model request text operation ${operation}`,
        );
    }
  }

  private scoped(input: ModelRequestTextScope): void {
    if (!filled(input?.ownerId) || !filled(input.agentId))
      this.fail("PORT_INVALID_OPERATION", "Model request text scope is invalid");
  }

  private touch(input: Input<"touch">): readonly string[] {
    this.scoped(input);
    if (!validTime(input.seenAt) || !digests(input.digests))
      this.fail("PORT_INVALID_OPERATION", "Model request text touch is invalid");
    const update = this.database.prepare(
      `UPDATE model_request_texts SET last_seen_at = max(last_seen_at, ?)
        WHERE owner_id = ? AND agent_id = ? AND digest = ?`,
    );
    const known: string[] = [];
    this.database.transaction(() => {
      for (const digest of new Set(input.digests))
        if (update.run(input.seenAt, input.ownerId, input.agentId, digest).changes > 0)
          known.push(digest);
    })();
    return known;
  }

  private record(input: Input<"record">): void {
    this.scoped(input);
    if (
      !validTime(input.seenAt) ||
      !Array.isArray(input.entries) ||
      !digests(input.entries.map((entry) => entry?.digest)) ||
      !input.entries.every((entry) => filled(entry.payloadRef))
    )
      this.fail("PORT_INVALID_OPERATION", "Model request text record is invalid");
    this.assertDiskHeadroom();
    const insert = this.database.prepare(
      `INSERT INTO model_request_texts (
         owner_id, agent_id, digest, payload_ref, first_seen_at, last_seen_at
       ) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (owner_id, agent_id, digest)
       DO UPDATE SET last_seen_at = max(last_seen_at, excluded.last_seen_at)`,
    );
    this.database.transaction(() => {
      for (const entry of input.entries)
        insert.run(
          input.ownerId,
          input.agentId,
          entry.digest,
          entry.payloadRef,
          input.seenAt,
          input.seenAt,
        );
    })();
  }

  private locate(input: Input<"locate">): string | null {
    this.scoped(input);
    if (typeof input.digest !== "string" || !DIGEST.test(input.digest))
      this.fail("PORT_INVALID_OPERATION", "Model request text digest is invalid");
    const row = this.database
      .prepare(
        `SELECT payload_ref AS payloadRef FROM model_request_texts
          WHERE owner_id = ? AND agent_id = ? AND digest = ?`,
      )
      .get(input.ownerId, input.agentId, input.digest) as { payloadRef: string } | undefined;
    return row?.payloadRef ?? null;
  }

  private expired(input: Input<"expired">): readonly ModelRequestTextEntry[] {
    this.scoped(input);
    if (
      !validTime(input.before) ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > MAXIMUM_BATCH
    )
      this.fail("PORT_INVALID_OPERATION", "Model request text expiry query is invalid");
    return this.database
      .prepare(
        `SELECT digest, payload_ref AS payloadRef FROM model_request_texts
          WHERE owner_id = ? AND agent_id = ? AND last_seen_at < ?
          ORDER BY last_seen_at LIMIT ?`,
      )
      .all(input.ownerId, input.agentId, input.before, input.limit) as ModelRequestTextEntry[];
  }

  private forget(input: Input<"forget">): void {
    this.scoped(input);
    if (!digests(input.digests))
      this.fail("PORT_INVALID_OPERATION", "Model request text forget is invalid");
    const remove = this.database.prepare(
      "DELETE FROM model_request_texts WHERE owner_id = ? AND agent_id = ? AND digest = ?",
    );
    this.database.transaction(() => {
      for (const digest of input.digests) remove.run(input.ownerId, input.agentId, digest);
    })();
  }
}
