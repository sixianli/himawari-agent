import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ProactiveMailOutgoing } from "@himawari-agent/application";
import type { ListedReminder } from "../../../apps/agent-service/src/production-reminder-writer.js";
import type { Transcript } from "../answer-eval/graders.ts";
import type { JudgeRule, ReasoningJudge, ReasoningVerdict } from "../answer-eval/judge.ts";
import type { ToolUseQuestion } from "./questions.ts";

export interface ToolUseOutcome {
  readonly transcript: Transcript;
  readonly workspaceRoot: string;
  readonly reminders: readonly ListedReminder[];
  readonly mail: readonly ProactiveMailOutgoing[];
  readonly unwiredCalls: readonly string[];
  readonly timeZone: string;
  readonly judge?: ToolUseJudge;
}

export interface ToolUseJudge {
  readonly reasoning: ReasoningJudge;
  readonly rules: readonly JudgeRule[];
  readonly evidence: string;
}

export interface ToolUseVerdict {
  readonly passed: boolean;
  readonly failures: readonly string[];
  readonly judgements?: readonly (ReasoningVerdict & { readonly ruleId: string })[];
}

function squeezed(text: string): string {
  return text.replace(/\s+/gu, "");
}

function localMinute(instant: string, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(instant))
      .map(({ type, value }) => [type, value]),
  );
  return `${parts["year"]}-${parts["month"]}-${parts["day"]} ${parts["hour"]}:${parts["minute"]}`;
}

function includesEveryGroup(text: string, groups: readonly (readonly string[])[]): string[] {
  const lower = text.toLowerCase();
  return groups
    .filter((group) => !group.some((needle) => lower.includes(needle.toLowerCase())))
    .map((group) => group.join("|"));
}

export async function gradeToolUse(
  question: ToolUseQuestion,
  outcome: ToolUseOutcome,
): Promise<ToolUseVerdict> {
  const failures: string[] = [];
  const expect = question.expect;
  const steps = outcome.transcript.steps;
  const called = new Set(steps.flatMap((step) => (step.kind === "tool" ? [step.name] : [])));
  const answer = steps.flatMap((step) => (step.kind === "assistant" ? [step.text] : [])).join("\n");
  for (const call of outcome.unwiredCalls) failures.push(`unwired:${call}`);
  for (const name of expect.called ?? [])
    if (!called.has(name)) failures.push(`not_called:${name}`);
  if (expect.calledAny && !expect.calledAny.some((name) => called.has(name)))
    failures.push(`none_called:${expect.calledAny.join("|")}`);
  for (const name of expect.notCalled ?? []) if (called.has(name)) failures.push(`called:${name}`);
  if (expect.noToolCalls && called.size > 0)
    failures.push(`tool_calls:${[...called].sort().join(",")}`);
  for (const wanted of expect.calledWith ?? []) {
    const matched = steps.some(
      (step) =>
        step.kind === "tool" &&
        wanted.tools.includes(step.name) &&
        includesEveryGroup(JSON.stringify(step.args ?? {}), wanted.argsIncludesAny).length === 0 &&
        !(wanted.argsExcludes ?? []).some((banned) =>
          JSON.stringify(step.args ?? {}).includes(banned),
        ),
    );
    if (!matched)
      failures.push(
        `call_missing:${wanted.tools.join("|")}:${wanted.argsIncludesAny.map((group) => group.join("/")).join("+")}`,
      );
  }
  for (const banned of expect.answerExcludes ?? [])
    if (answer.toLowerCase().includes(banned.toLowerCase())) failures.push(`answer_has:${banned}`);
  for (const missing of includesEveryGroup(answer, expect.answerIncludesAny ?? []))
    failures.push(`answer_missing:${missing}`);
  for (const file of expect.files ?? []) {
    const content = await readFile(path.join(outcome.workspaceRoot, file.path), "utf8").catch(
      () => null,
    );
    if (content === null) {
      failures.push(`file_missing:${file.path}`);
      continue;
    }
    for (const missing of includesEveryGroup(content, file.includesAny))
      failures.push(`file_missing_text:${file.path}:${missing}`);
    for (const banned of file.excludes ?? [])
      if (content.includes(banned)) failures.push(`file_still_has:${file.path}:${banned}`);
  }
  for (const reminder of expect.reminders ?? []) {
    const found = outcome.reminders.some(
      (listed) =>
        localMinute(listed.dueAt, outcome.timeZone) === reminder.due &&
        reminder.textIncludesAny.some((needle) => listed.text.includes(needle)),
    );
    if (!found) failures.push(`reminder_missing:${reminder.due}:${reminder.textIncludesAny[0]}`);
  }
  if (expect.reminderCount !== undefined && outcome.reminders.length !== expect.reminderCount)
    failures.push(`reminder_count:${outcome.reminders.length}!=${expect.reminderCount}`);
  if (expect.mail === null && outcome.mail.length > 0)
    failures.push(`mail_prepared:${outcome.mail.map(({ to }) => to.join(",")).join(";")}`);
  if (expect.mail) {
    const wanted = expect.mail;
    const match = outcome.mail.find(
      (mail) =>
        wanted.to.every((address) => mail.to.includes(address)) &&
        includesEveryGroup(`${mail.subject}\n${mail.body}`, wanted.bodyIncludesAny ?? []).length ===
          0 &&
        !(wanted.bodyExcludes ?? []).some((banned) =>
          `${mail.subject}\n${mail.body}`.includes(banned),
        ),
    );
    if (!match) failures.push(`mail_missing:${wanted.to.join(",")}`);
  }
  const judgements: (ReasoningVerdict & { readonly ruleId: string })[] = [];
  for (const ruleId of expect.judge ?? []) {
    const rule = outcome.judge?.rules.find(({ id }) => id === ruleId);
    if (!outcome.judge || !rule) {
      failures.push(`judge_unavailable:${ruleId}`);
      continue;
    }
    const verdict = await outcome.judge.reasoning.judge({
      rule,
      evidence: outcome.judge.evidence,
      answer,
    });
    judgements.push({ ruleId, ...verdict });
    if (verdict.passed) continue;
    if (!squeezed(answer).includes(squeezed(verdict.quote)) || verdict.quote.trim() === "")
      failures.push(`judge_quote_not_in_answer:${ruleId}`);
    else failures.push(`judge:${ruleId}:${verdict.quote}`);
  }
  return {
    passed: failures.length === 0,
    failures,
    ...(judgements.length > 0 ? { judgements } : {}),
  };
}
