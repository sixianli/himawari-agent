import type {
  ExternalMemoryProposalBatch,
  ExternalMemoryProposalItem,
  ExternalMemoryProposalRecord,
  ExternalMemoryProposalSaved,
  ExternalMemoryProposalStorePort,
  ExternalMemoryProposalSubmission,
  ExternalMemoryProposalSubmitResult,
  ExternalMemoryProposalWaiting,
} from "@himawari-agent/application";
import {
  classificationRank,
  isStoredClassification,
  type MemoryId,
  storedClassification,
} from "@himawari-agent/domain";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<Operation extends keyof ExternalMemoryProposalStorePort> = Parameters<
  ExternalMemoryProposalStorePort[Operation]
>[0];
type Scope = Input<"listWaiting">;

interface Row {
  readonly id: string;
  readonly ownerId: ExternalMemoryProposalRecord["ownerId"];
  readonly agentId: ExternalMemoryProposalRecord["agentId"];
  readonly subjectRef: string;
  readonly client: string;
  readonly sourceKey: string | null;
  readonly textSha256: string;
  readonly normalization: string;
  readonly contentRef: string | null;
  readonly category: ExternalMemoryProposalRecord["category"];
  readonly dataClassification: string;
  readonly status: ExternalMemoryProposalRecord["status"];
  readonly receivedAt: string;
  readonly decidedAt: string | null;
  readonly batchId: string | null;
  readonly memoryId: MemoryId | null;
  readonly supersededBy: string | null;
}

const columns = `id, owner_id AS ownerId, agent_id AS agentId, subject_ref AS subjectRef,
  client, source_key AS sourceKey, text_sha256 AS textSha256, normalization,
  content_ref AS contentRef, category, classification AS dataClassification, status,
  received_at AS receivedAt, decided_at AS decidedAt, batch_id AS batchId,
  memory_id AS memoryId, superseded_by AS supersededBy`;
const select = `SELECT ${columns} FROM external_memory_proposals`;
const selectItem = `SELECT ${columns}, rowid AS position FROM external_memory_proposals`;

const savedFrom = `FROM external_memory_proposals p
  JOIN memory_records m ON m.id = p.memory_id
  WHERE p.owner_id = ? AND p.agent_id = ? AND p.status = 'committed' AND p.batch_id IS NOT NULL
    AND p.memory_id = 'memory:mcp:' || p.id || ':' || p.batch_id
    AND m.status IN ('active', 'archived') AND m.superseded_by IS NULL`;

const DIGEST = /^[0-9a-f]{64}$/u;

