import type {
  ConversationHead,
  ConversationList,
  ConversationListItem,
  PayloadRecord,
  RunArtifactKey,
  RunPayloadArtifact,
  RunPayloadArtifactAuthority,
  RunPayloadArtifactCommitResult,
  RunPayloadArtifactPurpose,
} from "@himawari-agent/application";
import type {
  AgentId,
  OwnerId,
  ProductAuthorityFence,
  RecordedClassification,
  RunId,
} from "@himawari-agent/domain";
import {
  createAuthorityLeaseId,
  createDeploymentId,
  createRunId,
  isDataClassification,
  sameClassification,
  storedClassification,
} from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

interface ArtifactRow {
  readonly ownerId: string;
  readonly agentId: string;
  readonly runId: RunId;
  readonly purpose: RunPayloadArtifactPurpose;
  readonly operationKey: string;
  readonly payloadRef: string;
  readonly contentDigest: string;
  readonly contentType: string;
  readonly dataClassification: RunPayloadArtifact["dataClassification"];
  readonly createdAt: string;
}

interface AuthorityInput {
  readonly product: ProductAuthorityFence;
  readonly leaseId: string;
  readonly leaseFencingToken: number;
}

interface OperationInput {
  readonly ownerId: string;
  readonly agentId: string;
  readonly runId: RunId;
  readonly purpose: RunPayloadArtifactPurpose;
  readonly operationKey: RunArtifactKey;
  readonly authority: AuthorityInput;
  readonly now: string;
}

interface CommitInput extends OperationInput {
  readonly payload: PayloadRecord;
}

export interface SqliteCapabilityInvocationObservationInput {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly invocationId: string;
  readonly authority: RunPayloadArtifactAuthority;
  readonly now: string;
  readonly payload: PayloadRecord;
}

export function capabilityInvocationOutputOperationKey(invocationId: string): RunArtifactKey {
  return `capability-output:${invocationId}` as RunArtifactKey;
}

const RUN_PAYLOAD_ARTIFACT_PURPOSES: readonly RunPayloadArtifactPurpose[] = [
  "runtime_history",
  "trace",
  "context",
  "final_answer",
  "worker_result",
];

const RUN_PAYLOAD_EXECUTION_STATUSES = [
  "accepted",
  "building_context",
  "running",
  "awaiting_approval",
  "reconciling_external_result",
] as const;

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} must be non-empty text`);
  }
  return value;
}

function safeInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`${label} must be a positive safe integer`);
  }
  return value;
}

function dateText(value: unknown, label: string): string {
  const result = text(value, label);
  if (!Number.isFinite(Date.parse(result))) throw new TypeError(`${label} must be an ISO time`);
  return result;
}

function purpose(value: unknown): RunPayloadArtifactPurpose {
  if (
    typeof value !== "string" ||
    !RUN_PAYLOAD_ARTIFACT_PURPOSES.some((candidate) => candidate === value)
  ) {
    throw new TypeError("purpose is not supported");
  }
  return value as RunPayloadArtifactPurpose;
}

function recordedClassification(value: unknown): RecordedClassification {
  if (!isDataClassification(value)) throw new TypeError("payload classification is not supported");
  return value;
}

function classification(value: unknown): RunPayloadArtifact["dataClassification"] {
  return storedClassification(recordedClassification(value));
}

interface ConversationAppend {
  readonly segmentId: string;
  readonly parent?: { readonly segmentId: string; readonly length: number };
  readonly items: readonly { position: number; messageRunId: RunId; operationKey: string }[];
  readonly length: number;
  readonly dataClassification: RunPayloadArtifact["dataClassification"];
  readonly baseRunId?: RunId;
  readonly coveredRunIds: readonly RunId[];
}

function count(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative safe integer`);
  }
  return value;
}

