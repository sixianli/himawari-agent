import type { ExportScope, openReadOnlyDatabase } from "@himawari-agent/persistence-sqlite";
import type { OwedContent } from "../production-owed.js";
import type { StoredTextReader } from "./pack-projects.js";

type Database = ReturnType<typeof openReadOnlyDatabase>;

export interface PackedOwedThing extends OwedContent {
  readonly id: string;
  readonly status: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly requests: readonly { readonly messageId: string; readonly saidAt: string }[];
}

type OwedRow = Pick<PackedOwedThing, "id" | "status" | "createdAt" | "updatedAt"> & {
  readonly contentRef: string;
};

const STATES: Readonly<Record<string, string>> = {
  owed: "欠着",
  asked: "能办了，等你说",
  doing: "在办",
  done: "办成了",
  dropped: "不要了",
  outdated: "过时了",
};

export async function listOwed(
  database: Database,
  { ownerId, agentId }: ExportScope,
  { shown, read, missing }: StoredTextReader,
): Promise<readonly PackedOwedThing[]> {
  const requests = database.prepare(
    `SELECT m.id AS messageId, m.committed_at AS saidAt
    FROM owed_requests r JOIN thread_messages m ON m.id = r.message_id
    WHERE r.owed_id = ? ORDER BY m.committed_at, m.id`,
  );
  const rows = database
    .prepare(
      `SELECT t.id, t.status, t.created_at AS createdAt, t.updated_at AS updatedAt,
        c.content_ref AS contentRef
      FROM owed_things t JOIN owed_changes c ON c.owed_id = t.id AND c.revision = t.revision
      WHERE t.owner_id = ? AND t.agent_id = ? ORDER BY t.created_at, t.id`,
    )
    .all(ownerId, agentId) as OwedRow[];
  const packed: PackedOwedThing[] = [];
  for (const { contentRef, ...row } of rows) {
    const content = (await read(contentRef)) as OwedContent | null;
    if (content === null) {
      missing(`${row.createdAt.slice(0, 10)} 记下的一件欠着的事`);
      continue;
    }
    packed.push({
      ...row,
      what: shown(content.what),
      missing: shown(content.missing),
      progress: shown(content.progress),
      note: content.note === null ? null : shown(content.note),
      requests: requests.all(row.id) as PackedOwedThing["requests"],
    });
  }
  return packed;
}

export const owedNote = ({ status, missing }: PackedOwedThing) =>
  `${STATES[status] ?? status} · 差：${missing}`;

export function owedText({ progress, note, requests }: PackedOwedThing): string {
  return [
    progress === "" ? null : `做到哪了：${progress}`,
    note === null ? null : `为什么：${note}`,
    requests.length === 0
      ? null
      : `你在 ${requests.map(({ saidAt }) => saidAt.slice(0, 10)).join("、")} 要过`,
  ]
    .filter((line) => line !== null)
    .join("\n\n");
}

export function owedMarkdown(things: readonly PackedOwedThing[], exportedAt: string): string {
  return [
    "# 欠着的事",
    "",
    `你要过、差一样本事没办成的事。到 ${exportedAt} 为止，共 ${things.length} 件，新的在前。时间是世界时。`,
    "",
    ...things
      .toReversed()
      .flatMap((thing) => [
        `## ${thing.what.replace(/\s+/gu, " ")}`,
        "",
        owedNote(thing),
        "",
        owedText(thing),
        "",
      ]),
  ].join("\n");
}
