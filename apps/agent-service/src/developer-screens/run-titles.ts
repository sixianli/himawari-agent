import { mailInboxHeadline } from "@himawari-agent/application";
import type { DeveloperRunFact } from "@himawari-agent/application/developer-metrics";
import {
  ACTION_TRY_UNDO_EVENT,
  DEVICE_LATE_READ_EVENT,
  INBOX_EVENT_ENTRY,
  MEMORY_SAVED_EVENT,
  OWED_ABILITY_EVENT,
  PERCEPTION_EPISODE_EVENT,
  type PromptEntry,
  REMINDER_DUE_EVENT,
  REVIEW_DUE_EVENT,
  REVIEW_FOCUS_ABOUT,
  readPrompt,
  SUBTHREAD_EVENT,
  TIME_ZONE_CHANGED_EVENT,
  TOOL_RECOVERED_EVENT,
} from "@himawari-agent/prompt-catalog";
import { isChat } from "./context.js";
import { firstLine } from "./format.js";

type Values = Readonly<Record<string, string>>;

function collapsed(text: string): string {
  return text.replace(/\s+/gu, " ");
}

function read(entry: PromptEntry, summary: string): Values | null {
  return readPrompt(
    {
      segments: entry.segments.map((segment) =>
        segment.kind === "text" ? { ...segment, text: collapsed(segment.text) } : segment,
      ),
    },
    summary,
  );
}

const TITLES: readonly {
  readonly entry: PromptEntry;
  readonly title: (values: Values) => string;
}[] = [
  { entry: REMINDER_DUE_EVENT, title: ({ text }) => `提醒：${text}` },
  {
    entry: REVIEW_DUE_EVENT,
    title: ({ focus }) => {
      const about = read(REVIEW_FOCUS_ABOUT, focus ?? "")?.["about"]?.trim();
      return about ? `回顾：${about}` : "回顾：把整体情况过一遍";
    },
  },
  {
    entry: OWED_ABILITY_EVENT,
    title: ({ abilities }) => `有了新本事：${abilities?.replace(/^- /u, "")}`,
  },
  { entry: TOOL_RECOVERED_EVENT, title: ({ tool, what }) => `${tool}好了，接着办：${what}` },
  { entry: MEMORY_SAVED_EVENT, title: ({ number }) => `新存下的记忆：第 ${number} 条` },
  { entry: PERCEPTION_EPISODE_EVENT, title: ({ from, to }) => `手机感知：${from} 到 ${to}` },
  { entry: TIME_ZONE_CHANGED_EVENT, title: ({ from, to }) => `时区变了：${from} 变成 ${to}` },
  { entry: SUBTHREAD_EVENT, title: ({ matter }) => `后台任务有消息：${matter}` },
  { entry: ACTION_TRY_UNDO_EVENT, title: ({ title }) => `你点了试着撤回：${title}` },
  { entry: DEVICE_LATE_READ_EVENT, title: () => "设备上读的结果晚到了" },
];

function eventTitle(source: string, summary: string): string {
  const text = collapsed(summary).trim();
  const mail = mailInboxHeadline(text);
  if (mail) return `新邮件：${mail.subject || `${mail.from} 发来的，没有标题`}`;
  for (const { entry, title } of TITLES) {
    const values = read(entry, text);
    if (values) return title(values);
  }
  return `${source}：${text}`;
}

export function inboxEventTitles(message: string): readonly string[] {
  const opening = INBOX_EVENT_ENTRY.segments[0];
  if (opening?.kind !== "text") return [];
  return message
    .split(`\n\n${opening.text}`)
    .slice(1)
    .flatMap((rest) => {
      const values = readPrompt(INBOX_EVENT_ENTRY, `${opening.text}${rest}`);
      const source = values?.["source"];
      const summary = values?.["summary"];
      return source !== undefined && summary !== undefined ? [eventTitle(source, summary)] : [];
    });
}

export function runTopic(run: DeveloperRunFact, text: string | null): string | null {
  if (isChat(run)) return text === null ? null : firstLine(text);
  if (run.subthreadTitle !== null) return `后台任务：${run.subthreadTitle}`;
  const titles = text === null ? [] : inboxEventTitles(text);
  const first = titles[0];
  if (first === undefined) return text === null ? null : firstLine(text);
  const line = firstLine(first) ?? first;
  return titles.length > 1 ? `${line} 等 ${titles.length} 件事` : line;
}

export function runQuestion(run: DeveloperRunFact, text: string): string {
  if (isChat(run)) return text;
  const titles = inboxEventTitles(text);
  return titles.length ? titles.join("\n") : text;
}
