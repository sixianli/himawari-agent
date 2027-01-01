import { APP_TOOL_CALL_QUESTION, APP_TOOL_QUESTION } from "@himawari-agent/prompt-catalog";
import type { JudgmentAnswer, JudgmentPort } from "../ports/judgment.js";
import { assertJudgmentDataFits } from "./judgment-data.js";

export const APP_TOOL_EFFECTS = Object.freeze(["look", "own", "outside"] as const);
export type AppToolEffect = (typeof APP_TOOL_EFFECTS)[number];

export const APP_TOOL_READINGS = Object.freeze([...APP_TOOL_EFFECTS, "depends"] as const);
export type AppToolReading = (typeof APP_TOOL_READINGS)[number];

export const APP_TOOL_QUESTION_TEXT = APP_TOOL_QUESTION.text;

export interface AppToolDefinition {
  readonly app: string;
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export class AppToolJudgment {
  readonly #judge: Pick<JudgmentPort, "judge">;

  constructor(judge: Pick<JudgmentPort, "judge">) {
    this.#judge = judge;
  }

  async read(
    definition: AppToolDefinition,
    signal?: AbortSignal,
  ): Promise<JudgmentAnswer<AppToolReading>> {
    const { app, name, description, inputSchema } = definition;
    const data = { app, name, description, inputSchema };
    assertJudgmentDataFits(data);
    return this.#judge.judge(
      { kind: "appTool", instructions: APP_TOOL_QUESTION.text, choices: APP_TOOL_READINGS, data },
      signal,
    );
  }

  async readCall(
    definition: AppToolDefinition,
    values: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<JudgmentAnswer<AppToolEffect>> {
    const { app, name, description } = definition;
    const data = { app, name, description, arguments: values };
    assertJudgmentDataFits(data);
    return this.#judge.judge(
      {
        kind: "appTool",
        instructions: APP_TOOL_CALL_QUESTION.text,
        choices: APP_TOOL_EFFECTS,
        data,
      },
      signal,
    );
  }
}