function conversationAppend(input: Record<string, unknown>): ConversationAppend {
  const rawItems = input["items"];
  const rawCovered = input["coveredRunIds"];
  if (!Array.isArray(rawItems) || !Array.isArray(rawCovered))
    throw new TypeError("conversation items and coveredRunIds must be lists");
  const parent =
    input["parent"] === undefined ? undefined : record(input["parent"], "conversation parent");
  return {
    segmentId: text(input["segmentId"], "segmentId"),
    ...(parent
      ? {
          parent: {
            segmentId: text(parent["segmentId"], "parent.segmentId"),
            length: safeInteger(parent["length"], "parent.length"),
          },
        }
      : {}),
    items: rawItems.map((raw, index) => {
      const item = record(raw, `items[${index}]`);
      const operationKey = text(item["operationKey"], `items[${index}].operationKey`);
      if (!operationKey.startsWith("message:"))
        throw new TypeError("conversation items must name message artifacts");
      return {
        position: safeInteger(item["position"], `items[${index}].position`),
        messageRunId: createRunId(text(item["messageRunId"], `items[${index}].messageRunId`)),
        operationKey,
      };
    }),
    length: count(input["length"], "length"),
    dataClassification: classification(input["dataClassification"]),
    ...(input["baseRunId"] === undefined
      ? {}
      : { baseRunId: createRunId(text(input["baseRunId"], "baseRunId")) }),
    coveredRunIds: rawCovered.map((id, index) => createRunId(text(id, `coveredRunIds[${index}]`))),
  };
}

function conversationHead(input: Record<string, unknown>): ConversationHead {
  return {
    runId: createRunId(text(input["runId"], "head.runId")),
    segmentId: text(input["segmentId"], "head.segmentId"),
    length: count(input["length"], "head.length"),
    dataClassification: classification(input["dataClassification"]),
  };
}

export function parseRunPayloadArtifactPayload(value: unknown): PayloadRecord {
  const input = record(value, "payload");
  const storage = input["storage"];
  if (
    storage !== undefined &&
    (!storage ||
      typeof storage !== "object" ||
      Array.isArray(storage) ||
      (storage as { readonly kind?: unknown }).kind !== "inline")
  ) {
    throw new TypeError("Run-owned Payload artifacts require inline protected Payloads");
  }
  const encryption = record(input["encryption"], "payload.encryption");
  const ciphertext = input["ciphertext"];
  if (!(ciphertext instanceof Uint8Array)) throw new TypeError("payload.ciphertext must be bytes");
  return {
    ref: text(input["ref"], "payload.ref"),
    dataClassification: recordedClassification(input["dataClassification"]),
    contentType: text(input["contentType"], "payload.contentType"),
    ciphertext: new Uint8Array(ciphertext),
    encryption: {
      algorithm: text(encryption["algorithm"], "payload.encryption.algorithm"),
      keyRef: text(encryption["keyRef"], "payload.encryption.keyRef"),
      ...(typeof encryption["kekVersion"] === "string"
        ? { kekVersion: encryption["kekVersion"] }
        : {}),
      ...(typeof encryption["dekVersion"] === "string"
        ? { dekVersion: encryption["dekVersion"] }
        : {}),
      ...(typeof encryption["nonce"] === "string" ? { nonce: encryption["nonce"] } : {}),
      ...(typeof encryption["authenticationTag"] === "string"
        ? { authenticationTag: encryption["authenticationTag"] }
        : {}),
      ...(typeof encryption["wrappedDek"] === "string"
        ? { wrappedDek: encryption["wrappedDek"] }
        : {}),
      ...(typeof encryption["wrapNonce"] === "string"
        ? { wrapNonce: encryption["wrapNonce"] }
        : {}),
      ...(typeof encryption["wrapAuthenticationTag"] === "string"
        ? { wrapAuthenticationTag: encryption["wrapAuthenticationTag"] }
        : {}),
      ...(typeof encryption["aadDigest"] === "string"
        ? { aadDigest: encryption["aadDigest"] }
        : {}),
      ...(typeof encryption["ciphertextDigest"] === "string"
        ? { ciphertextDigest: encryption["ciphertextDigest"] }
        : {}),
      ...(typeof encryption["plaintextBytes"] === "number"
        ? { plaintextBytes: encryption["plaintextBytes"] }
        : {}),
    },
    contentDigest: text(input["contentDigest"], "payload.contentDigest"),
    createdAt: dateText(input["createdAt"], "payload.createdAt"),
    ...(storage === undefined ? { storage: { kind: "inline" as const } } : {}),
  };
}

