import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { RuntimeToolDescriptor, RuntimeToolInvocation } from "@himawari-agent/application";
import {
  renderPrompt,
  CHAT_CAPABILITIES_SKILLS,
  TOOL_RESULT_SKILL_INVALID,
  TOOL_RESULT_SKILL_NO_COMMANDS,
  TOOL_RESULT_SKILL_UNKNOWN,
  TOOL_SKILL,
  TOOL_SKILL_ACTION,
  TOOL_SKILL_NAME,
} from "@himawari-agent/prompt-catalog";
import { loadPiSkillDirectory } from "@himawari-agent/runtime-pi";

export const SKILL_CAPABILITY_REF = "skill.read";
export const SKILL_ACTIONS = ["describe", "read"] as const;
export const SKILLS_DIRECTORY = fileURLToPath(new URL("./skills/", import.meta.url));

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const SKILL_FILE = "SKILL.md";
const NOT_FOR_THE_MODEL = new Set([SKILL_FILE, "selftest.sh"]);
const FILE_LISTING_LIMIT = 50;

export interface SkillCatalogEntry {
  readonly name: string;
  readonly description: string;
  readonly directory: string;
}

export class SkillCatalogError extends Error {
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super(`SKILL_CATALOG_INVALID ${problems.join("; ")}`);
    this.name = "SkillCatalogError";
    this.problems = problems;
  }
}

export class SkillToolError extends Error {
  readonly code: "SKILL_INPUT_INVALID" | "SKILL_UNKNOWN";
  readonly note: string;
  constructor(code: SkillToolError["code"]) {
    super(code);
    this.name = "SkillToolError";
    this.code = code;
    this.note =
      code === "SKILL_UNKNOWN" ? TOOL_RESULT_SKILL_UNKNOWN.text : TOOL_RESULT_SKILL_INVALID.text;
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
        description: skill.description.trim(),
        directory: skill.directory,
      }),
    ),
  );
}

export function skillIndexText(catalog: readonly SkillCatalogEntry[]): string {
  return renderPrompt(CHAT_CAPABILITIES_SKILLS, {
    skills: catalog.map((skill) => `  - ${skill.name}：${skill.description}`).join("\n"),
  });
}

export function skillToolDescriptors(): readonly RuntimeToolDescriptor[] {
  return [
    {
      name: "skill",
      capabilityRef: SKILL_CAPABILITY_REF,
      capabilityHandleRef: null,
      description: TOOL_SKILL.text,
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: [...SKILL_ACTIONS], description: TOOL_SKILL_ACTION.text },
          name: { type: "string", description: TOOL_SKILL_NAME.text },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
  ];
}

export interface ProductionSkillToolsOptions {
  readonly catalog: readonly SkillCatalogEntry[];
  readonly commandPath: (hostDirectory: string) => Promise<string | null>;
}

async function listFiles(directory: string): Promise<readonly string[]> {
  const files: string[] = [];
  const walk = async (current: string): Promise<void> => {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      if (files.length >= FILE_LISTING_LIMIT) return;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) {
        const relative = path.relative(directory, full).split(path.sep).join("/");
        if (!NOT_FOR_THE_MODEL.has(relative)) files.push(relative);
      }
    }
  };
  await walk(directory);
  return files;
}

export class ProductionSkillTools {
  readonly #options: ProductionSkillToolsOptions;

  constructor(options: ProductionSkillToolsOptions) {
    this.#options = options;
  }

  async run(invocation: RuntimeToolInvocation): Promise<unknown> {
    if (invocation.capabilityRef !== SKILL_CAPABILITY_REF)
      throw new SkillToolError("SKILL_INPUT_INVALID");
    const input = invocation.arguments;
    const keys = Object.keys(input);
    const action = input["action"];
    if (action === "describe") {
      if (keys.some((key) => key !== "action")) throw new SkillToolError("SKILL_INPUT_INVALID");
      return {
        skills: this.#options.catalog.map(({ name, description }) => ({ name, description })),
      };
    }
    const name = input["name"];
    if (
      action !== "read" ||
      typeof name !== "string" ||
      keys.some((key) => key !== "action" && key !== "name")
    )
      throw new SkillToolError("SKILL_INPUT_INVALID");
    const skill = this.#options.catalog.find((entry) => entry.name === name);
    if (!skill) throw new SkillToolError("SKILL_UNKNOWN");
    const [content, files, directory] = await Promise.all([
      readFile(path.join(skill.directory, SKILL_FILE), "utf8"),
      listFiles(skill.directory),
      this.#options.commandPath(skill.directory),
    ]);
    return {
      name: skill.name,
      directory,
      files,
      ...(directory === null ? { note: TOOL_RESULT_SKILL_NO_COMMANDS.text } : {}),
      content,
    };
  }
}
