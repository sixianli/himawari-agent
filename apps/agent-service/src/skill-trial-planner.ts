import type { RuntimeToolDescriptor, RuntimeToolInvocation } from "@himawari-agent/application";
import {
  renderPrompt,
  SKILL_PLANNING_BRIEF,
  TOOL_RESULT_SKILL_TRIAL_PLAN_INVALID,
  TOOL_SKILL_TRIAL_PLAN,
} from "@himawari-agent/prompt-catalog";
import type { ProductionTrials, TrialReport } from "./production-trials.js";
import { type SkillFile, skillText } from "./skill-package.js";
import {
  readSkillTrialPlan,
  SKILL_TRIAL_PLAN_SCHEMA,
  SkillTrialPlanError,
  type SkillTrialTaskPlan,
} from "./skill-trial-plan.js";
import { TrialAnswers, type TrialAnswersOptions } from "./trial-answers.js";

export const SKILL_PLANNING_KIND = "skill_planning";
export const SKILL_TRIAL_PLAN_TOOL = "skill_trial_plan";
export const SKILL_TRIAL_PLAN_CAPABILITY_REF = "trial.skill.plan";
export const SKILL_UNTRIED_LIMIT = 300;

export class SkillPlanningToolError extends Error {
  readonly code = "SKILL_TRIAL_PLAN_INVALID";
  readonly note: string;
  constructor(problem: string) {
    super("SKILL_TRIAL_PLAN_INVALID");
    this.name = "SkillPlanningToolError";
    this.note = `${TOOL_RESULT_SKILL_TRIAL_PLAN_INVALID.text}（${problem}）`;
  }
}

export interface SkillPlanningInput {
  readonly trialId: string;
  readonly name: string;
  readonly title: string;
  readonly files: readonly SkillFile[];
  readonly budgetMicros: number;
  readonly withinBudget: () => Promise<void>;
}

export type SkillPlanning =
  | { readonly plan: SkillTrialTaskPlan }
  | { readonly plan: null; readonly untried: string | null };

export type SkillPlanningStep =
  | { readonly kind: "wait" }
  | { readonly kind: "done"; readonly planned: SkillPlanning; readonly spentMicros: number };

export interface SkillTrialPlannerOptions extends TrialAnswersOptions {
  readonly trials: Pick<ProductionTrials, "start" | "listBySubject" | "of" | "read">;
  readonly skillOf: (trialId: string) => Promise<readonly SkillFile[] | undefined>;
}

const VERSION = "1";
export const skillPlanningKey = (trialId: string) => `${trialId}:planning`;
const squeezed = (text: string) => text.replace(/\s+/gu, " ").trim();

const descriptor: RuntimeToolDescriptor = {
  name: SKILL_TRIAL_PLAN_TOOL,
  capabilityRef: SKILL_TRIAL_PLAN_CAPABILITY_REF,
  capabilityHandleRef: null,
  alwaysResident: true,
  description: TOOL_SKILL_TRIAL_PLAN.text,
  parameters: {
    type: "object",
    properties: {
      trial: SKILL_TRIAL_PLAN_SCHEMA,
      untried: { type: "string", minLength: 1, maxLength: SKILL_UNTRIED_LIMIT },
    },
    additionalProperties: false,
  },
};

function plannedIn(args: Readonly<Record<string, unknown>>, skill: string): SkillPlanning {
  const { trial, untried } = args;
  if ((trial === undefined) === (untried === undefined))
    throw new SkillPlanningToolError("trial 和 untried 写一个");
  if (trial === undefined) {
    const reason = typeof untried === "string" ? untried.trim() : "";
    if (reason === "" || [...reason].length > SKILL_UNTRIED_LIMIT)
      throw new SkillPlanningToolError(`untried 是空的或超过 ${SKILL_UNTRIED_LIMIT} 字`);
    return { plan: null, untried: reason };
  }
  try {
    const plan = readSkillTrialPlan(trial);
    const words = squeezed(skill);
    const made = plan.checks.find(({ quote }) => !words.includes(squeezed(quote)));
    if (made) throw new SkillPlanningToolError(`技能全文里没有这句：${made.quote}`);
    return { plan };
  } catch (error) {
    if (error instanceof SkillTrialPlanError) throw new SkillPlanningToolError(error.problem);
    throw error;
  }
}

export class SkillTrialPlanner {
  readonly #options: SkillTrialPlannerOptions;
  readonly #answers: TrialAnswers;

  constructor(options: SkillTrialPlannerOptions) {
    this.#options = options;
    this.#answers = new TrialAnswers(SKILL_PLANNING_KIND, options);
  }

  async next(input: SkillPlanningInput): Promise<SkillPlanningStep> {
    const asked = (await this.spending(input.trialId)).at(-1);
    if (!asked) {
      await input.withinBudget();
      await this.#options.trials.start({
        key: skillPlanningKey(input.trialId),
        kind: SKILL_PLANNING_KIND,
        subject: { ref: input.trialId, version: VERSION },
        title: input.title,
        brief: {
          text: renderPrompt(SKILL_PLANNING_BRIEF, {
            skill: skillText(input.files),
            files: input.files.map(({ path }) => `- ${path}`).join("\n"),
          }),
        },
        budgetMicros: input.budgetMicros,
        skill: { name: input.name, files: null },
      });
      return { kind: "wait" };
    }
    if (!asked.settledAt) return { kind: "wait" };
    const planned = await this.#answers.said<SkillPlanning>(asked.trial);
    return {
      kind: "done",
      planned: planned ?? { plan: null, untried: null },
      spentMicros: asked.spentMicros,
    };
  }

  async spending(trialId: string): Promise<readonly TrialReport[]> {
    return this.#options.trials.listBySubject(SKILL_PLANNING_KIND, trialId);
  }

  async descriptors(runId: string): Promise<readonly RuntimeToolDescriptor[]> {
    return (await this.#answers.answering(runId)) ? [descriptor] : [];
  }

  async run({ runId, arguments: args }: RuntimeToolInvocation): Promise<unknown> {
    const answering = await this.#answers.answering(runId);
    if (!answering) throw new SkillPlanningToolError("现在不用出题");
    const report = await this.#options.trials.read(answering.trial);
    const files = report && (await this.#options.skillOf(report.subject.ref));
    if (!files) throw new SkillPlanningToolError("技能已经不在了");
    await this.#answers.say(answering.trial, plannedIn(args, skillText(files)));
    return { recorded: true };
  }
}
