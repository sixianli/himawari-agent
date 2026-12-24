import { readFileSync } from "node:fs";
import { loadSkillsFromDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";

export const SKILL_TITLE_METADATA_KEY = "himawari-title";

export interface PiSkillEntry {
  readonly name: string;
  readonly title: string | null;
  readonly description: string;
  readonly directory: string;
  readonly filePath: string;
}

export interface PiSkillDirectory {
  readonly skills: readonly PiSkillEntry[];
  readonly problems: readonly string[];
}

export interface PiSkillText {
  readonly frontmatter: Readonly<Record<string, unknown>>;
  readonly body: string;
  readonly title: string | null;
}

export function parsePiSkillText(text: string): PiSkillText {
  const { frontmatter, body } = parseFrontmatter(text);
  const metadata = frontmatter["metadata"];
  const title =
    metadata !== null && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)[SKILL_TITLE_METADATA_KEY]
      : undefined;
  return Object.freeze({
    frontmatter: Object.freeze({ ...frontmatter }),
    body,
    title: typeof title === "string" && title.trim() !== "" ? title.trim() : null,
  });
}

export function loadPiSkillDirectory(directory: string): PiSkillDirectory {
  const loaded = loadSkillsFromDir({ dir: directory, source: "himawari" });
  return Object.freeze({
    skills: Object.freeze(
      loaded.skills
        .filter((skill) => !skill.disableModelInvocation)
        .map((skill) =>
          Object.freeze({
            name: skill.name,
            title: parsePiSkillText(readFileSync(skill.filePath, "utf8")).title,
            description: skill.description,
            directory: skill.baseDir,
            filePath: skill.filePath,
          }),
        )
        .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)),
    ),
    problems: Object.freeze(
      loaded.diagnostics.map((diagnostic) =>
        [diagnostic.type, diagnostic.message, diagnostic.path].filter(Boolean).join(" "),
      ),
    ),
  });
}
