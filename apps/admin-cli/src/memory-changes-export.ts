import { type PayloadTextOptions, payloadTextReader } from "./run-trace-export.js";

type Row = Record<string, unknown>;

export const MEMORY_CHANGES_FILE = "memory-changes.json";

export async function buildMemoryChangesExport(options: PayloadTextOptions) {
  const { database, scope } = options;
  const texts = payloadTextReader(options);
  const all = (sql: string, ...values: unknown[]): Row[] =>
    database.prepare(sql).all(...values) as Row[];
  const owner = [scope.ownerId, scope.agentId];
  const touched = new Set<string>();
  const batches: (Row & {
    readonly items: readonly unknown[];
    readonly flags: readonly Row[];
  })[] = [];
  for (const batch of all(
    `SELECT id, kind, status, output_ref, started_at, undone_at FROM memory_change_batches
    WHERE owner_id = ? AND agent_id = ? AND kind IN ('dream', 'cascade') ORDER BY started_at, id`,
    ...owner,
  )) {
    const requests = [];
    for (const request of all(
      `SELECT memory_id, before_content_ref, after_revision, trashed, requested_at
      FROM memory_cascade_requests WHERE batch_id = ? ORDER BY id`,
      batch["id"],
    )) {
      touched.add(String(request["memory_id"]));
      requests.push({
        memoryId: request["memory_id"],
        before: await texts.read(request["before_content_ref"]),
        afterRevision: request["after_revision"],
        trashed: request["trashed"] === 1,
        requestedAt: request["requested_at"],
      });
    }
    const items = [];
    for (const item of all(
      `SELECT memory_id, action, before_content_ref, before_revision, after_revision, undone_revision
      FROM memory_change_batch_items WHERE batch_id = ? ORDER BY ordinal`,
      batch["id"],
    )) {
      touched.add(String(item["memory_id"]));
      items.push({
        memoryId: item["memory_id"],
        action: item["action"],
        before: await texts.read(item["before_content_ref"]),
        beforeRevision: item["before_revision"],
        afterRevision: item["after_revision"],
        undoneRevision: item["undone_revision"],
      });
    }
    const flags = all(
      "SELECT memory_id AS memoryId, flag, flagged_at AS flaggedAt FROM memory_change_batch_flags WHERE batch_id = ? ORDER BY flagged_at, memory_id",
      batch["id"],
    );
    for (const { memoryId } of flags) touched.add(String(memoryId));
    batches.push({
      id: batch["id"],
      kind: batch["kind"],
      status: batch["status"],
      startedAt: batch["started_at"],
      undoneAt: batch["undone_at"],
      answer: await texts.read(batch["output_ref"]),
      requests,
      items,
      flags,
    });
  }
  const memories = [];
  for (const memoryId of [...touched].sort()) {
    const [record] = all(
      `SELECT status, revision, content_ref, category, superseded_by FROM memory_records
      WHERE id = ? AND owner_id = ? AND agent_id = ?`,
      memoryId,
      ...owner,
    );
    if (!record) continue;
    const history = [];
    for (const event of all(
      `SELECT kind, content_ref, stance, quote_ref, occurred_at FROM memory_history_events
      WHERE memory_id = ? ORDER BY occurred_at, rowid`,
      memoryId,
    ))
      history.push({
        kind: event["kind"],
        at: event["occurred_at"],
        stance: event["stance"],
        text: await texts.read(event["content_ref"]),
        ...(event["quote_ref"] === null ? {} : { quote: await texts.read(event["quote_ref"]) }),
      });
    memories.push({
      memoryId,
      status: record["status"],
      revision: record["revision"],
      category: record["category"],
      supersededBy: record["superseded_by"],
      text: await texts.read(record["content_ref"]),
      history,
    });
  }
  const flagged = (flag: string) =>
    batches.reduce(
      (sum, batch) => sum + batch.flags.filter((row) => row["flag"] === flag).length,
      0,
    );
  return {
    file: new TextEncoder().encode(`${JSON.stringify({ batches, memories }, null, 2)}\n`),
    counts: {
      batches: batches.length,
      items: batches.reduce((sum, { items }) => sum + items.length, 0),
      stale: flagged("stale"),
      unsure: flagged("unsure"),
      memories: memories.length,
      ...texts.counts(),
    },
  };
}
