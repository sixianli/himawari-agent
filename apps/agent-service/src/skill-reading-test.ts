import { createHash } from "node:crypto";
import {
  isReadWhenItShould,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import {
  type PromptEntry,
  renderPrompt,
  SKILL_DESCRIPTION_BRIEF,
  SKILL_READING_BRIEF,
  TOOL_RESULT_SKILL_CHOICE_INVALID,
  TOOL_RESULT_SKILL_DESCRIPTION_INVALID,
  TOOL_SKILL_CHOICE,
  TOOL_SKILL_DESCRIPTION,
} from "@himawari-agent/prompt-catalog";
import type { ProductionTrials, TrialReport } from "./production-trials.js";
import { SKILL_FILE } from "./skill-catalog.js";
import { readSkillText, type SkillFile, skillText, writeSkillText } from "./skill-package.js";
import { TrialAnswers, type TrialAnswersOptions } from "./trial-answers.js";

export const SKILL_READING_KIND = "skill_reading";
export const SKILL_CHOICE_TOOL = "skill_choice";
export const SKILL_CHOICE_CAPABILITY_REF = "trial.skill.choice";
export const SKILL_DESCRIPTION_TOOL = "skill_description";
export const SKILL_DESCRIPTION_CAPABILITY_REF = "trial.skill.description";
export const SKILL_DESCRIPTION_LIMIT = 1024;

const REWRITES = 2;

const NOTES = {
  SKILL_CHOICE_INVALID: TOOL_RESULT_SKILL_CHOICE_INVALID,
  SKILL_DESCRIPTION_INVALID: TOOL_RESULT_SKILL_DESCRIPTION_INVALID,
} satisfies Record<string, Pick<PromptEntry, "id"> & { readonly text: string }>;

export class SkillReadingToolError extends Error {
  readonly code: keyof typeof NOTES;
  readonly note: string;
  constructor(code: SkillReadingToolError["code"]) {
    super(code);
    this.name = "SkillReadingToolError";
    this.code = code;
    this.note = NOTES[code].text;
  }
}

export interface SkillReadingAnswered {
  readonly saying: string;
  readonly shouldRead: boolean;
  readonly read: boolean | null;
}

export interface SkillReadingResult {
  readonly passes: boolean;
  readonly answers: readonly SkillReadingAnswered[];
  readonly description: string;
  readonly rewritten: number;
}

export interface SkillReadingInput {
  readonly trialId: string;
  readonly name: string;
  readonly title: string;
  readonly files: readonly SkillFile[];
  readonly readFor: readonly string[];
  readonly notFor: readonly string[];
  readonly mayRewrite: boolean;
  readonly budgetMicros: number;
  readonly withinBudget: () => Promise<void>;
}

export type SkillReadingStep =
  | { readonly kind: "wait" }
  | {
      readonly kind: "done";
      readonly result: SkillReadingResult;
      readonly files: readonly SkillFile[];
      readonly spentMicros: number;
    };

export interface SkillReadingTestOptions extends TrialAnswersOptions {
  readonly trials: Pick<ProductionTrials, "start" | "listBySubject" | "of" | "read">;
}

type Stage = "read" | "write";

const hashed = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);
const versionOf = (stage: Stage, round: number) => `${stage}:${round}`;
const keyOf = (trialId: string, version: string) => `${trialId}:${version}`;

export function skillReadingKeys(trialId: string): readonly string[] {
  return Array.from({ length: REWRITES + 1 }, (_, round) =>
    (["read", "write"] as const).map((stage) => keyOf(trialId, versionOf(stage, round))),
  ).flat();
}

function shuffled(input: SkillReadingInput) {
  return [
    ...input.readFor.map((saying) => ({ saying, shouldRead: true })),
    ...input.notFor.map((saying) => ({ saying, shouldRead: false })),
  ].sort((left, right) =>
    hashed(`${input.trialId}:${left.saying}`) < hashed(`${input.trialId}:${right.saying}`) ? -1 : 1,
  );
}

function describedAs(files: readonly SkillFile[], description: string): readonly SkillFile[] {
  const previous = skillText(files);
  const text = writeSkillText({ ...readSkillText(previous), description }, previous);
  return files.map((file) =>
    file.path === SKILL_FILE ? { path: file.path, bytes: new TextEncoder().encode(text) } : file,
  );
}

const choice: RuntimeToolDescriptor = {
  name: SKILL_CHOICE_TOOL,
  capabilityRef: SKILL_CHOICE_CAPABILITY_REF,
  capabilityHandleRef: null,
  alwaysResident: true,
  description: TOOL_SKILL_CHOICE.text,
  parameters: {
    type: "object",
    properties: {
      choices: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          properties: {
            number: { type: "integer", minimum: 1 },
            skill: { type: ["string", "null"] },
          },
          required: ["number", "skill"],
          additionalProperties: false,
        },
      },
    },
    required: ["choices"],
    additionalProperties: false,
  },
};

const description: RuntimeToolDescriptor = {
  name: SKILL_DESCRIPTION_TOOL,
  capabilityRef: SKILL_DESCRIPTION_CAPABILITY_REF,
  capabilityHandleRef: null,
  alwaysResident: true,
  description: TOOL_SKILL_DESCRIPTION.text,
  parameters: {
    type: "object",
    properties: {
      description: { type: "string", minLength: 1, maxLength: SKILL_DESCRIPTION_LIMIT },
    },
    required: ["description"],
    additionalProperties: false,
  },
};

export class SkillReadingTest {
  readonly #options: SkillReadingTestOptions;
  readonly #answers: TrialAnswers;

  constructor(options: SkillReadingTestOptions) {
    this.#options = options;
    this.#answers = new TrialAnswers(SKILL_READING_KIND, options);
  }

