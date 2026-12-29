import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CHAT_CAPABILITIES_SKILLS,
  CHAT_SKILL_LINE,
  CHAT_SKILL_LINE_VERSION,
  CHAT_SKILLS_NOT_LISTED,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { approximateTokens, loadPiSkillDirectory } from "@himawari-agent/runtime-pi";

export const SKILLS_DIRECTORY = fileURLToPath(new URL("./skills/", import.meta.url));
export const SKILL_FILE = "SKILL.md";

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export interface SkillCatalogEntry {
  readonly name: string;
  readonly title: string | null;
  readonly description: string;
  readonly directory: string;
}

export interface SkillIndexEntry {
  readonly name: string;
  readonly description: string;
  readonly version: number | null;
}

export class SkillCatalogError extends Error {
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super(`SKILL_CATALOG_INVALID ${problems.join("; ")}`);
    this.name = "SkillCatalogError";
    this.problems = problems;
  }
}

export function loadSkillCatalog(directory = SKILLS_DIRECTORY): readonly SkillCatalogEntry[] {
  const loaded = loadPiSkillDirectory(directory);
  const problems = [...loaded.problems];
  const seen = new Set<string>();
  for (const skill of loaded.skills) {
    if (!SKILL_NAME.test(skill.name)) problems.push(`SKILL_NAME_INVALID ${skill.name}`);
    if (path.basename(skill.directory) !== skill.name)
      problems.push(`SKILL_NAME_NOT_DIRECTORY ${skill.name} ${skill.directory}`);
    if (path.basename(skill.filePath) !== SKILL_FILE)
      problems.push(`SKILL_FILE_NOT_SKILL_MD ${skill.filePath}`);
    if (/[\r\n]/u.test(skill.description))
      problems.push(`SKILL_DESCRIPTION_MULTILINE ${skill.name}`);
    if (seen.has(skill.name)) problems.push(`SKILL_NAME_DUPLICATE ${skill.name}`);
    seen.add(skill.name);
  }
  if (problems.length > 0) throw new SkillCatalogError(problems);
  return Object.freeze(
    loaded.skills.map((skill) =>
      Object.freeze({
        name: skill.name,
        title: skill.title,
        description: skill.description.trim(),
        directory: skill.directory,
      }),
    ),
  );
}

function indexLine(skill: SkillIndexEntry): string {
  return renderPrompt(CHAT_SKILL_LINE, {
    skillName: skill.name,
    skillVersion:
      skill.version === null
        ? ""
        : renderPrompt(CHAT_SKILL_LINE_VERSION, { skillVersion: String(skill.version) }),
    skillDescription: skill.description,
  });
}

export function skillIndexText(
  skills: readonly SkillIndexEntry[],
  budget: {
    readonly tokens: number;
    readonly recentlyRead: readonly string[];
  } = { tokens: Number.POSITIVE_INFINITY, recentlyRead: [] },
): string {
  const lines = new Map(skills.map((skill) => [skill.name, indexLine(skill)]));
  const render = (names: ReadonlySet<string>) => {
    const listed = skills.filter(({ name }) => names.has(name)).map(({ name }) => lines.get(name));
    const left = skills.length - listed.length;
    return renderPrompt(CHAT_CAPABILITIES_SKILLS, {
      skills: [
        ...listed,
        ...(left > 0 ? [renderPrompt(CHAT_SKILLS_NOT_LISTED, { skillCount: String(left) })] : []),
      ].join("\n"),
    });
  };
  const all = render(new Set(lines.keys()));
  if (approximateTokens(all) <= budget.tokens) return all;
  const rank = new Map(budget.recentlyRead.map((name, position) => [name, position]));
  const order = skills
    .map(({ name }) => name)
    .sort(
      (left, right) =>
        (rank.get(left) ?? rank.size) - (rank.get(right) ?? rank.size) || (left < right ? -1 : 1),
    );
  const kept = new Set<string>();
  for (const name of order) {
    kept.add(name);
    if (approximateTokens(render(kept)) <= budget.tokens) continue;
    kept.delete(name);
    break;
  }
  return render(kept);
}
