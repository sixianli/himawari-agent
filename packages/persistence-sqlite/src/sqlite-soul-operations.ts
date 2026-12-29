import type { SoulProposal, SoulStorePort, SoulVersion } from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof SoulStorePort> = Parameters<SoulStorePort[TName]>[0];

const versionColumns = `version, content_ref AS contentRef, digest, source,
  evidence_ref AS evidenceRef, request_key AS requestKey, run_id AS runId,
  restored_from AS restoredFrom, created_at AS createdAt`;

const proposalColumns = `id, kind, subject_digest AS subjectDigest, content_ref AS contentRef,
  state, run_id AS runId, tool_call_id AS toolCallId, expires_at AS expiresAt,
  created_at AS createdAt, settled_at AS settledAt`;

export class SqliteSoulOperations {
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
      case "soul.versions":
        return this.versions(payload as Input<"versions">);
      case "soul.save":
        return this.save(payload as Input<"save">);
      case "soul.proposals":
        return this.proposals(payload as Input<"proposals">);
      case "soul.propose":
        return this.propose(payload as Input<"propose">);
      case "soul.settleProposal":
        return this.settleProposal(payload as Input<"settleProposal">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown Soul operation ${operation}`);
    }
  }

  private versions({ ownerId, agentId }: Input<"versions">): readonly SoulVersion[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${versionColumns} FROM soul_versions WHERE owner_id = ? AND agent_id = ?
             ORDER BY version DESC`,
          )
          .all(ownerId, agentId) as SoulVersion[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private save(input: Input<"save">): SoulVersion {
    this.assertDiskHeadroom();
    return this.database.transaction(() => {
      const [latest] = this.versions(input);
      const replayed = this.versions(input).find(
        ({ requestKey }) => requestKey === input.requestKey,
      );
      if (replayed) return replayed;
      if ((latest?.version ?? null) !== input.expectedVersion)
        return this.fail("PORT_CONFLICT", "Soul changed since it was read");
      this.database
        .prepare(
          `INSERT INTO soul_versions (owner_id, agent_id, version, content_ref, digest, source,
             evidence_ref, request_key, run_id, restored_from, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.ownerId,
          input.agentId,
          (latest?.version ?? 0) + 1,
          input.contentRef,
          input.digest,
          input.source,
          input.evidenceRef,
          input.requestKey,
          input.runId,
          input.restoredFrom,
          input.now,
        );
      const [saved] = this.versions(input);
      return saved ?? this.fail("PORT_CONFLICT", "Soul was not stored");
    })();
  }

  private proposals({ ownerId, agentId }: Input<"proposals">): readonly SoulProposal[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${proposalColumns} FROM soul_proposals WHERE owner_id = ? AND agent_id = ?
             ORDER BY created_at DESC, id`,
          )
          .all(ownerId, agentId) as SoulProposal[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private propose(input: Input<"propose">): SoulProposal {
    this.assertDiskHeadroom();
    return this.database.transaction(() => {
      const known = this.proposals(input);
      const replayed = known.find(({ id }) => id === input.id);
      if (replayed) return replayed;
      if (known.some(({ state }) => state === "waiting"))
        return this.fail("PORT_CONFLICT", "Another Soul proposal is waiting");
      this.database
        .prepare(
          `INSERT INTO soul_proposals (id, owner_id, agent_id, kind, subject_digest, content_ref,
             state, run_id, tool_call_id, expires_at, created_at, settled_at)
           VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, NULL)`,
        )
        .run(
          input.id,
          input.ownerId,
          input.agentId,
          input.kind,
          input.subjectDigest,
          input.contentRef,
          input.runId,
          input.toolCallId,
          input.expiresAt,
          input.now,
        );
      return (
        this.proposals(input).find(({ id }) => id === input.id) ??
        this.fail("PORT_CONFLICT", "Soul proposal was not stored")
      );
    })();
  }

  private settleProposal(input: Input<"settleProposal">): boolean {
    this.assertDiskHeadroom();
    return (
      this.database
        .prepare(
          `UPDATE soul_proposals SET state = ?, settled_at = ?
           WHERE id = ? AND owner_id = ? AND agent_id = ? AND state = 'waiting'`,
        )
        .run(input.state, input.now, input.id, input.ownerId, input.agentId).changes === 1
    );
  }
}