  async next(input: SkillReadingInput): Promise<SkillReadingStep> {
    const reports = await this.#options.trials.listBySubject(SKILL_READING_KIND, input.trialId);
    const reportOf = (stage: Stage, round: number) =>
      reports.find(({ subject }) => subject.version === versionOf(stage, round));
    const spentMicros = reports.reduce((sum, report) => sum + report.spentMicros, 0);
    const sayings = shuffled(input);
    let files = input.files;
    for (let round = 0; ; round += 1) {
      const asked = reportOf("read", round);
      if (!asked) {
        await this.#ask(input, files, round, sayings);
        return { kind: "wait" };
      }
      if (!asked.settledAt) return { kind: "wait" };
      const answers = await this.#chosen(asked, input.name, sayings);
      const passes =
        answers.every(({ read }) => read !== null) &&
        isReadWhenItShould(
          answers.map(({ shouldRead, read }) => ({ shouldRead, read: read === true })),
        );
      const done = (): SkillReadingStep => ({
        kind: "done",
        files,
        spentMicros,
        result: {
          passes,
          answers,
          description: readSkillText(skillText(files)).description,
          rewritten: round,
        },
      });
      if (passes || !input.mayRewrite || round >= REWRITES) return done();
      const rewriting = reportOf("write", round);
      if (!rewriting) {
        await this.#rewrite(input, files, round, answers);
        return { kind: "wait" };
      }
      if (!rewriting.settledAt) return { kind: "wait" };
      const said = await this.#answers.said<{ readonly description?: string }>(rewriting.trial);
      if (said?.description === undefined) return done();
      files = describedAs(files, said.description);
    }
  }

  async spending(trialId: string): Promise<readonly TrialReport[]> {
    return this.#options.trials.listBySubject(SKILL_READING_KIND, trialId);
  }

  async descriptors(runId: string): Promise<readonly RuntimeToolDescriptor[]> {
    const found = await this.#stage(runId);
    if (!found) return [];
    return [found.stage === "read" ? choice : description];
  }

  async run(invocation: RuntimeToolInvocation): Promise<unknown> {
    const found = await this.#stage(invocation.runId);
    const { arguments: args, capabilityRef } = invocation;
    if (capabilityRef === SKILL_CHOICE_CAPABILITY_REF) {
      const choices = args["choices"];
      if (
        found?.stage !== "read" ||
        !Array.isArray(choices) ||
        !choices.every((entry) => {
          const { number, skill } = (entry ?? {}) as Record<string, unknown>;
          return Number.isSafeInteger(number) && (skill === null || typeof skill === "string");
        })
      )
        throw new SkillReadingToolError("SKILL_CHOICE_INVALID");
      await this.#answers.say(found.trial, { choices });
      return { recorded: true };
    }
    const written = args["description"];
    if (
      found?.stage !== "write" ||
      capabilityRef !== SKILL_DESCRIPTION_CAPABILITY_REF ||
      typeof written !== "string" ||
      written.trim() === "" ||
      [...written].length > SKILL_DESCRIPTION_LIMIT
    )
      throw new SkillReadingToolError("SKILL_DESCRIPTION_INVALID");
    await this.#answers.say(found.trial, { description: written.replace(/\s+/gu, " ").trim() });
    return { recorded: true };
  }

  async #stage(runId: string): Promise<{ trial: string; stage: Stage } | undefined> {
    const found = await this.#answers.answering(runId);
    if (!found) return undefined;
    return { trial: found.trial, stage: found.version.startsWith("read:") ? "read" : "write" };
  }

  async #ask(
    input: SkillReadingInput,
    files: readonly SkillFile[],
    round: number,
    sayings: readonly { readonly saying: string }[],
  ): Promise<void> {
    await this.#start(input, "read", round, files, {
      text: renderPrompt(SKILL_READING_BRIEF, {
        sayings: sayings.map(({ saying }, index) => `${index + 1}. ${saying}`).join("\n"),
      }),
    });
  }

  async #rewrite(
    input: SkillReadingInput,
    files: readonly SkillFile[],
    round: number,
    answers: readonly SkillReadingAnswered[],
  ): Promise<void> {
    const wrong = (shouldRead: boolean) =>
      answers
        .filter((answer) => answer.shouldRead === shouldRead && answer.read !== shouldRead)
        .map(({ saying }) => `- ${saying}`)
        .join("\n") || "（没有）";
    await this.#start(input, "write", round, files, {
      text: renderPrompt(SKILL_DESCRIPTION_BRIEF, {
        skill: skillText(files),
        missed: wrong(true),
        mistaken: wrong(false),
      }),
    });
  }

  async #start(
    input: SkillReadingInput,
    stage: Stage,
    round: number,
    files: readonly SkillFile[],
    brief: { readonly text: string },
  ): Promise<void> {
    await input.withinBudget();
    const version = versionOf(stage, round);
    await this.#options.trials.start({
      key: keyOf(input.trialId, version),
      kind: SKILL_READING_KIND,
      subject: { ref: input.trialId, version },
      title: input.title,
      brief,
      budgetMicros: input.budgetMicros,
      skill: { name: input.name, files },
    });
  }

  async #chosen(
    report: TrialReport,
    name: string,
    sayings: readonly { readonly saying: string; readonly shouldRead: boolean }[],
  ): Promise<readonly SkillReadingAnswered[]> {
    const said = await this.#answers.said<{
      readonly choices?: readonly { readonly number: number; readonly skill: string | null }[];
    }>(report.trial);
    return sayings.map(({ saying, shouldRead }, index) => {
      const chosen = said?.choices?.find(({ number }) => number === index + 1);
      return { saying, shouldRead, read: chosen ? chosen.skill === name : null };
    });
  }
}
