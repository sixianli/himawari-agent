export interface ToolUse {
  readonly id: string;
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
}
export interface ProjectTalkQuestion {
  readonly id: string;
  readonly message: string;
  readonly turns?: readonly { readonly say: string }[];
  readonly expect: Readonly<Record<string, unknown>>;
}
export const PROJECT_TOOL_NAME: string;
export function toolUsesIn(request: unknown): readonly ToolUse[];
export function datasetProblems(dataset: unknown): readonly string[];
export function sentencesIn(text: string): number;
export function plannedLines(toolUses: readonly ToolUse[]): readonly Record<string, unknown>[];
export function scoreProjectTalk(
  question: Pick<ProjectTalkQuestion, "expect">,
  outcome: {
    readonly ending: string;
    readonly answers: readonly string[];
    readonly projects: readonly { readonly orders: number }[];
    readonly talk: {
      readonly words: number;
      readonly wordsPerProject: readonly number[];
      readonly questions: number;
    };
    readonly toolUses: readonly ToolUse[];
  },
): { readonly ok: boolean; readonly reasons: readonly string[] };
