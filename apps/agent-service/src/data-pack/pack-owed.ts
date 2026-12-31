import type { OwedStatus } from "@himawari-agent/application";
import type { ExportScope, openReadOnlyDatabase } from "@himawari-agent/persistence-sqlite";
import { OWED_STATUS } from "../owed-status.ts";
import type { OwedContent } from "../production-owed.ts";

type Database = ReturnType<typeof openReadOnlyDatabase>;

export interface PackedOwedThing extends OwedContent {
  readonly id: string;
  readonly status: OwedStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly requests: readonly { readonly messageId: string; readonly saidAt: string }[];
}

interface OwedReader {
  readonly shown: (text: string) => string;
  readonly read: (ref: string) => Promise<unknown | null>;
  readonly missing: (name: string) => void;
}

export async function listOwed(
  database: Database,
  scope: ExportScope,
  { shown, read, missing }: OwedReader,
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
    .all(scope.ownerId, scope.agentId) as (Omit<PackedOwedThing, keyof OwedContent | "requests"> & {
    readonly contentRef: string;
  })[];
  const packed: PackedOwedThing[] = [];
  for (const { contentRef, ...row } of rows) {
    const content = (await read(contentRef)) as OwedContent | null;
    if (content === null) {
      missing(`${row.createdAt.slice(0, 10)} 欠着的一件事`);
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

export const owedState = ({ status }: PackedOwedThing) => OWED_STATUS[status].zh;

const daysAsked = ({ requests }: Pick<PackedOwedThing, "requests">) => [
  ...new Set(requests.map(({ saidAt }) => saidAt.slice(0, 10))),
];

export const owedText = ({ missing, progress, note, requests }: PackedOwedThing) =>
  [
    `差：${missing}`,
    `做到哪了：${progress}`,
    ...(requests.length === 0 ? [] : [`你要过的日子：${daysAsked({ requests }).join("、")}`]),
    ...(note === null ? [] : [`为什么：${note}`]),
  ].join("\n");

export function owedMarkdown(things: readonly PackedOwedThing[], exportedAt: string): string {
  return [
    "# 欠着的事",
    "",
    `到 ${exportedAt} 为止，共 ${things.length} 件，新的在前。时间是世界时。`,
    "",
    ...things
      .toReversed()
      .flatMap((thing) => [
        `## ${thing.what}`,
        "",
        `${thing.createdAt.slice(0, 16).replace("T", " ")} · ${owedState(thing)}`,
        "",
        owedText(thing).replaceAll("\n", "\n\n"),
        "",
      ]),
  ].join("\n");
}
