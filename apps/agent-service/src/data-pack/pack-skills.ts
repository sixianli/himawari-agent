import type { ExportScope, openReadOnlyDatabase } from "@himawari-agent/persistence-sqlite";
import {
  decodeSkillFiles,
  readSkillText,
  type SkillFile,
  skillDigest,
  skillText,
} from "../skill-package.js";

type Database = ReturnType<typeof openReadOnlyDatabase>;

export interface SkillRow {
  readonly name: string;
  readonly enabled: 0 | 1;
  readonly version: number;
  readonly contentRef: string;
  readonly digest: string;
  readonly savedAt: string;
}

export function listSkills(database: Database, scope: ExportScope): readonly SkillRow[] {
  return database
    .prepare(
      `SELECT s.name, s.enabled, v.version, v.content_ref AS contentRef, v.digest,
        v.created_at AS savedAt
      FROM owner_skills s JOIN owner_skill_versions v
        ON v.skill_id = s.id AND v.version = s.current_version
      WHERE s.owner_id = ? AND s.agent_id = ? ORDER BY s.name`,
    )
    .all(scope.ownerId, scope.agentId) as SkillRow[];
}

export function countEarlierSkillVersions(database: Database, scope: ExportScope): number {
  return Number(
    database
      .prepare(
        `SELECT COUNT(*) FROM owner_skills s JOIN owner_skill_versions v
          ON v.skill_id = s.id AND v.version <> s.current_version
        WHERE s.owner_id = ? AND s.agent_id = ?`,
      )
      .pluck()
      .get(scope.ownerId, scope.agentId),
  );
}

export function storedSkillFiles(
  { digest }: SkillRow,
  stored: Uint8Array,
): readonly SkillFile[] | null {
  try {
    const files = decodeSkillFiles(new TextDecoder().decode(stored));
    return skillDigest(files) === digest ? files : null;
  } catch {
    return null;
  }
}

export const skillState = ({ enabled }: Pick<SkillRow, "enabled">) =>
  enabled === 1 ? "" : "停用了";

export function skillsMarkdown(
  skills: readonly { readonly title: string; readonly note: string; readonly folder: string }[],
  exportedAt: string,
): string {
  return [
    "# 技能",
    "",
    `到 ${exportedAt} 为止，Himawari 照你说的做法存下的技能共 ${skills.length} 个，每个一个文件夹，里面的 SKILL.md 就是做法。`,
    "",
    ...skills.map(
      ({ title, note, folder }) =>
        `- ${title.replace(/\s+/gu, " ")}（${[folder, note].filter(Boolean).join("，")}）`,
    ),
    "",
  ].join("\n");
}

export function skillWords(
  { name }: SkillRow,
  files: readonly SkillFile[],
): { readonly title: string; readonly text: string } {
  try {
    const { title, description, body } = readSkillText(skillText(files));
    return { title, text: [description, body].filter((part) => part !== "").join("\n\n") };
  } catch {
    return { title: name, text: "" };
  }
}
