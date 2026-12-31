import {
  decodeSkillFiles,
  readSkillText,
  type SkillFile,
  skillDigest,
  skillText,
} from "../skill-package.js";
import type { OpenedSkill, StoredSkill } from "./pack-skills.js";

function storedFiles({ digest, bytes }: StoredSkill): readonly SkillFile[] | null {
  try {
    const files = decodeSkillFiles(new TextDecoder().decode(bytes));
    return skillDigest(files) === digest ? files : null;
  } catch {
    return null;
  }
}

function skillWords(name: string, files: readonly SkillFile[]) {
  try {
    const { title, description, body } = readSkillText(skillText(files));
    return { title, text: [description, body].filter((part) => part !== "").join("\n\n") };
  } catch {
    return { title: name, text: "" };
  }
}

export async function openSkill(stored: StoredSkill): Promise<OpenedSkill | null> {
  const files = storedFiles(stored);
  return files === null ? null : { files, ...skillWords(stored.name, files) };
}
