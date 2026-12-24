import type { ToolUsageStats } from "@himawari-agent/application";
import { NO_TOOL_USAGE } from "../../fixtures/tool-loading.ts";
import type { AnswerCase, AnswerDataset } from "../answer-eval/cases.ts";
import type { JudgeRule, ReasoningJudge } from "../answer-eval/judge.ts";
import { liveConfiguration, runTrial, type TrialUsage } from "../answer-eval/live-harness.ts";
import {
  createMagpieLiveConfiguration,
  type MagpieLiveModel,
} from "../fixtures/openrouter-live-configuration.ts";
import { gradeToolUse, type ToolUseVerdict } from "./grade.ts";
import { proactiveMails, type ToolUseQuestion, type ToolUseQuestionFile } from "./questions.ts";
import { openToolUseWorld, TOOL_USE_RUN_ID, type ToolUseWorld } from "./tools.ts";

export interface ToolUseTrial {
  readonly verdict: ToolUseVerdict;
  readonly outcome: string;
  readonly errorCode: string | null;
  readonly steps: readonly unknown[];
}

function asCase(question: ToolUseQuestion): AnswerCase {
  return {
    id: question.id,
    scenario: "state_discipline",
    title: question.title,
    prompt: question.message,
    ...(question.history ? { history: question.history } : {}),
    ...(question.memories ? { memories: question.memories } : {}),
    ...(question.files ? { files: question.files } : {}),
    ...(question.web ? { toolResults: question.web } : {}),
    answer: {} as AnswerCase["answer"],
    judgeRules: [],
  };
}

export function judgeEvidence(question: ToolUseQuestion): string {
  const remembered = (question.memories ?? []).map(({ text }) => text);
  return [
    ...(remembered.length > 0 ? [`Himawari 记得：${remembered.join("；")}`] : []),
    ...(question.history ?? []).map(
      (turn) => `${turn.role === "user" ? "主人" : "Himawari"}：${turn.text}`,
    ),
    `主人：${question.message}`,
  ].join("\n");
}

function asDataset(file: ToolUseQuestionFile): AnswerDataset {
  return {
    schemaVersion: 1,
    datasetVersion: "tool-use",
    today: file.today,
    timeZone: file.timeZone,
    sharedMemories: [],
    judgeRules: [],
    cases: [],
  };
}

export async function runToolUseTrial(input: {
  readonly file: ToolUseQuestionFile;
  readonly question: ToolUseQuestion;
  readonly trial: number;
  readonly root: string;
  readonly modelBaseUrl: string;
  readonly model?: MagpieLiveModel;
  readonly toolUsage?: ToolUsageStats;
  readonly secret: () => Promise<string>;
  readonly usage: TrialUsage;
  readonly overLimit: () => boolean;
  readonly judge?: { readonly reasoning: ReasoningJudge; readonly rules: readonly JudgeRule[] };
}): Promise<ToolUseTrial> {
  const { file, question } = input;
  let world: ToolUseWorld | undefined;
  try {
    const result = await runTrial({
      dataset: asDataset(file),
      item: asCase(question),
      root: input.root,
      trial: input.trial,
      secret: input.secret,
      usage: input.usage,
      overLimit: input.overLimit,
      runId: TOOL_USE_RUN_ID,
      toolUsage: input.toolUsage ?? NO_TOOL_USAGE,
      configuration: (stateRoot) =>
        liveConfiguration(
          createMagpieLiveConfiguration(stateRoot, input.modelBaseUrl, input.model),
        ),
      tools: async ({ configuration, workspaceRoot, steps, fixture }) => {
        world = await openToolUseWorld({
          configuration,
          steps,
          fixture: fixture(),
          workspaceRoot,
          ...(question.memories ? { memories: question.memories } : {}),
          now: file.today,
          timeZone: file.timeZone,
          mailbox: proactiveMails(question.mailbox ?? []),
          reminders: question.reminders ?? [],
          ownerMessage: question.message,
          ...(question.pastRounds ? { pastRounds: question.pastRounds } : {}),
          ...(question.conversationFiles ? { conversationFiles: question.conversationFiles } : {}),
        });
        return world.tools;
      },
    });
    if (!world) throw new Error("TOOL_USE_WORLD_NOT_OPENED");
    const verdict = await gradeToolUse(question, {
      transcript: result.transcript,
      workspaceRoot: result.workspaceRoot,
      reminders: await world.reminders(),
      mail: [...world.sentMail, ...(await world.mailApprovals())],
      unwiredCalls: world.unwiredCalls,
      timeZone: file.timeZone,
      ...(input.judge ? { judge: { ...input.judge, evidence: judgeEvidence(question) } } : {}),
    });
    return {
      verdict,
      outcome: result.outcome,
      errorCode: result.errorCode,
      steps: result.transcript.steps,
    };
  } finally {
    await world?.close();
  }
}
