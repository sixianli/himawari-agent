import { type PayloadTextOptions, payloadTextReader } from "./run-trace-export.js";

type Row = Record<string, unknown>;

export const OWED_EXPORT_FILE = "owed-things.json";

interface OwedText {
  readonly what: string | null;
  readonly missing: string | null;
  readonly progress: string | null;
  readonly note: string | null;
}

function owedText(text: string | null): OwedText {
  let parsed: Partial<Record<keyof OwedText, unknown>> = {};
  try {
    parsed = (JSON.parse(text ?? "null") ?? {}) as typeof parsed;
  } catch {}
  const field = (name: keyof OwedText) =>
    typeof parsed[name] === "string" ? (parsed[name] as string) : null;
  return {
    what: field("what"),
    missing: field("missing"),
    progress: field("progress"),
    note: field("note"),
  };
}

export async function buildOwedExport(options: PayloadTextOptions) {
  const { database, scope } = options;
  const texts = payloadTextReader(options);
  const all = (sql: string, ...values: unknown[]): Row[] =>
    database.prepare(sql).all(...values) as Row[];
  const owner = [scope.ownerId, scope.agentId];
  const things = [];
  for (const row of all(
    `SELECT t.id, t.status, t.created_at, t.updated_at, c.content_ref
    FROM owed_things t JOIN owed_changes c ON c.owed_id = t.id AND c.revision = t.revision
    WHERE t.owner_id = ? AND t.agent_id = ? ORDER BY t.created_at, t.id`,
    ...owner,
  )) {
    const requests = [];
    for (const request of all(
      `SELECT m.id, m.thread_id, m.committed_at, m.content_ref
      FROM owed_requests r JOIN thread_messages m ON m.id = r.message_id
      WHERE r.owed_id = ? ORDER BY m.committed_at, m.id`,
      row["id"],
    ))
      requests.push({
        messageId: String(request["id"]),
        threadId: request["thread_id"],
        saidAt: request["committed_at"],
        said: await texts.read(request["content_ref"]),
      });
    things.push({
      id: row["id"],
      status: row["status"],
      createdAt: row["created_at"],
      updatedAt: row["updated_at"],
      ...owedText((await texts.read(row["content_ref"])).text),
      requests,
      asks: all(
        "SELECT ability_key AS ability, asked_at AS askedAt FROM owed_asks WHERE owed_id = ? ORDER BY asked_at",
        row["id"],
      ),
    });
  }
  const messagesByMissing = new Map<string, Set<string>>();
  for (const { status, missing, requests } of things) {
    if (status !== "owed" || missing === null) continue;
    const messages = messagesByMissing.get(missing) ?? new Set<string>();
    for (const { messageId } of requests) messages.add(messageId);
    messagesByMissing.set(missing, messages);
  }
  const ranking = [...messagesByMissing]
    .map(([missing, messages]) => ({ missing, timesRequested: messages.size }))
    .sort(
      (left, right) =>
        right.timesRequested - left.timesRequested || (left.missing < right.missing ? -1 : 1),
    );
  const wakes = all(
    `SELECT status, outcome, reason_code AS reasonCode, created_at AS createdAt FROM inbox_events
    WHERE owner_id = ? AND agent_id = ? AND source_kind = 'owed' ORDER BY created_at`,
    ...owner,
  );
  return {
    file: new TextEncoder().encode(`${JSON.stringify({ ranking, things, wakes }, null, 2)}\n`),
    counts: {
      things: things.length,
      waiting: things.filter(({ status }) => status === "owed").length,
      wakes: wakes.length,
      ...texts.counts(),
    },
  };
}