function artifactFromRow(row: ArtifactRow): RunPayloadArtifact {
  return Object.freeze({
    ownerId: row.ownerId as RunPayloadArtifact["ownerId"],
    agentId: row.agentId as RunPayloadArtifact["agentId"],
    runId: row.runId as RunPayloadArtifact["runId"],
    purpose: row.purpose,
    operationKey: row.operationKey as RunArtifactKey,
    payloadRef: row.payloadRef,
    contentDigest: row.contentDigest,
    contentType: row.contentType,
    dataClassification: row.dataClassification,
    createdAt: row.createdAt,
  });
}

export class SqliteRunPayloadArtifactOperations {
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

  execute(
    operation: string,
    value: unknown,
  ):
    | RunPayloadArtifact
    | RunPayloadArtifactCommitResult
    | ConversationHead
    | ConversationList
    | undefined {
    let input: Record<string, unknown>;
    let parsed: OperationInput;
    try {
      input = record(value, "Run Payload artifact operation");
      parsed = this.operationInput(input);
    } catch (error) {
      return this.fail(
        "PORT_INVALID_OPERATION",
        error instanceof Error ? error.message : "Invalid Run Payload artifact operation",
      );
    }
    if (operation === "runPayloadArtifact.lookup") return this.lookup(parsed);
    if (operation === "runPayloadArtifact.appendConversation") {
      let append: ConversationAppend;
      try {
        append = conversationAppend(input);
      } catch (error) {
        return this.fail(
          "PORT_INVALID_OPERATION",
          error instanceof Error ? error.message : "Invalid conversation append",
        );
      }
      return this.appendConversation(parsed, append);
    }
    if (operation === "runPayloadArtifact.conversationHead") return this.conversationHead(parsed);
    if (operation === "runPayloadArtifact.readConversation") {
      let head: ConversationHead;
      try {
        head = conversationHead(record(input["head"], "head"));
      } catch (error) {
        return this.fail(
          "PORT_INVALID_OPERATION",
          error instanceof Error ? error.message : "Invalid conversation read",
        );
      }
      return this.readConversation(parsed, head);
    }
    if (operation === "runPayloadArtifact.commit") {
      let protectedPayload: PayloadRecord;
      try {
        protectedPayload = parseRunPayloadArtifactPayload(input["payload"]);
      } catch (error) {
        return this.fail(
          "PORT_INVALID_OPERATION",
          error instanceof Error ? error.message : "Invalid protected Payload",
        );
      }
      return this.commit({ ...parsed, payload: protectedPayload });
    }
    return this.fail("PORT_INVALID_OPERATION", "Unknown Run Payload artifact operation");
  }

  private operationInput(input: Record<string, unknown>): OperationInput {
    const rawAuthority = record(input["authority"], "authority");
    const rawProduct = record(rawAuthority["product"], "authority.product");
    return {
      ownerId: text(input["ownerId"], "ownerId"),
      agentId: text(input["agentId"], "agentId"),
      runId: createRunId(text(input["runId"], "runId")),
      purpose: purpose(input["purpose"]),
      operationKey: text(input["operationKey"], "operationKey") as RunArtifactKey,
      authority: {
        product: {
          deploymentId: createDeploymentId(
            text(rawProduct["deploymentId"], "authority.product.deploymentId"),
          ),
          authorityEpoch: safeInteger(
            rawProduct["authorityEpoch"],
            "authority.product.authorityEpoch",
          ),
          fencingToken: safeInteger(rawProduct["fencingToken"], "authority.product.fencingToken"),
        },
        leaseId: createAuthorityLeaseId(text(rawAuthority["leaseId"], "authority.leaseId")),
        leaseFencingToken: safeInteger(
          rawAuthority["leaseFencingToken"],
          "authority.leaseFencingToken",
        ),
      },
      now: dateText(input["now"], "now"),
    };
  }

