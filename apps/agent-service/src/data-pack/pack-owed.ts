import type { OwedStatus } from "@himawari-agent/application";
import type { ExportScope, openReadOnlyDatabase } from "@himawari-agent/persistence-sqlite";
import { OWED_STATUS } from "../action-things.js";
import type { OwedContent } from "../production-owed.js";

type Database = ReturnType<typeof openReadOnlyDatabase>;

export interface PackedOwedThing extends OwedContent {
  readonly id: string;
  readonly status: OwedStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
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
  const rows = database
    .prepare(
      `SELECT t.id, t.status, t.created_at AS createdAt, t.updated_at AS updatedAt,
        c.content_ref AS contentRef
      FROM owed_things t JOIN owed_changes c ON c.owed_id = t.id AND c.revision = t.revision
      WHERE t.owner_id = ? AND t.agent_id = ? ORDER BY t.created_at, t.id`,
    )
    .all(scope.ownerId, scope.agentId) as (Omit<PackedOwedThing, keyof OwedContent> & {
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
    });
  }
  return packed;
}

export const owedState = ({ status }: PackedOwedThing) => OWED_STATUS[status].zh;

export const owedText = ({ missing, progress, note }: PackedOwedThing) =>
  [`差：${missing}`, `做到哪了：${progress}`, ...(note === null ? [] : [`为什么：${note}`])].join(
    "\n",
  );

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
