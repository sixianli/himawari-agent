import type {
  NamedSkill,
  NamedSkillPort,
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
} from "@himawari-agent/application";
import {
  TOOL_RESULT_SKILL_DIGEST,
  TOOL_RESULT_SKILL_INVALID,
  TOOL_RESULT_SKILL_NO_COMMANDS,
  TOOL_RESULT_SKILL_NOT_PLACED,
  TOOL_RESULT_SKILL_UNKNOWN,
  TOOL_SKILL,
  TOOL_SKILL_ACTION,
  TOOL_SKILL_NAME,
} from "@himawari-agent/prompt-catalog";
import {
  type ProductionSkillBook,
  type SkillContent,
  SkillDigestError,
  type SkillListing,
} from "./production-skill-book.js";
import type { ProductionTrials, TrialSkill } from "./production-trials.js";
import { SKILL_FILE } from "./skill-catalog.js";
import { type SkillFile, skillText } from "./skill-package.js";

export const SKILL_CAPABILITY_REF = "skill.read";
export const SKILL_ACTIONS = ["describe", "read"] as const;

const NOT_FOR_THE_MODEL = new Set([SKILL_FILE, "selftest.sh"]);
const FILE_LISTING_LIMIT = 50;

const NOTES = {
  SKILL_UNKNOWN: TOOL_RESULT_SKILL_UNKNOWN,
  SKILL_INPUT_INVALID: TOOL_RESULT_SKILL_INVALID,
  SKILL_DIGEST_MISMATCH: TOOL_RESULT_SKILL_DIGEST,
};

export class SkillToolError extends Error {
  readonly code: keyof typeof NOTES;
  readonly note: string;
  constructor(code: SkillToolError["code"]) {
    super(code);
    this.name = "SkillToolError";
    this.code = code;
    this.note = NOTES[code].text;
  }
}