  private appendConversation(input: OperationInput, append: ConversationAppend): ConversationHead {
    this.assertDiskHeadroom();
    return this.database
      .transaction(() => {
        this.assertAuthority(input);
        this.assertRun(input, false);
        const segment = this.database
          .prepare(
            `SELECT run_id AS runId, parent_length AS parentLength,
              (SELECT max(position) FROM conversation_items WHERE segment_id = s.id) AS last
            FROM conversation_segments s WHERE id = ? AND owner_id = ? AND agent_id = ?`,
          )
          .get(append.segmentId, input.ownerId, input.agentId) as
          | { runId: string; parentLength: number; last: number | null }
          | undefined;
        let last: number;
        if (segment) {
          if (segment.runId !== input.runId)
            this.fail("PORT_CONFLICT", "Conversation segment belongs to another Run", {
              runId: input.runId,
            });
          last = segment.last ?? segment.parentLength;
        } else {
          if (append.parent) {
            const parent = this.database
              .prepare(
                `SELECT 1 FROM conversation_segments WHERE id = ? AND owner_id = ? AND agent_id = ?`,
              )
              .get(append.parent.segmentId, input.ownerId, input.agentId);
            if (!parent)
              this.fail("PORT_INVALID_OPERATION", "Conversation parent segment is missing", {
                runId: input.runId,
              });
          }
          this.database
            .prepare(
              `INSERT INTO conversation_segments (
                id, owner_id, agent_id, run_id, parent_segment_id, parent_length, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              append.segmentId,
              input.ownerId,
              input.agentId,
              input.runId,
              append.parent?.segmentId ?? null,
              append.parent?.length ?? 0,
              input.now,
            );
          last = append.parent?.length ?? 0;
        }
        const insert = this.database.prepare(
          `INSERT INTO conversation_items (
            segment_id, position, owner_id, agent_id, message_run_id, operation_key
          ) VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const item of append.items) {
          if (item.position !== last + 1)
            this.fail(
              "PORT_INVALID_OPERATION",
              "Conversation items must follow the last position",
              {
                runId: input.runId,
                expectedPosition: String(last + 1),
                position: String(item.position),
              },
            );
          insert.run(
            append.segmentId,
            item.position,
            input.ownerId,
            input.agentId,
            item.messageRunId,
            item.operationKey,
          );
          last = item.position;
        }
        if (append.length !== last)
          this.fail("PORT_INVALID_OPERATION", "Conversation length does not match its items", {
            runId: input.runId,
          });
        this.database
          .prepare(
            `INSERT INTO conversation_heads (
              owner_id, agent_id, run_id, segment_id, length, classification, base_run_id, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (owner_id, agent_id, run_id) DO UPDATE SET
              segment_id = excluded.segment_id, length = excluded.length,
              classification = excluded.classification, updated_at = excluded.updated_at`,
          )
          .run(
            input.ownerId,
            input.agentId,
            input.runId,
            append.segmentId,
            append.length,
            append.dataClassification,
            append.baseRunId ?? null,
            input.now,
          );
        const cover = this.database.prepare(
          `INSERT OR IGNORE INTO conversation_covered_runs (owner_id, agent_id, run_id, covered_run_id)
          VALUES (?, ?, ?, ?)`,
        );
        for (const covered of append.coveredRunIds)
          cover.run(input.ownerId, input.agentId, input.runId, covered);
        return Object.freeze({
          runId: input.runId,
          segmentId: append.segmentId,
          length: append.length,
          dataClassification: append.dataClassification,
        });
      })
      .immediate();
  }

  private conversationHead(input: OperationInput): ConversationHead | undefined {
    this.assertAuthority(input);
    this.assertRun(input, false);
    return (
      (this.database
        .prepare(
          `SELECT run_id AS runId, segment_id AS segmentId, length, classification AS dataClassification
          FROM conversation_heads WHERE owner_id = ? AND agent_id = ? AND run_id = ?`,
        )
        .get(input.ownerId, input.agentId, input.runId) as ConversationHead | undefined) ??
      undefined
    );
  }

  private readConversation(input: OperationInput, head: ConversationHead): ConversationList {
    this.assertAuthority(input);
    this.assertRun(input, false);
    const items = this.database
      .prepare(
        `WITH RECURSIVE chain(id, parent, parent_length, upto) AS (
          SELECT id, parent_segment_id, parent_length, ? FROM conversation_segments
          WHERE id = ? AND owner_id = ? AND agent_id = ?
          UNION ALL
          SELECT s.id, s.parent_segment_id, s.parent_length, min(c.upto, c.parent_length)
          FROM conversation_segments s JOIN chain c ON s.id = c.parent
        )
        SELECT i.position, i.message_run_id AS messageRunId, i.operation_key AS operationKey,
          a.payload_ref AS payloadRef, a.classification AS dataClassification
        FROM chain c
        JOIN conversation_items i ON i.segment_id = c.id
          AND i.position > c.parent_length AND i.position <= c.upto
        JOIN run_payload_artifacts a ON a.owner_id = i.owner_id AND a.agent_id = i.agent_id
          AND a.run_id = i.message_run_id AND a.purpose = i.purpose AND a.operation_key = i.operation_key
        ORDER BY i.position`,
      )
      .all(head.length, head.segmentId, input.ownerId, input.agentId) as ConversationListItem[];
    if (items.length !== head.length || items.some((item, index) => item.position !== index + 1))
      this.fail("PORT_INVALID_OPERATION", "Conversation record is incomplete", {
        runId: input.runId,
        length: String(head.length),
        found: String(items.length),
      });
    const covered = this.database
      .prepare(
        `WITH RECURSIVE heads(run_id) AS (
          SELECT run_id FROM conversation_heads WHERE owner_id = ? AND agent_id = ? AND run_id = ?
          UNION
          SELECT h.base_run_id FROM conversation_heads h JOIN heads x ON h.run_id = x.run_id
          WHERE h.owner_id = ? AND h.agent_id = ? AND h.base_run_id IS NOT NULL
        )
        SELECT DISTINCT covered_run_id AS runId FROM conversation_covered_runs
        WHERE owner_id = ? AND agent_id = ? AND run_id IN (SELECT run_id FROM heads)
        ORDER BY covered_run_id`,
      )
      .all(
        input.ownerId,
        input.agentId,
        head.runId,
        input.ownerId,
        input.agentId,
        input.ownerId,
        input.agentId,
      ) as { runId: string }[];
    return Object.freeze({
      items: Object.freeze(items.map((item) => Object.freeze({ ...item }))),
      coveredRunIds: Object.freeze(covered.map(({ runId }) => createRunId(runId))),
    });
  }

  private lookup(input: OperationInput): RunPayloadArtifact | undefined {
    this.assertAuthority(input);
    this.assertRun(input, false);
    const row = this.readArtifact(input);
    if (!row) return undefined;
    this.assertArtifactPayload(input, row);
    return artifactFromRow(row);
  }

  private commit(input: CommitInput): RunPayloadArtifactCommitResult {
    const protectedPayload = input.payload;
    this.assertDiskHeadroom();
    return this.database
      .transaction(() => {
        this.assertAuthority(input);
        this.assertRun(input, false);
        const existing = this.readArtifact(input);
        if (existing) {
          this.assertArtifactPayload(input, existing);
          if (!this.sameIdentity(existing, protectedPayload)) {
            return this.fail(
              "PORT_CONFLICT",
              "Run Payload artifact operation identity conflicts with its existing receipt",
              { runId: input.runId, purpose: input.purpose, operationKey: input.operationKey },
            );
          }
          return {
            ref: existing.payloadRef,
            replayed: true,
            artifact: artifactFromRow(existing),
          };
        }

        this.assertRun(input, true);
        this.insertOrValidatePayload(input, protectedPayload);
        return this.insertArtifact(input, protectedPayload);
      })
      .immediate();
  }

  commitInvocationObservationWithinTransaction(
    input: SqliteCapabilityInvocationObservationInput,
  ): RunPayloadArtifactCommitResult {
    if (!this.database.inTransaction) {
      return this.fail(
        "PORT_INVALID_OPERATION",
        "Capability invocation observations require an active SQLite transaction",
      );
    }
    const operationInput: OperationInput = {
      ownerId: input.ownerId,
      agentId: input.agentId,
      runId: input.runId,
      purpose: "worker_result",
      operationKey: capabilityInvocationOutputOperationKey(input.invocationId),
      authority: {
        product: input.authority.product,
        leaseId: input.authority.lease.leaseId,
        leaseFencingToken: input.authority.lease.fencingToken,
      },
      now: input.now,
    };
    this.assertAuthority(operationInput);
    this.assertRun(operationInput, false);
    const existing = this.readArtifact(operationInput);
    if (existing) {
      this.assertArtifactPayload(operationInput, existing);
      if (!this.sameIdentity(existing, input.payload)) {
        return this.fail(
          "PORT_CONFLICT",
          "Capability invocation output identity conflicts with its existing observation",
          { runId: input.runId, invocationId: input.invocationId },
        );
      }
      return {
        ref: existing.payloadRef,
        replayed: true,
        artifact: artifactFromRow(existing),
      };
    }
    this.insertOrValidatePayload(operationInput, input.payload);
    return this.insertArtifact(operationInput, input.payload);
  }

  private insertArtifact(
    input: OperationInput,
    protectedPayload: PayloadRecord,
  ): RunPayloadArtifactCommitResult {
    const artifact = Object.freeze({
      ownerId: input.ownerId as RunPayloadArtifact["ownerId"],
      agentId: input.agentId as RunPayloadArtifact["agentId"],
      runId: input.runId,
      purpose: input.purpose,
      operationKey: input.operationKey,
      payloadRef: protectedPayload.ref,
      contentDigest: protectedPayload.contentDigest,
      contentType: protectedPayload.contentType,
      dataClassification: storedClassification(protectedPayload.dataClassification),
      createdAt: protectedPayload.createdAt,
    });
    this.database
      .prepare(
        `INSERT INTO run_payload_artifacts (
          owner_id, agent_id, run_id, purpose, operation_key, payload_ref,
          content_digest, content_type, classification, created_at, history_sequence
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.ownerId,
        input.agentId,
        input.runId,
        input.purpose,
        input.operationKey,
        protectedPayload.ref,
        protectedPayload.contentDigest,
        protectedPayload.contentType,
        protectedPayload.dataClassification,
        protectedPayload.createdAt,
        input.purpose === "runtime_history" && input.operationKey.startsWith("snapshot:")
          ? (
              this.database
                .prepare(
                  "SELECT COALESCE(MAX(history_sequence), 0) + 1 AS next FROM run_payload_artifacts WHERE owner_id = ? AND agent_id = ? AND run_id = ?",
                )
                .get(input.ownerId, input.agentId, input.runId) as { next: number }
            ).next
          : 0,
      );
    return { ref: protectedPayload.ref, replayed: false, artifact };
  }

  private assertAuthority(input: OperationInput): void {
    const row = this.database
      .prepare(
        `SELECT 1 FROM authority_leases lease
        JOIN deployments deployment ON deployment.id = lease.deployment_id
          AND deployment.owner_id = lease.owner_id AND deployment.agent_id = lease.agent_id
        WHERE lease.id = ? AND lease.owner_id = ? AND lease.agent_id = ?
          AND lease.released_at IS NULL AND lease.expires_at > ?
          AND lease.fencing_token = ? AND deployment.id = ?
          AND deployment.status = 'active'
          AND deployment.authority_epoch = ? AND deployment.fencing_token = ?
          AND lease.authority_epoch = deployment.authority_epoch
          AND lease.fencing_token = deployment.fencing_token`,
      )
      .get(
        input.authority.leaseId,
        input.ownerId,
        input.agentId,
        input.now,
        input.authority.leaseFencingToken,
        input.authority.product.deploymentId,
        input.authority.product.authorityEpoch,
        input.authority.product.fencingToken,
      );
    if (!row) {
      this.fail("PORT_NOT_AUTHORITATIVE", "Run Payload artifact authority is not current", {
        runId: input.runId,
        deploymentId: input.authority.product.deploymentId,
        leaseId: input.authority.leaseId,
      });
    }
  }

  private assertRun(input: OperationInput, forWrite: boolean): void {
    const row = this.database
      .prepare(
        `SELECT status FROM runs
        WHERE id = ? AND owner_id = ? AND agent_id = ?`,
      )
      .get(input.runId, input.ownerId, input.agentId) as { readonly status: string } | undefined;
    if (!row) {
      this.fail("PORT_INVALID_OPERATION", "Run Payload artifact Run is outside the bound scope", {
        runId: input.runId,
      });
    }
    if (
      forWrite &&
      input.purpose !== "trace" &&
      input.purpose !== "runtime_history" &&
      !RUN_PAYLOAD_EXECUTION_STATUSES.some((status) => status === row.status)
    ) {
      this.fail(
        "PORT_INVALID_OPERATION",
        "Only terminal Trace and runtime history artifacts may be written after a Run reaches a terminal status",
        { runId: input.runId, purpose: input.purpose, status: row.status },
      );
    }
  }

  private readArtifact(input: OperationInput): ArtifactRow | undefined {
    return this.database
      .prepare(
        `SELECT owner_id AS ownerId, agent_id AS agentId, run_id AS runId,
          purpose, operation_key AS operationKey, payload_ref AS payloadRef,
          content_digest AS contentDigest, content_type AS contentType,
          classification AS dataClassification, created_at AS createdAt
        FROM run_payload_artifacts
        WHERE owner_id = ? AND agent_id = ? AND run_id = ?
          AND purpose = ? AND operation_key = ?`,
      )
      .get(input.ownerId, input.agentId, input.runId, input.purpose, input.operationKey) as
      | ArtifactRow
      | undefined;
  }

  private assertArtifactPayload(input: OperationInput, artifact: ArtifactRow): void {
    const row = this.database
      .prepare(
        `SELECT 1 FROM payloads WHERE ref = ? AND owner_id = ? AND agent_id = ?
          AND lifecycle_state = 'active'`,
      )
      .get(artifact.payloadRef, input.ownerId, input.agentId);
    if (!row) {
      this.fail("PORT_INVALID_OPERATION", "Run Payload artifact references a missing Payload", {
        runId: input.runId,
        payloadRef: artifact.payloadRef,
      });
    }
  }

  private sameIdentity(artifact: ArtifactRow, protectedPayload: PayloadRecord): boolean {
    return (
      artifact.contentDigest === protectedPayload.contentDigest &&
      artifact.contentType === protectedPayload.contentType &&
      sameClassification(artifact.dataClassification, protectedPayload.dataClassification)
    );
  }

  private insertOrValidatePayload(input: OperationInput, protectedPayload: PayloadRecord): void {
    const existing = this.database
      .prepare(
        `SELECT owner_id AS ownerId, agent_id AS agentId, classification,
          content_digest AS contentDigest, content_type AS contentType,
          lifecycle_state AS lifecycleState
        FROM payloads WHERE ref = ?`,
      )
      .get(protectedPayload.ref) as
      | {
          readonly ownerId: string;
          readonly agentId: string;
          readonly classification: RunPayloadArtifact["dataClassification"];
          readonly contentDigest: string;
          readonly contentType: string | null;
          readonly lifecycleState: string;
        }
      | undefined;
    if (existing) {
      if (
        existing.ownerId !== input.ownerId ||
        existing.agentId !== input.agentId ||
        existing.lifecycleState !== "active" ||
        !this.samePayloadIdentity(existing, protectedPayload)
      ) {
        this.fail("PORT_CONFLICT", "Payload reference conflicts with existing content", {
          payloadRef: protectedPayload.ref,
        });
      }
      return;
    }

    this.database
      .prepare(
        `INSERT INTO payloads (
          ref, owner_id, agent_id, classification, storage_kind, ciphertext,
          ciphertext_path, content_digest, encryption_algorithm, key_ref,
          lifecycle_state, created_at, content_type, encryption_metadata_json
        ) VALUES (?, ?, ?, ?, 'sqlite_blob', ?, NULL, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run(
        protectedPayload.ref,
        input.ownerId,
        input.agentId,
        protectedPayload.dataClassification,
        protectedPayload.ciphertext,
        protectedPayload.contentDigest,
        protectedPayload.encryption.algorithm,
        protectedPayload.encryption.keyRef,
        protectedPayload.createdAt,
        protectedPayload.contentType,
        JSON.stringify(protectedPayload.encryption),
      );
  }

  private samePayloadIdentity(
    existing: {
      readonly classification: RunPayloadArtifact["dataClassification"];
      readonly contentDigest: string;
      readonly contentType: string | null;
    },
    protectedPayload: PayloadRecord,
  ): boolean {
    return (
      existing.contentDigest === protectedPayload.contentDigest &&
      existing.contentType === protectedPayload.contentType &&
      sameClassification(existing.classification, protectedPayload.dataClassification)
    );
  }
}
