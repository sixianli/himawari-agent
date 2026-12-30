import type { ExportScope, openReadOnlyDatabase } from "@himawari-agent/persistence-sqlite";
import type { SkillFile } from "../skill-package.ts";

type Database = ReturnType<typeof openReadOnlyDatabase>;

export interface SkillVersionRow {
  readonly version: number;
  readonly contentRef: string;
  readonly evidenceRef: string;
  readonly digest: string;
  readonly savedAt: string;
}

export interface SkillRow {
  readonly name: string;
  readonly enabled: 0 | 1;
  readonly currentVersion: number;
  readonly versions: readonly SkillVersionRow[];
}

export interface StoredSkill {
  readonly name: string;
  readonly digest: string;
  readonly bytes: Uint8Array;
}

export interface OpenedSkill {
  readonly files: readonly SkillFile[];
  readonly title: string;
  readonly text: string;
}

export function listSkills(database: Database, scope: ExportScope): readonly SkillRow[] {
  const versions = database.prepare(
    `SELECT version, content_ref AS contentRef, evidence_ref AS evidenceRef, digest,
      created_at AS savedAt
    FROM owner_skill_versions WHERE skill_id = ? ORDER BY version DESC`,
  );
  const skills = database
    .prepare(
      `SELECT id, name, enabled, current_version AS currentVersion FROM owner_skills
      WHERE owner_id = ? AND agent_id = ? AND current_version IS NOT NULL ORDER BY name`,
    )
    .all(scope.ownerId, scope.agentId) as (Omit<SkillRow, "versions"> & { readonly id: string })[];
  return skills.map(({ id, ...skill }) => ({
    ...skill,
    versions: versions.all(id) as SkillVersionRow[],
  }));
}

export function skillChangeReason(stored: Uint8Array): string {
  const { reason } = JSON.parse(new TextDecoder().decode(stored)) as { readonly reason?: string };
  return reason ?? "";
}

export function skillHistoryMarkdown(
  title: string,
  versions: readonly {
    readonly version: number;
    readonly savedAt: string;
    readonly current: boolean;
    readonly reason: string;
  }[],
): string {
  return [
    `# ${title.replace(/\s+/gu, " ")}改过几次`,
    "",
    ...versions.map(
      ({ version, savedAt, current, reason }) =>
        `- 第 ${version} 版${current ? "（现在用的）" : ""}，${savedAt}：${reason.replace(/\s+/gu, " ") || "没记下原因"}`,
    ),
    "",
  ].join("\n");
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
