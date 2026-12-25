export const SKILL_TRIAL_TASKS = 2;
export const SKILL_TRIAL_CHECKS_LIMIT = 20;
export const SKILL_TRIAL_SAYINGS_LEAST = 2;
export const SKILL_TRIAL_SAYINGS_LIMIT = 5;
const TASK_TEXT_LIMIT = 4000;
const CHECK_TEXT_LIMIT = 200;
const QUOTE_LIMIT = 2000;
const SAYING_LIMIT = 200;

export interface SkillTrialTask {
  readonly id: string;
  readonly objective: string;
  readonly materials: string;
  readonly deliver: string;
}

export interface SkillTrialCheck {
  readonly id: string;
  readonly text: string;
  readonly quote: string;
}

export interface SkillTrialTaskPlan {
  readonly tasks: readonly SkillTrialTask[];
  readonly checks: readonly SkillTrialCheck[];
  readonly readFor: readonly string[];
  readonly notFor: readonly string[];
}

export class SkillTrialPlanError extends Error {
  readonly problem: string;
  constructor(problem: string) {
    super("SKILL_TRIAL_PLAN_INVALID");
    this.name = "SkillTrialPlanError";
    this.problem = problem;
  }
}

type Fields = Readonly<Record<string, unknown>>;

const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });

export const SKILL_TRIAL_PLAN_SCHEMA = {
  type: "object",
  properties: {
    tasks: {
      type: "array",
      minItems: SKILL_TRIAL_TASKS,
      maxItems: SKILL_TRIAL_TASKS,
      items: {
        type: "object",
        properties: {
          objective: text(TASK_TEXT_LIMIT),
          materials: text(TASK_TEXT_LIMIT),
          deliver: text(TASK_TEXT_LIMIT),
        },
        required: ["objective", "materials", "deliver"],
        additionalProperties: false,
      },
    },
    checks: {
      type: "array",
      minItems: 1,
      maxItems: SKILL_TRIAL_CHECKS_LIMIT,
      items: {
        type: "object",
        properties: { text: text(CHECK_TEXT_LIMIT), quote: text(QUOTE_LIMIT) },
        required: ["text", "quote"],
        additionalProperties: false,
      },
    },
    readFor: {
      type: "array",
      items: text(SAYING_LIMIT),
      minItems: SKILL_TRIAL_SAYINGS_LEAST,
      maxItems: SKILL_TRIAL_SAYINGS_LIMIT,
    },
    notFor: {
      type: "array",
      items: text(SAYING_LIMIT),
      minItems: SKILL_TRIAL_SAYINGS_LEAST,
      maxItems: SKILL_TRIAL_SAYINGS_LIMIT,
    },
  },
  required: ["tasks", "checks", "readFor", "notFor"],
  additionalProperties: false,
} as const;

function refuse(problem: string): never {
  throw new SkillTrialPlanError(problem);
}

function fields(value: unknown, known: readonly string[], where: string): Fields {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    refuse(`${where} 要写成对象`);
  const extra = Object.keys(value).find((key) => !known.includes(key));
  if (extra !== undefined) refuse(`${where} 不收 ${extra}`);
  return value as Fields;
}

function words(value: unknown, limit: number, where: string): string {
  const written = typeof value === "string" ? value.trim() : "";
  if (written === "" || [...written].length > limit) refuse(`${where} 是空的或超过 ${limit} 字`);
  return written;
}

function list(value: unknown, least: number, most: number, where: string): readonly unknown[] {
  if (!Array.isArray(value) || value.length < least || value.length > most)
    refuse(least === most ? `${where} 要正好 ${least} 个` : `${where} 要 ${least} 到 ${most} 个`);
  return value;
}

function distinct(values: readonly string[], where: string): readonly string[] {
  if (new Set(values).size !== values.length) refuse(`${where} 里有重复的`);
  return values;
}

export function readSkillTrialPlan(value: unknown): SkillTrialTaskPlan {
  const plan = fields(value, Object.keys(SKILL_TRIAL_PLAN_SCHEMA.properties), "trial");
  const tasks = list(plan["tasks"], SKILL_TRIAL_TASKS, SKILL_TRIAL_TASKS, "tasks").map(
    (entry, index) => {
      const task = fields(entry, ["objective", "materials", "deliver"], "tasks 的每一项");
      return {
        id: `task-${index + 1}`,
        objective: words(task["objective"], TASK_TEXT_LIMIT, "objective"),
        materials: words(task["materials"], TASK_TEXT_LIMIT, "materials"),
        deliver: words(task["deliver"], TASK_TEXT_LIMIT, "deliver"),
      };
    },
  );
  distinct(
    tasks.map(({ objective, materials }) => JSON.stringify([objective, materials])),
    "tasks",
  );
  const checks = list(plan["checks"], 1, SKILL_TRIAL_CHECKS_LIMIT, "checks").map((entry, index) => {
    const check = fields(entry, ["text", "quote"], "checks 的每一项");
    return {
      id: `check-${index + 1}`,
      text: words(check["text"], CHECK_TEXT_LIMIT, "checks 的 text"),
      quote: words(check["quote"], QUOTE_LIMIT, "checks 的 quote"),
    };
  });
  distinct(
    checks.map((check) => check.text),
    "checks",
  );
  const sayings = (key: "readFor" | "notFor") =>
    list(plan[key], SKILL_TRIAL_SAYINGS_LEAST, SKILL_TRIAL_SAYINGS_LIMIT, key).map((entry) =>
      words(entry, SAYING_LIMIT, key),
    );
  const readFor = sayings("readFor");
  const notFor = sayings("notFor");
  distinct([...readFor, ...notFor], "readFor 和 notFor");
  return Object.freeze({ tasks, checks, readFor, notFor });
}