function valid(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

const PROPOSAL_ID_MAXIMUM = 40;

const EXTERNAL_PROPOSAL_PENDING_MAXIMUM = 1000;

const EXTERNAL_PROPOSAL_HELD_TEXT_MAXIMUM = 5000;

export const EXTERNAL_PROPOSAL_STORE_CATEGORIES = [
  "identity",
  "preference",
  "relationship",
  "goal",
  "project",
  "health",
  "finance",
  "event",
  "other",
] as const;

const CATEGORIES: ReadonlySet<string> = new Set(EXTERNAL_PROPOSAL_STORE_CATEGORIES);

function within(value: string, maximum: number): boolean {
  const length = [...value].length;
  return length >= 1 && length <= maximum;
}

function record(row: Row): ExternalMemoryProposalRecord {
  const dataClassification = storedClassification(row.dataClassification);
  if (dataClassification === "restricted")
    throw new TypeError("EXTERNAL_MEMORY_PROPOSAL_CLASSIFICATION_UNKNOWN");
  return Object.freeze({ ...row, dataClassification });
}

type ItemRow = Row & { readonly position: number };

function item(row: ItemRow): ExternalMemoryProposalItem {
  return Object.freeze({ ...record(row), position: row.position });
}

export class SqliteExternalMemoryProposalOperations {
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
      case "externalMemoryProposal.submit":
        return this.submit(payload as Input<"submit">);
      case "externalMemoryProposal.read":
        return this.read(payload as Input<"read">);
      case "externalMemoryProposal.readMany":
        return this.readMany(payload as Input<"readMany">);
      case "externalMemoryProposal.listWaiting":
        return this.listWaiting(payload as Input<"listWaiting">);
      case "externalMemoryProposal.listPending":
        return this.listPending(payload as Input<"listPending">);
      case "externalMemoryProposal.decide":
        return this.decide(payload as Input<"decide">);
      case "externalMemoryProposal.listBatch":
        return this.listBatch(payload as Input<"listBatch">);
      case "externalMemoryProposal.listBatches":
        return this.listBatches(payload as Input<"listBatches">);
      case "externalMemoryProposal.countSaved":
        return this.countSaved(payload as Input<"countSaved">);
      case "externalMemoryProposal.listSaved":
        return this.listSaved(payload as Input<"listSaved">);
      case "externalMemoryProposal.undoBatch":
        return this.undoBatch(payload as Input<"undoBatch">);
      case "externalMemoryProposal.dropDiscardedText":
        return this.dropDiscardedText(payload as Input<"dropDiscardedText">);
      default:
        return this.fail(
          "PORT_INVALID_OPERATION",
          `Unknown external Memory proposal operation ${operation}`,
        );
    }
  }

  private submit(input: ExternalMemoryProposalSubmission): ExternalMemoryProposalSubmitResult {
    this.assertDiskHeadroom();
    if (
      !DIGEST.test(input.textSha256) ||
      !valid(input.receivedAt) ||
      input.contentRef === null ||
      input.id.length < 1 ||
      input.id.length > PROPOSAL_ID_MAXIMUM ||
      !within(input.subjectRef, 128) ||
      !within(input.client, 64) ||
      !within(input.normalization, 64) ||
      (input.sourceKey !== null && !within(input.sourceKey, 200)) ||
      !CATEGORIES.has(input.category) ||
      !isStoredClassification(input.dataClassification) ||
      classificationRank(input.dataClassification) > 0
    )
      this.fail("PORT_INVALID_OPERATION", "External Memory proposal is invalid");
    const seen =
      this.database
        .prepare(
          `SELECT 1 FROM external_memory_proposals
          WHERE owner_id = ? AND agent_id = ? AND text_sha256 = ? AND status <> 'superseded'`,
        )
        .get(input.ownerId, input.agentId, input.textSha256) !== undefined;
    const held = this.database
      .prepare(
        `SELECT SUM(status = 'pending') AS pending, COUNT(*) AS held
        FROM external_memory_proposals
        WHERE owner_id = ? AND agent_id = ? AND status <> 'committed' AND content_ref IS NOT NULL`,
      )
      .get(input.ownerId, input.agentId) as { pending: number | null; held: number };
    if (
      !seen &&
      ((held.pending ?? 0) >= EXTERNAL_PROPOSAL_PENDING_MAXIMUM ||
        held.held >= EXTERNAL_PROPOSAL_HELD_TEXT_MAXIMUM)
    ) {
      if (!this.contentInUse(input.contentRef)) this.dropPayload(input.contentRef, input);
      this.fail("PORT_CONFLICT", "EXTERNAL_MEMORY_PROPOSAL_PENDING_FULL");
    }
    return this.database.transaction((): ExternalMemoryProposalSubmitResult => {
      const existing = this.database
        .prepare(
          `${select} WHERE owner_id = ? AND agent_id = ? AND text_sha256 = ?
            AND status <> 'superseded'`,
        )
        .get(input.ownerId, input.agentId, input.textSha256) as Row | undefined;
      const hold = (target: string): void => {
        this.database
          .prepare(
            `INSERT INTO external_memory_proposal_unkeyed (proposal_id, client) VALUES (?, ?)
            ON CONFLICT (proposal_id, client) DO NOTHING`,
          )
          .run(target, input.client);
      };
      const claim = (target: string): string[] => {
        if (input.sourceKey === null) return [];
        const previous = this.database
          .prepare(
            `SELECT proposal_id FROM external_memory_proposal_keys
            WHERE owner_id = ? AND agent_id = ? AND client = ? AND source_key = ?`,
          )
          .pluck()
          .get(input.ownerId, input.agentId, input.client, input.sourceKey) as string | undefined;
        this.database
          .prepare(
            `INSERT INTO external_memory_proposal_keys (
              owner_id, agent_id, client, source_key, proposal_id
            ) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (owner_id, agent_id, client, source_key)
            DO UPDATE SET proposal_id = excluded.proposal_id`,
          )
          .run(input.ownerId, input.agentId, input.client, input.sourceKey, target);
        const candidates = previous === undefined ? [] : [previous];
        const retire = this.database.prepare(
          `UPDATE external_memory_proposals SET status = 'superseded', decided_at = ?,
            superseded_by = ?
          WHERE id = ? AND owner_id = ? AND agent_id = ? AND status = 'pending'
            AND NOT EXISTS (SELECT 1 FROM external_memory_proposal_keys WHERE proposal_id = ?)
            AND NOT EXISTS (
              SELECT 1 FROM external_memory_proposal_unkeyed WHERE proposal_id = ? AND client <> ?
            )`,
        );
        return candidates.filter(
          (id) =>
            retire.run(
              input.receivedAt,
              target,
              id,
              input.ownerId,
              input.agentId,
              id,
              id,
              input.client,
            ).changes === 1,
        );
      };
      if (existing) {
        const known = record(existing);
        const replaced = claim(known.id);
        if (known.status === "pending" && input.sourceKey === null) hold(known.id);
        if (known.status === "pending") {
          if (known.sourceKey === null && input.sourceKey !== null && known.client === input.client)
            this.database
              .prepare(
                `UPDATE external_memory_proposals SET source_key = ?
                WHERE id = ? AND owner_id = ? AND agent_id = ?`,
              )
              .run(input.sourceKey, known.id, input.ownerId, input.agentId);
        }
        const keyed =
          known.status === "pending" &&
          known.sourceKey === null &&
          input.sourceKey !== null &&
          known.client === input.client
            ? { ...known, sourceKey: input.sourceKey }
            : known;
        if (
          input.contentRef !== null &&
          known.contentRef !== input.contentRef &&
          !this.contentInUse(input.contentRef)
        )
          this.dropPayload(input.contentRef, input);
        return {
          proposal: keyed,
          created: false,
          superseded: replaced,
        };
      }
      this.database
        .prepare(
          `INSERT INTO external_memory_proposals (
            id, owner_id, agent_id, subject_ref, client, source_key, text_sha256, normalization,
            content_ref, category, classification, status, received_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
        )
        .run(
          input.id,
          input.ownerId,
          input.agentId,
          input.subjectRef,
          input.client,
          input.sourceKey,
          input.textSha256,
          input.normalization,
          input.contentRef,
          input.category,
          input.dataClassification,
          input.receivedAt,
        );
      if (input.sourceKey === null) hold(input.id);
      const replaced = claim(input.id);
      const created = this.read({ ownerId: input.ownerId, agentId: input.agentId, id: input.id });
      if (!created) return this.fail("PORT_NOT_FOUND", "External Memory proposal not found");
      return { proposal: created, created: true, superseded: replaced };
    })();
  }

  private read(input: Input<"read">): ExternalMemoryProposalRecord | undefined {
    const row = this.database
      .prepare(`${select} WHERE id = ? AND owner_id = ? AND agent_id = ?`)
      .get(input.id, input.ownerId, input.agentId) as Row | undefined;
    return row ? record(row) : undefined;
  }

  private readMany(input: Input<"readMany">): readonly ExternalMemoryProposalRecord[] {
    const read = this.database.prepare(`${select} WHERE id = ? AND owner_id = ? AND agent_id = ?`);
    return [...new Set(input.ids)].flatMap((id) => {
      const row = read.get(id, input.ownerId, input.agentId) as Row | undefined;
      return row ? [record(row)] : [];
    });
  }

  private listWaiting(input: Scope): readonly ExternalMemoryProposalWaiting[] {
    return this.database
      .prepare(
        `SELECT subject_ref AS subjectRef, client, COUNT(*) AS total, MAX(rowid) AS through,
          MAX(received_at) AS receivedAt
        FROM external_memory_proposals
        WHERE owner_id = ? AND agent_id = ? AND status = 'pending'
        GROUP BY subject_ref ORDER BY MIN(received_at), subject_ref`,
      )
      .all(input.ownerId, input.agentId) as ExternalMemoryProposalWaiting[];
  }

  private listPending(input: Input<"listPending">): {
    items: readonly ExternalMemoryProposalItem[];
    total: number;
  } {
    this.assertLimit(input.limit);
    const subject = input.subjectRef === undefined ? "" : " AND subject_ref = ?";
    const through = input.through === undefined ? "" : " AND rowid <= ?";
    const where = `WHERE owner_id = ? AND agent_id = ? AND status = 'pending'${subject}${through}`;
    const bound = [
      input.ownerId,
      input.agentId,
      ...(input.subjectRef === undefined ? [] : [input.subjectRef]),
      ...(input.through === undefined ? [] : [input.through]),
    ];
    return this.database.transaction(() => ({
      items: (
        this.database
          .prepare(`${selectItem} ${where} AND rowid > ? ORDER BY rowid LIMIT ?`)
          .all(...bound, input.after ?? 0, input.limit) as ItemRow[]
      ).map(item),
      total: this.database
        .prepare(`SELECT COUNT(*) FROM external_memory_proposals ${where}`)
        .pluck()
        .get(...bound) as number,
    }))();
  }

  private decide(input: Input<"decide">): boolean {
    this.assertDiskHeadroom();
    if (
      !valid(input.decidedAt) ||
      !(["committed", "rejected"] as readonly string[]).includes(input.status) ||
      (input.status === "rejected" && input.memoryId !== null) ||
      (input.status === "committed" && input.memoryId === null)
    )
      this.fail("PORT_INVALID_OPERATION", "External Memory proposal decision is invalid");
    return (
      this.database
        .prepare(
          `UPDATE external_memory_proposals SET status = ?, decided_at = ?, batch_id = ?,
            memory_id = ?
          WHERE id = ? AND owner_id = ? AND agent_id = ? AND status = 'pending'`,
        )
        .run(
          input.status,
          input.decidedAt,
          input.batchId,
          input.memoryId,
          input.id,
          input.ownerId,
          input.agentId,
        ).changes === 1
    );
  }

  private listBatch(input: Input<"listBatch">): readonly ExternalMemoryProposalItem[] {
    return (
      this.database
        .prepare(
          `${selectItem} WHERE owner_id = ? AND agent_id = ? AND batch_id = ? ORDER BY rowid`,
        )
        .all(input.ownerId, input.agentId, input.batchId) as ItemRow[]
    ).map(item);
  }

  private listBatches(input: Input<"listBatches">): readonly ExternalMemoryProposalBatch[] {
    this.assertLimit(input.limit);
    const except = input.exceptPrefix;
    return (
      this.database
        .prepare(
          `SELECT batch_id AS batchId, subject_ref AS subjectRef, client,
            MAX(decided_at) AS decidedAt,
            SUM(status = 'committed') AS committed, SUM(status = 'rejected') AS rejected
          FROM external_memory_proposals
          WHERE owner_id = ? AND agent_id = ? AND batch_id IS NOT NULL${
            except === undefined ? "" : " AND substr(batch_id, 1, length(?)) <> ?"
          }
          GROUP BY batch_id ORDER BY MAX(decided_at) DESC, batch_id LIMIT ?`,
        )
        .all(
          input.ownerId,
          input.agentId,
          ...(except === undefined ? [] : [except, except]),
          input.limit,
        ) as ExternalMemoryProposalBatch[]
    ).map((batch) => Object.freeze({ ...batch }));
  }

  private countSaved(input: Scope): readonly { subjectRef: string; saved: number }[] {
    return this.database
      .prepare(
        `SELECT p.subject_ref AS subjectRef, COUNT(*) AS saved ${savedFrom} GROUP BY p.subject_ref`,
      )
      .all(input.ownerId, input.agentId) as { subjectRef: string; saved: number }[];
  }

  private listSaved(input: Input<"listSaved">): readonly ExternalMemoryProposalSaved[] {
    this.assertLimit(input.limit);
    const { after } = input;
    return this.database
      .prepare(
        `WITH saved AS (
          SELECT p.memory_id AS memoryId, m.content_ref AS contentRef, p.batch_id AS batchId,
            p.rowid AS position,
            MAX(p.decided_at) OVER (PARTITION BY p.batch_id) AS decidedAt,
            COUNT(*) OVER (PARTITION BY p.batch_id) AS batchSize
          ${savedFrom} AND p.subject_ref = ?
        )
        SELECT * FROM saved${
          after === null ? "" : " WHERE (decidedAt, batchId, -position) < (?, ?, ?)"
        }
        ORDER BY decidedAt DESC, batchId DESC, position LIMIT ?`,
      )
      .all(
        input.ownerId,
        input.agentId,
        input.subjectRef,
        ...(after === null ? [] : [after.decidedAt, after.batchId, -after.position]),
        input.limit,
      ) as ExternalMemoryProposalSaved[];
  }

  private undoBatch(input: Input<"undoBatch">): readonly string[] {
    this.assertDiskHeadroom();
    if (
      !Array.isArray(input.undo) ||
      !Array.isArray(input.trashed) ||
      !valid(input.undoneAt) ||
      (input.target !== "pending" && input.target !== "rejected")
    )
      this.fail("PORT_INVALID_OPERATION", "External Memory proposal batch is invalid");
    const wanted = new Set(input.undo);
    interface Member {
      readonly id: string;
      readonly status: string;
      readonly contentRef: string | null;
    }
    return this.database.transaction(() => {
      const members = this.database
        .prepare(
          `SELECT id, status, content_ref AS contentRef FROM external_memory_proposals
          WHERE owner_id = ? AND agent_id = ? AND batch_id = ? ORDER BY rowid`,
        )
        .all(input.ownerId, input.agentId, input.batchId) as Member[];
      const linked = this.database.prepare(
        `SELECT id, status, content_ref AS contentRef FROM external_memory_proposals
        WHERE owner_id = ? AND agent_id = ? AND status = 'committed' AND memory_id = ?
        ORDER BY rowid`,
      );
      const followers = input.trashed.flatMap(
        (memoryId) => linked.all(input.ownerId, input.agentId, memoryId) as Member[],
      );
      const reopen = this.database.prepare(
        `UPDATE external_memory_proposals SET status = 'pending', decided_at = NULL,
          batch_id = NULL, memory_id = NULL
        WHERE id = ? AND owner_id = ? AND agent_id = ?`,
      );
      const reject = this.database.prepare(
        `UPDATE external_memory_proposals SET status = 'rejected', decided_at = ?, memory_id = NULL
        WHERE id = ? AND owner_id = ? AND agent_id = ?`,
      );
      const detach = this.database.prepare(
        `UPDATE external_memory_proposals SET batch_id = NULL
        WHERE id = ? AND owner_id = ? AND agent_id = ?`,
      );
      const undone = new Set<string>();
      const undo = (member: Member) => {
        if (undone.has(member.id) || member.contentRef === null) return;
        if (input.target === "pending") reopen.run(member.id, input.ownerId, input.agentId);
        else if (member.status === "committed")
          reject.run(input.undoneAt, member.id, input.ownerId, input.agentId);
        else return;
        undone.add(member.id);
      };
      for (const member of followers) undo(member);
      for (const member of members) if (wanted.has(member.id)) undo(member);
      if (input.target === "pending" && input.complete)
        for (const member of members)
          if (!undone.has(member.id)) detach.run(member.id, input.ownerId, input.agentId);
      return [...undone];
    })();
  }

  private assertLimit(limit: number): void {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
      this.fail("PORT_INVALID_OPERATION", "External Memory proposal limit is invalid");
  }

  private dropPayload(contentRef: string, scope: Scope): void {
    this.database
      .prepare("DELETE FROM payloads WHERE ref = ? AND owner_id = ? AND agent_id = ?")
      .run(contentRef, scope.ownerId, scope.agentId);
  }

  private contentInUse(contentRef: string): boolean {
    return (
      this.database
        .prepare("SELECT 1 FROM external_memory_proposals WHERE content_ref = ? LIMIT 1")
        .get(contentRef) !== undefined
    );
  }

  private dropDiscardedText(input: Input<"dropDiscardedText">): number {
    if (!valid(input.decidedBefore))
      this.fail("PORT_INVALID_OPERATION", "External Memory proposal time is invalid");
    return this.database.transaction(() => {
      const rows = this.database
        .prepare(
          `SELECT id, content_ref AS contentRef FROM external_memory_proposals
          WHERE owner_id = ? AND agent_id = ? AND status IN ('rejected', 'superseded')
            AND content_ref IS NOT NULL AND decided_at < ?`,
        )
        .all(input.ownerId, input.agentId, input.decidedBefore) as {
        id: string;
        contentRef: string;
      }[];
      const clear = this.database.prepare(
        "UPDATE external_memory_proposals SET content_ref = NULL, batch_id = NULL WHERE id = ?",
      );
      const used = this.database.prepare(
        "SELECT 1 FROM external_memory_proposals WHERE content_ref = ? LIMIT 1",
      );
      const drop = this.database.prepare(
        "DELETE FROM payloads WHERE ref = ? AND owner_id = ? AND agent_id = ?",
      );
      for (const row of rows) clear.run(row.id);
      for (const contentRef of new Set(rows.map((row) => row.contentRef)))
        if (!used.get(contentRef)) drop.run(contentRef, input.ownerId, input.agentId);
      return rows.length;
    })();
  }
}
