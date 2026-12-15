import { MEMORY_CHANGE_BATCH_MAX_ATTEMPTS } from "@himawari-agent/application";
import type {
  DeveloperMemoryRunFact,
  DeveloperSkippedMessageFact,
} from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import type { ScreenContext } from "./context.js";
import { localParts, row, stamp } from "./format.js";

const SOURCE_GONE = "MEMORY_DREAM_SOURCE_GONE";
const SHORT_ID_HEAD = 8;
const SHORT_ID_TAIL = 2;

function day(at: string, timeZone: string): string {
  const local = localParts(Date.parse(at), timeZone);
  return `${local.month}-${String(local.date).padStart(2, "0")}`;
}

function outcome(run: DeveloperMemoryRunFact, timeZone: string): { text: string; red: boolean } {
  switch (run.status) {
    case "running":
      return { text: "整理中", red: false };
    case "completed":
      if (run.attempts > 1 && run.fromAt && run.throughAt)
        return {
          text: `补整理 ${day(run.fromAt, timeZone)} 至 ${day(run.throughAt, timeZone)}`,
          red: false,
        };
      return { text: `整理完成 · ${run.messages} 条`, red: false };
    case "failed": {
      const tries = run.attempts > 1 ? ` ${run.attempts} 次` : "";
      if (run.chargedAttempts === 0) return { text: `被拒${tries}，没花钱，稍后再试`, red: false };
      return {
        text: `失败${tries}，花钱 ${run.chargedAttempts} 次，稍后再试`,
        red: false,
      };
    }
    case "gave_up":
      if (run.errorCode === SOURCE_GONE) return { text: "消息已删，不用整理", red: false };
      if (run.chargedAttempts >= MEMORY_CHANGE_BATCH_MAX_ATTEMPTS)
        return { text: "跳过 1 条消息", red: true };
      return { text: `放弃 ${run.messages} 条，没进长期记忆`, red: true };
  }
}

export function shortMessageId(id: string): string {
  return id.length <= SHORT_ID_HEAD + SHORT_ID_TAIL + 1
    ? id
    : `${id.slice(0, SHORT_ID_HEAD)}…${id.slice(-SHORT_ID_TAIL)}`;
}

function runRow(run: DeveloperMemoryRunFact, timeZone: string): DeveloperRow {
  const { text, red } = outcome(run, timeZone);
  return row({
    title: stamp(Date.parse(run.finishedAt ?? run.startedAt), timeZone),
    value: text,
    valueTone: red ? "red" : "sub",
  });
}

function skippedRow(skipped: DeveloperSkippedMessageFact, timeZone: string): DeveloperRow {
  return row({
    title: `${stamp(Date.parse(skipped.sentAt), timeZone)} 你发的一条消息`,
    detail: `拆到只剩这一条，花钱试了 ${MEMORY_CHANGE_BATCH_MAX_ATTEMPTS} 次都没整理出来，所以没进长期记忆 · ${shortMessageId(skipped.messageId)}`,
    reveal: { threadId: skipped.threadId, messageId: skipped.messageId },
  });
}

export function skippedMessages(context: ScreenContext): DeveloperSkippedMessageFact[] {
  return context.facts.skippedMessages.filter(
    (skipped) =>
      skipped.chargedAttempts >= MEMORY_CHANGE_BATCH_MAX_ATTEMPTS &&
      skipped.errorCode !== SOURCE_GONE,
  );
}

export function memoryScreen(context: ScreenContext): DeveloperBlock[] {
  const { memoryRuns } = context.facts;
  const skipped = skippedMessages(context);
  const timeZone = context.timeZone;
  return [
    { kind: "section", title: "最近几次" },
    {
      kind: "card",
      rows: memoryRuns.length
        ? memoryRuns.map((run) => runRow(run, timeZone))
        : [row({ title: "这段时间没有整理", titleTone: "sub" })],
    },
    { kind: "section", title: "跳过的消息" },
    {
      kind: "card",
      rows: skipped.length
        ? skipped.map((message) => skippedRow(message, timeZone))
        : [row({ title: "没有跳过的消息", titleTone: "sub" })],
    },
    {
      kind: "text",
      label: null,
      body: `点一条回到对话里的那句话。模型断线时整理会等着，不会跳过；只有同一条消息花钱试满 ${MEMORY_CHANGE_BATCH_MAX_ATTEMPTS} 次还失败才会出现在这里。`,
      style: "body",
      mark: null,
    },
  ];
}
