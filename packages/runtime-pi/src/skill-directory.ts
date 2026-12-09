import { loadSkillsFromDir } from "@earendil-works/pi-coding-agent";

export interface PiSkillEntry {
  readonly name: string;
  readonly description: string;
  readonly directory: string;
  readonly filePath: string;
}

export interface PiSkillDirectory {
  readonly skills: readonly PiSkillEntry[];
  readonly problems: readonly string[];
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
