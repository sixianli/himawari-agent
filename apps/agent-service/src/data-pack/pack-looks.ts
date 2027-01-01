import type { ExportScope, openReadOnlyDatabase } from "@himawari-agent/persistence-sqlite";

type Database = ReturnType<typeof openReadOnlyDatabase>;

export interface LookPictureRow {
  readonly madeAt: string;
  readonly picture: string;
  readonly contentRef: string;
}

const MOOD_NAMES: Readonly<Record<string, string>> = {
  idle: "平时",
  blink: "眨眼",
  talk1: "说话一",
  talk2: "说话二",
  think: "在想",
  hold: "接东西",
  listen: "在听",
  ask: "有事问你",
  cheer: "办完了",
  sad: "没办成",
  sleep: "连不上",
};

export function listMadeLooks(
  database: Database,
  { ownerId, agentId }: ExportScope,
): readonly LookPictureRow[] {
  return database
    .prepare(
      `SELECT l.made_at AS madeAt, p.picture, p.content_ref AS contentRef
      FROM made_looks l JOIN made_look_pictures p ON p.look_id = l.id
      WHERE l.owner_id = @ownerId AND l.agent_id = @agentId AND l.kept_at IS NOT NULL
      ORDER BY l.made_at, l.id, p.picture`,
    )
    .all({ ownerId, agentId }) as LookPictureRow[];
}

export const lookPictureName = ({ madeAt, picture }: LookPictureRow) =>
  `${madeAt.slice(0, 10)} ${MOOD_NAMES[picture] ?? picture}.webp`;
