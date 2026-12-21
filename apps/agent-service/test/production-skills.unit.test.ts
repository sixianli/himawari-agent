import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { TOOL_BUILTIN_READ_GUIDELINE } from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import { computerRuntimePath } from "../src/production-computer-tools.js";
import { skillToolDescriptors } from "../src/production-skills.js";
import {
  loadSkillCatalog,
  SKILLS_DIRECTORY,
  SkillCatalogError,
  skillIndexText,
} from "../src/skill-catalog.js";

const temporary: string[] = [];

function skillRoot(skills: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "himawari-skills-"));
  temporary.push(root);
  for (const [directory, content] of Object.entries(skills)) {
    mkdirSync(path.join(root, directory), { recursive: true });
    writeFileSync(path.join(root, directory, "SKILL.md"), content);
  }
  return root;
}

const skillFile = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;

afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("[ADR-0323] the skill catalog is read from the skills directory, not written in code", () => {
  it("loads the repository skills sorted by name, each named after its directory", () => {
    const catalog = loadSkillCatalog();
    expect(catalog.map(({ name }) => name)).toContain("documents");
    expect(catalog.map(({ name }) => name)).toEqual([...catalog.map(({ name }) => name)].sort());
    for (const skill of catalog) {
      expect(path.dirname(skill.directory)).toBe(path.resolve(SKILLS_DIRECTORY));
      expect(skill.description.length).toBeGreaterThan(10);
    }
  });

  it("picks up a new skill directory without any code change", () => {
    const root = skillRoot({
      writing: skillFile("writing", "写长文时使用：先列提纲再写。"),
      documents: skillFile("documents", "做文档时使用。"),
    });
    expect(loadSkillCatalog(root).map(({ name }) => name)).toEqual(["documents", "writing"]);
    expect(
      skillIndexText(loadSkillCatalog(root).map((skill) => ({ ...skill, version: null }))),
    ).toContain("  - writing：写长文时使用：先列提纲再写。");
  });

  it("REVERSE: refuses a skill whose name differs from its directory, has no description or is not lowercase", () => {
    for (const [directory, content, code] of [
      ["mail", skillFile("email", "发信时使用。"), "SKILL_NAME_NOT_DIRECTORY"],
      ["Mail", skillFile("Mail", "发信时使用。"), "SKILL_NAME_INVALID"],
      ["mail", "---\nname: mail\n---\n\n# mail\n", "description"],
    ] as const) {
      const root = skillRoot({ [directory]: content });
      expect(() => loadSkillCatalog(root)).toThrow(SkillCatalogError);
      expect(() => loadSkillCatalog(root)).toThrow(code);
    }
  });

  it("keeps skill names, descriptions and paths out of the fixed tool definition", () => {
    const definition = JSON.stringify(skillToolDescriptors());
    for (const skill of loadSkillCatalog()) {
      expect(definition).not.toContain(skill.description);
      expect(definition).not.toContain(skill.directory);
    }
    expect(TOOL_BUILTIN_READ_GUIDELINE.text).toContain("skill 工具");
    expect(TOOL_BUILTIN_READ_GUIDELINE.text).not.toContain("cat 读");
  });
});

describe("[ADR-0323] skill directories are named as the owner's computer sees them", () => {
  it("maps a directory under the mounted runtime to /opt/himawari", () => {
    const root = "/opt/himawari/releases/r1/lib/himawari-agent";
    expect(
      computerRuntimePath(
        root,
        `${root}/node_modules/@himawari-agent/agent-service/dist/skills/documents`,
      ),
    ).toBe("/opt/himawari/node_modules/@himawari-agent/agent-service/dist/skills/documents");
  });

  it("REVERSE: a directory outside the mounted runtime has no path in the computer", () => {
    expect(computerRuntimePath("/opt/himawari/releases/r1", "/opt/himawari/releases/r2/x")).toBe(
      null,
    );
    expect(computerRuntimePath("/opt/himawari/releases/r1", "/etc/passwd")).toBe(null);
  });
});
