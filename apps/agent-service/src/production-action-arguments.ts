import type { ToolFailureCode } from "@himawari-agent/application/tool-failures";
export type ArgumentFault = "missing" | "not_for_this_action" | "not_allowed_value" | "used_twice";

export interface ArgumentProblem {
  readonly field: string;
  readonly problem: ArgumentFault;
}

export type NamedProblems = readonly [ArgumentProblem, ...ArgumentProblem[]];

export interface ActionFields {
  readonly required: readonly string[];
  readonly optional: readonly string[];
}

export interface ToolRejection {
  readonly errorCode: ToolFailureCode;
  readonly note: string;
  readonly problems?: readonly ArgumentProblem[];
  readonly open?: string;
  readonly lines?: readonly string[];
}

export class ActionArgumentsError extends Error {
  readonly code = "INPUT_INVALID";
  readonly problems: readonly ArgumentProblem[];

  constructor(problems: readonly ArgumentProblem[]) {
    super("INPUT_INVALID");
    this.name = "ActionArgumentsError";
    this.problems = problems;
  }
}

export const wrongArgument = (field: string, problem: ArgumentFault) =>
  new ActionArgumentsError([{ field, problem }]);

const blank = (value: unknown) =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && value.trim() === "") ||
  (Array.isArray(value) && value.length === 0);

export function unknownArguments(
  args: Readonly<Record<string, unknown>>,
  known: readonly string[],
): readonly ArgumentProblem[] {
  return Object.keys(args)
    .filter((field) => !known.includes(field))
    .map((field) => ({ field, problem: "not_for_this_action" }));
}

export const wrongField = (field: string, value: unknown): ArgumentProblem => ({
  field,
  problem: blank(value) ? "missing" : "not_allowed_value",
});

export function missingArguments(
  args: Readonly<Record<string, unknown>>,
  fields: readonly string[],
): readonly ArgumentProblem[] {
  return fields
    .filter((field) => blank(args[field]))
    .map((field) => ({ field, problem: "missing" }));
}

export const unfitArgument = (field: string, value: unknown) =>
  wrongArgument(
    field,
    missingArguments({ [field]: value }, [field]).length > 0 ? "missing" : "not_allowed_value",
  );

export function onlyArguments(args: Readonly<Record<string, unknown>>, allowed: readonly string[]) {
  const problems = Object.keys(args)
    .filter((field) => !allowed.includes(field))
    .map((field) => ({ field, problem: "not_for_this_action" as const }));
  if (problems.length > 0) throw new ActionArgumentsError(problems);
}

export function actionArguments<Action extends string>(
  given: Readonly<Record<string, unknown>>,
  actions: Readonly<Record<Action, ActionFields>>,
): { readonly action: Action; readonly args: Readonly<Record<string, unknown>> } {
  const { action, ...args } = given;
  if (typeof action !== "string" || !Object.hasOwn(actions, action))
    throw wrongArgument("action", "not_allowed_value");
  const { required, optional } = actions[action as Action];
  const known = [...required, ...optional];
  const problems: readonly ArgumentProblem[] = [
    ...missingArguments(args, required),
    ...unknownArguments(args, known),
  ];
  if (problems.length > 0) throw new ActionArgumentsError(problems);
  return { action: action as Action, args };
}

export const argumentProblems = (error: unknown) =>
  error instanceof ActionArgumentsError ? { problems: error.problems } : {};
