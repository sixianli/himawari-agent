import type { PayloadRecord } from "@himawari-agent/application";
import BetterSqlite3 from "better-sqlite3";

export interface RunDiagnosticsSnapshot {
  readonly run: {
    readonly id: string;
    readonly threadId: string | null;
    readonly status: string;
    readonly createdAt: string;
    readonly updatedAt: string;
  };
  readonly diagnosticPayloads: readonly {
    readonly operationKey: string;
    readonly createdAt: string;
    readonly payload: PayloadRecord;
  }[];
}

interface PayloadRow {
  readonly operationKey: string;
  readonly createdAt: string;
  readonly ref: string;
  readonly dataClassification: PayloadRecord["dataClassification"];
  readonly contentType: string;
  readonly ciphertext: Uint8Array | null;
  readonly encryptionMetadataJson: string;
  readonly contentDigest: string;
  readonly payloadCreatedAt: string;
}

export function readRunDiagnostics(options: {
  readonly databasePath: string;
  readonly ownerId: string;
  readonly agentId: string;
  readonly runId: string;
}): RunDiagnosticsSnapshot | undefined {
  const database = new BetterSqlite3(options.databasePath, { readonly: true, fileMustExist: true });
  try {
    const scope = { owner: options.ownerId, agent: options.agentId, run: options.runId };
    const run = database
      .prepare(
        `SELECT id, thread_id AS threadId, status, created_at AS createdAt, updated_at AS updatedAt
         FROM runs WHERE owner_id=@owner AND agent_id=@agent AND id=@run`,
      )
      .get(scope) as RunDiagnosticsSnapshot["run"] | undefined;
    if (!run) return undefined;
    const payloads = database
      .prepare(
        `SELECT a.operation_key AS operationKey, a.created_at AS createdAt, p.ref,
           p.classification AS dataClassification, p.content_type AS contentType,
           p.ciphertext, p.encryption_metadata_json AS encryptionMetadataJson,
           p.content_digest AS contentDigest, p.created_at AS payloadCreatedAt
         FROM run_payload_artifacts a
         JOIN payloads p ON p.owner_id=a.owner_id AND p.agent_id=a.agent_id AND p.ref=a.payload_ref
         WHERE a.owner_id=@owner AND a.agent_id=@agent AND a.run_id=@run
           AND a.purpose='trace' AND a.operation_key LIKE 'runtime-tool-diagnostic:%'
         ORDER BY a.created_at, a.operation_key`,
      )
      .all(scope) as PayloadRow[];
    return {
      run,
      diagnosticPayloads: payloads.map((row) => ({
        operationKey: row.operationKey,
        createdAt: row.createdAt,
        payload: {
          ref: row.ref,
          dataClassification: row.dataClassification,
          contentType: row.contentType,
          ciphertext: row.ciphertext ? new Uint8Array(row.ciphertext) : new Uint8Array(),
          encryption: JSON.parse(row.encryptionMetadataJson) as PayloadRecord["encryption"],
          contentDigest: row.contentDigest,
          createdAt: row.payloadCreatedAt,
        },
      })),
    };
  } finally {
    database.close();
  }
}
