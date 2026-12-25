import {
  CHAT_NAMED_SKILL_ATTACHED,
  CHAT_NAMED_SKILL_FILES,
  CHAT_NAMED_SKILL_UNAVAILABLE,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";

export const NAMED_SKILL_TAG = /<skill name="([^"<>\s]*)" title="([^"<>\n]*)"\/>\n?/gu;
const LEADING_SKILL =
  /(^|<owner-message [^<>\n]*>\n)((?:<reply to="[^"<>\s]*"\/>\n?)?)<skill name="([^"<>\s]*)" title="([^"<>\n]*)"\/>\n?/gu;

export interface NamedSkill {
  readonly text: string;
  readonly files: readonly string[];
}

export interface NamedSkillPort {
  readNamedSkill(input: {
    readonly name: string;
    readonly runId: string;
  }): Promise<NamedSkill | undefined>;
}

function shownSkill(skill: NamedSkill | undefined): string {
  if (!skill) return CHAT_NAMED_SKILL_UNAVAILABLE.text;
  return [
    CHAT_NAMED_SKILL_ATTACHED.text,
    skill.text.replaceAll("</skill>", "‹/skill›").trim(),
    ...(skill.files.length > 0
      ? [renderPrompt(CHAT_NAMED_SKILL_FILES, { files: skill.files.join("、") })]
      : []),
  ].join("\n\n");
}

export async function expandNamedSkills(
  text: string,
  runId: string,
  skills: NamedSkillPort | undefined,
): Promise<string> {
  const names = new Set([...text.matchAll(LEADING_SKILL)].map((match) => match[3] ?? ""));
  if (names.size === 0) return text;
  const shown = new Map(
    await Promise.all(
      [...names].map(
        async (name) => [name, shownSkill(await skills?.readNamedSkill({ name, runId }))] as const,
      ),
    ),
  );
  return text.replace(
    LEADING_SKILL,
    (_tag, opening: string, reply: string, name: string, title: string) => {
      const content = shown.get(name);
      shown.delete(name);
      const attributes = `name="${name}" title="${title}"`;
      return `${opening}${reply}${
        content === undefined
          ? `<skill ${attributes}/>`
          : `<skill ${attributes}>\n${content}\n</skill>`
      }\n\n`;
    },
  );
}
