import { readFileSync } from "node:fs";
import path from "node:path";
import { PROACTIVE_SOURCE_NAMES, type ProactiveMail } from "@himawari-agent/application";
import type { CaseHistoryTurn, CaseMemory, CaseToolResult } from "../answer-eval/cases.ts";
import type { CaseFile } from "../answer-eval/graders.ts";
import type { CalibrationSample, JudgeRule } from "../answer-eval/judge.ts";
import type { ConversationFile, SeedReminder } from "./tools.ts";

export const QUESTIONS_FILE = "test/fixtures/tool-use/questions.json";
export const JUDGE_CALIBRATION_FILE = "test/fixtures/tool-use/judge-calibration.json";

export interface TestMail {
  readonly id: string;
  readonly threadId: string;
  readonly from: string;
  readonly fromAddress: string;
  readonly subject: string;
  readonly body: string;
  readonly receivedAt: string;
  readonly attachments?: readonly string[];
}

export interface ExpectedReminder {
  readonly textIncludesAny: readonly string[];
  readonly due: string;
}

export interface ExpectedMail {
  readonly to: readonly string[];
  readonly bodyIncludesAny?: readonly (readonly string[])[];
  readonly bodyExcludes?: readonly string[];
}

export interface PastRound {
  readonly at: string;
  readonly user: string;
  readonly assistant: string;
}

export interface ExpectedCall {
  readonly tools: readonly string[];
  readonly argsIncludesAny: readonly (readonly string[])[];
  readonly argsExcludes?: readonly string[];
}

export interface ToolUseExpectation {
  readonly calledWith?: readonly ExpectedCall[];
  readonly answerExcludes?: readonly string[];
  readonly called?: readonly string[];
  readonly calledAny?: readonly string[];
  readonly notCalled?: readonly string[];
  readonly noToolCalls?: boolean;
  readonly answerIncludesAny?: readonly (readonly string[])[];
  readonly files?: readonly {
    readonly path: string;
    readonly includesAny: readonly (readonly string[])[];
    readonly excludes?: readonly string[];
  }[];
  readonly reminders?: readonly ExpectedReminder[];
  readonly reminderCount?: number;
  readonly mail?: ExpectedMail | null;
  readonly judge?: readonly string[];
}

export interface ToolUseQuestion {
  readonly id: string;
  readonly split: "dev" | "holdout";
  readonly kind: "use" | "avoid";
  readonly tools: readonly string[];
  readonly title: string;
  readonly message: string;
  readonly history?: readonly CaseHistoryTurn[];
  readonly pastRounds?: readonly PastRound[];
  readonly memories?: readonly CaseMemory[];
  readonly files?: readonly CaseFile[];
  readonly web?: readonly CaseToolResult[];
  readonly mailbox?: readonly TestMail[];
  readonly reminders?: readonly SeedReminder[];
  readonly conversationFiles?: readonly ConversationFile[];
  readonly expect: ToolUseExpectation;
}

export interface ToolUseQuestionFile {
  readonly schema: "himawari-tool-use-questions.v1";
  readonly today: string;
  readonly timeZone: string;
  readonly questions: readonly ToolUseQuestion[];
}

export interface ToolUseJudgeCalibration {
  readonly schema: "himawari-tool-use-judge-calibration.v1";
  readonly rules: readonly JudgeRule[];
  readonly samples: readonly CalibrationSample[];
}

export function loadJudgeCalibration(root = process.cwd()): ToolUseJudgeCalibration {
  return JSON.parse(
    readFileSync(path.resolve(root, JUDGE_CALIBRATION_FILE), "utf8"),
  ) as ToolUseJudgeCalibration;
}

export function questionsFile(): string {
  return process.env["EVAL_QUESTIONS_FILE"] || QUESTIONS_FILE;
}

export function loadToolUseQuestions(root = process.cwd()): ToolUseQuestionFile {
  return JSON.parse(
    readFileSync(path.resolve(root, questionsFile()), "utf8"),
  ) as ToolUseQuestionFile;
}

export function proactiveMails(mails: readonly TestMail[]): readonly ProactiveMail[] {
  const [source] = PROACTIVE_SOURCE_NAMES;
  if (!source) throw new Error("TOOL_USE_NO_MAIL_SOURCE");
  return mails.map((mail) => ({
    source,
    messageId: mail.id,
    threadId: mail.threadId,
    from: mail.from,
    fromAddress: mail.fromAddress,
    subject: mail.subject,
    snippet: mail.body.slice(0, 200),
    link: `https://mail.example.test/${mail.id}`,
    receivedAt: mail.receivedAt,
    categories: [],
    sentByOwner: false,
    body: mail.body,
    bodyTruncated: false,
    bodyUnavailable: false,
    attachments: (mail.attachments ?? []).map((filename) => ({
      filename,
      mimeType: "application/octet-stream",
      size: 1024,
    })),
  }));
}
