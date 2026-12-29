import { MAIL_INBOX_SOURCE_KIND } from "@himawari-agent/application";
import type { DeveloperWakeFact } from "@himawari-agent/application/developer-metrics";
import { ACTION_TRY_UNDO_EVENT_KIND } from "../production-action-control.js";
import { APPROVAL_ANSWER_EVENT_KIND } from "../production-approval-answers.js";
import { BROWSER_HAND_OVER_EVENT_KIND } from "../production-browser-hand-overs.js";
import {
  DEVICE_LATE_READ_EVENT_KIND,
  DEVICE_LATE_READ_UNASKED_EVENT_KIND,
} from "../production-device-late-reads.js";
import {
  BROWSER_MAC_AWAY_EVENT_KIND,
  BROWSER_MAC_BACK_EVENT_KIND,
} from "../production-mac-chrome-cards.js";
import { MEMORY_SAVED_EVENT_KIND } from "../production-memory-inbox.js";
import { OWED_EVENT_KIND, OWED_LOOKBACK_EVENT_KIND } from "../production-owed.js";
import { OWN_MAIL_EVENT_KIND, OWN_MAIL_OWNER_EVENT_KIND } from "../production-own-mailbox.js";
import { PASSWORD_ASK_EVENT_KIND } from "../production-password-asks.js";
import { PERCEPTION_EPISODE_EVENT_KIND } from "../production-perception-inbox.js";
import { PHONE_CALL_EVENT_KIND } from "../production-phone-call-results.js";
import { REMINDER_EVENT_KIND } from "../production-reminder-inbox.js";
import { REVIEW_EVENT_KIND } from "../production-reviews.js";
import { SKILL_TRIAL_EVENT_KIND } from "../production-skill-trial-reports.js";
import { SOUL_EVENT_KIND } from "../production-soul-reports.js";
import {
  MAIN_NOTE_EVENT_KIND,
  PROJECT_WORDS_EVENT_KIND,
  RESULT_BOARD_EVENT_KIND,
  SUBTHREAD_CONTINUE_EVENT_KIND,
  SUBTHREAD_EVENT_KIND,
  TIMER_EVENT_KIND,
} from "../production-subthreads.js";
import { TIME_ZONE_CHANGED_EVENT_KIND } from "../production-time-zone-inbox.js";
import { TOOL_RECOVERED_EVENT_KIND } from "../production-tool-recovery.js";
import { TRIAL_EVENT_KIND } from "../production-trials.js";
import { UNTOLD_RESULTS_EVENT_KIND } from "../production-untold-results.js";
import { earlierContext, isChat, type ScreenContext, within } from "./context.js";
import { HOUR_MS } from "./format.js";

export const WAKE_NAMES: Readonly<Record<string, string>> = {
  [MAIL_INBOX_SOURCE_KIND]: "来了邮件",
  [OWN_MAIL_EVENT_KIND]: "它自己的邮箱来了信",
  [OWN_MAIL_OWNER_EVENT_KIND]: "你发给它一封信",
  [OWED_EVENT_KIND]: "欠着的事差的本事有了",
  [TOOL_RECOVERED_EVENT_KIND]: "坏掉的工具好了，接着办挂着的事",
  [OWED_LOOKBACK_EVENT_KIND]: "补记以前欠着的事",
  [PHONE_CALL_EVENT_KIND]: "替你打的电话打完了",
  [REMINDER_EVENT_KIND]: "你定的事到点",
  [REVIEW_EVENT_KIND]: "自己回顾",
  [ACTION_TRY_UNDO_EVENT_KIND]: "你点了撤回",
  [APPROVAL_ANSWER_EVENT_KIND]: "你答了它的请示",
  [BROWSER_HAND_OVER_EVENT_KIND]: "你处理了它留下的浏览器卡片",
  [PASSWORD_ASK_EVENT_KIND]: "你答了请你填密码的卡片",
  [BROWSER_MAC_AWAY_EVENT_KIND]: "你答了“Mac 没连着”那张卡",
  [BROWSER_MAC_BACK_EVENT_KIND]: "你的 Mac 连上了，接着办",
  [DEVICE_LATE_READ_EVENT_KIND]: "设备上读的结果晚到了",
  [DEVICE_LATE_READ_UNASKED_EVENT_KIND]: "设备上读的结果晚到了",
  [MEMORY_SAVED_EVENT_KIND]: "存下了新记忆",
  [PERCEPTION_EPISODE_EVENT_KIND]: "听到或看到的事",
  [TIME_ZONE_CHANGED_EVENT_KIND]: "你换了时区",
  [PROJECT_WORDS_EVENT_KIND]: "你对项目说的话",
  [SUBTHREAD_EVENT_KIND]: "后台的活有了结果",
  [RESULT_BOARD_EVENT_KIND]: "后台的活有了结果",
  [MAIN_NOTE_EVENT_KIND]: "后台的活留了话",
  [SUBTHREAD_CONTINUE_EVENT_KIND]: "后台的活接着做",
  [TIMER_EVENT_KIND]: "它定的时间到了",
  [UNTOLD_RESULTS_EVENT_KIND]: "出错停下，补说已有的结果",
  [TRIAL_EVENT_KIND]: "试跑一件活",
  [SKILL_TRIAL_EVENT_KIND]: "试完了一个技能",
  [SOUL_EVENT_KIND]: "它的 Soul 有要提议或回你的改动",
};

export const SPOKEN: ReadonlySet<string> = new Set([
  "told",
  "reminder_fallback",
  "answered",
  "proposed",
]);

export interface WakeRound {
  readonly key: string;
  readonly kind: string;
  readonly runId: string | null;
  readonly at: number;
  readonly spoke: boolean;
}

export function wakeName(kind: string): string {
  return WAKE_NAMES[kind] ?? "别的事";
}

export function mainWakes(context: ScreenContext): DeveloperWakeFact[] {
  return context.facts.usage.wakes.filter((wake) =>
    within(wake.createdAt, context.from, context.to),
  );
}

export function wakeRounds(context: ScreenContext): WakeRound[] {
  const rounds = new Map<string, WakeRound>();
  for (const wake of mainWakes(context)) {
    const key = wake.runId ?? wake.id;
    const seen = rounds.get(key);
    const spoke = SPOKEN.has(wake.outcome ?? "");
    rounds.set(
      key,
      seen
        ? { ...seen, spoke: seen.spoke || spoke }
        : { key, kind: wake.kind, runId: wake.runId, at: Date.parse(wake.createdAt), spoke },
    );
  }
  return [...rounds.values()];
}

export function wakeRoundsAcross(context: ScreenContext): WakeRound[] {
  const before = earlierContext(context);
  return [...(before ? wakeRounds(before) : []), ...wakeRounds(context)];
}

export function followedUp(context: ScreenContext, round: WakeRound): boolean {
  const until = round.at + (context.judgement.followUpMinutes / 60) * HOUR_MS;
  return context.facts.runs.some(
    (run) =>
      isChat(run) && Date.parse(run.createdAt) > round.at && Date.parse(run.createdAt) <= until,
  );
}