export function skillToolDescriptors(): readonly RuntimeToolDescriptor[] {
  return [
    {
      name: "skill",
      capabilityRef: SKILL_CAPABILITY_REF,
      capabilityHandleRef: null,
      alwaysResident: true,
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

function listedFiles(files: readonly SkillFile[]): readonly string[] {
  return files
    .map((file) => file.path)
    .filter((file) => !NOT_FOR_THE_MODEL.has(file))
    .sort((left, right) => (left < right ? -1 : 1))
    .slice(0, FILE_LISTING_LIMIT);
}

export interface SkillPlacement {
  readonly runId: string;
  readonly name: string;
  readonly digest: string;
  readonly files: readonly SkillFile[];
  readonly deadlineAt: string | undefined;
}

export interface ProductionSkillToolsOptions {
  readonly book: ProductionSkillBook;
  readonly commandPath: (hostDirectory: string) => Promise<string | null>;
  readonly place: (input: SkillPlacement) => Promise<string | null>;
  readonly now: () => string;
  readonly trials?: Pick<ProductionTrials, "skillIn" | "noteSkillRead">;
  readonly onPlaceFailure?: (error: unknown) => void;
}

interface ReadableSkill {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly version: number | null;
  readonly bundled: SkillListing["bundled"];
}

const readableTrial = ({ name, title, description }: TrialSkill): ReadableSkill => ({
  name,
  title,
  description,
  version: null,
  bundled: null,
});

interface PlacedSkill {
  readonly directory: string | null;
  readonly note?: string;
}

export class ProductionSkillTools implements NamedSkillPort {
  readonly #options: ProductionSkillToolsOptions;

  constructor(options: ProductionSkillToolsOptions) {
    this.#options = options;
  }

  async #placed(
    invocation: RuntimeToolInvocation,
    skill: ReadableSkill,
    content: { readonly files: readonly SkillFile[]; readonly digest: string },
  ): Promise<PlacedSkill> {
    if (skill.version === null && skill.bundled) {
      const directory = await this.#options.commandPath(skill.bundled.directory);
      return { directory, ...(directory ? {} : { note: TOOL_RESULT_SKILL_NO_COMMANDS.text }) };
    }
    if (!content.files.some((file) => file.path !== SKILL_FILE)) return { directory: null };
    try {
      const directory = await this.#options.place({
        runId: invocation.runId,
        name: skill.name,
        digest: content.digest,
        files: content.files,
        deadlineAt: invocation.executionDeadlineAt,
      });
      return { directory, ...(directory ? {} : { note: TOOL_RESULT_SKILL_NO_COMMANDS.text }) };
    } catch (error) {
      this.#options.onPlaceFailure?.(error);
      return { directory: null, note: TOOL_RESULT_SKILL_NOT_PLACED.text };
    }
  }

  async run(invocation: RuntimeToolInvocation): Promise<unknown> {
    if (invocation.capabilityRef !== SKILL_CAPABILITY_REF)
      throw new SkillToolError("SKILL_INPUT_INVALID");
    const input = invocation.arguments;
    const keys = Object.keys(input);
    const action = input["action"];
    const { book, trials } = this.#options;
    const trial = await trials?.skillIn(invocation.runId);
    const tried = trial?.skill ?? undefined;
    if (action === "describe") {
      if (keys.some((key) => key !== "action")) throw new SkillToolError("SKILL_INPUT_INVALID");
      const usable: readonly ReadableSkill[] = await book.usable();
      const listed = [
        ...usable.filter((skill) => skill.name !== trial?.name),
        ...(tried ? [readableTrial(tried)] : []),
      ].sort((left, right) => (left.name < right.name ? -1 : 1));
      return {
        skills: listed.map(({ name, title, description, version }) => ({
          name,
          title,
          description,
          ...(version === null ? {} : { version }),
        })),
      };
    }
    const name = input["name"];
    if (
      action !== "read" ||
      typeof name !== "string" ||
      keys.some((key) => key !== "action" && key !== "name")
    )
      throw new SkillToolError("SKILL_INPUT_INVALID");
    const isTried = tried?.name === name;
    const kept = trial?.name === name ? undefined : await book.find(name);
    if (!isTried && !kept?.enabled) throw new SkillToolError("SKILL_UNKNOWN");
    const skill: ReadableSkill = tried && isTried ? readableTrial(tried) : (kept as SkillListing);
    const content = tried && isTried ? tried : await this.#content(kept as SkillListing);
    const { directory, note } = await this.#placed(invocation, skill, content);
    if (isTried) await trials?.noteSkillRead(invocation.runId);
    if (!trial)
      await book.recordRead({
        name,
        version: skill.version,
        runId: invocation.runId,
        toolCallId: invocation.toolCallId,
        now: this.#options.now(),
      });
    return {
      name: skill.name,
      title: skill.title,
      ...(skill.version === null ? {} : { version: skill.version }),
      directory,
      files: listedFiles(content.files),
      ...(note === undefined ? {} : { note }),
      content: skillText(content.files),
    };
  }

  async readNamedSkill(input: {
    readonly name: string;
    readonly runId: string;
  }): Promise<NamedSkill | undefined> {
    const { book } = this.#options;
    const skill = await book.find(input.name);
    if (!skill?.enabled || skill.broken) return undefined;
    let content: SkillContent;
    try {
      content = await this.#content(skill);
    } catch (error) {
      if (error instanceof SkillToolError) return undefined;
      throw error;
    }
    await book.recordRead({
      name: skill.name,
      version: skill.version,
      runId: input.runId,
      toolCallId: `named:${skill.name}`,
      now: this.#options.now(),
    });
    return { text: skillText(content.files), files: listedFiles(content.files) };
  }

  async #content(skill: SkillListing): Promise<SkillContent> {
    const { book } = this.#options;
    try {
      if (skill.version === null && skill.bundled) return await book.bundledContent(skill.bundled);
      const version =
        skill.skill && skill.version !== null
          ? await book.version(skill.skill.id, skill.version)
          : undefined;
      if (!version) throw new SkillDigestError();
      return await book.content(version);
    } catch (error) {
      if (error instanceof SkillDigestError) throw new SkillToolError("SKILL_DIGEST_MISMATCH");
      throw error;
    }
  }
}
