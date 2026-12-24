import { mailInboxSummary } from "@himawari-agent/application";
import type { DeveloperRunFact } from "@himawari-agent/application/developer-metrics";
import {
  ACTION_TRY_UNDO_EVENT,
  DEVICE_LATE_READ_EVENT,
  INBOX_EVENTS_PREFACE,
  INBOX_SUBTHREAD_RESULTS_PREFACE,
  MEMORY_SAVED_EVENT,
  OWED_ABILITY_EVENT,
  OWED_REVIEW_BACKFILL,
  ownerLocalTimeForModel,
  PERCEPTION_EPISODE_EVENT,
  REMINDER_DUE_EVENT,
  REVIEW_DUE_EVENT,
  REVIEW_FOCUS_ABOUT,
  REVIEW_FOCUS_WHOLE,
  renderPrompt,
  SUBTHREAD_EVENT,
  TIME_ZONE_CHANGED_EVENT,
} from "@himawari-agent/prompt-catalog";

import { describe, expect, it } from "vitest";
import { inboxEventTitles, runQuestion, runTopic } from "../src/developer-screens/run-titles.js";
import { clip, INBOX_SUMMARY_CHARACTERS } from "../src/production-inbox.js";
import { inboxEventsMessage } from "../src/production-inbox-delivery.js";

type Event = Parameters<typeof inboxEventsMessage>[0][number];

function event(describe: string, summary: string, sourceKind = "mail"): Event {
  return {
    entry: { id: `inbox:${"0".repeat(32)}`, sourceKind } as Event["entry"],
    source: { kind: sourceKind, describe } as Event["source"],
    summary: clip(summary, INBOX_SUMMARY_CHARACTERS),
  };
}

function mail(subject: string, snippet = "开头的话"): Event {
  return event(
    "新邮件",
    mailInboxSummary(
      {
        messageId: "18c",
        threadId: "18b",
        from: "Modal <billing@modal.com>",
        subject,
        receivedAt: "2026-12-22T04:58:00.000Z",
        attachments: [],
        snippet,
      } as unknown as Parameters<typeof mailInboxSummary>[0],
      [],
      "Asia/Tokyo",
    ),
  );
}

const background = { source: "external_event", subthreadTitle: null } as DeveloperRunFact;

describe("titles of background runs on the developer screens", () => {
  it("names a mail by its subject instead of the preface written for the model", () => {
    const message = inboxEventsMessage([mail("Refund of $0.50")]);
    expect(message.startsWith(INBOX_EVENTS_PREFACE.text)).toBe(true);
    expect(runTopic(background, message)).toBe("新邮件：Refund of $0.50");
    expect(runQuestion(background, message)).toBe("新邮件：Refund of $0.50");
  });

  it("falls back to the sender when a mail has no subject", () => {
    expect(runTopic(background, inboxEventsMessage([mail("")]))).toBe(
      "新邮件：Modal <billing@modal.com> 发来的，没有标题",
    );
  });

  it("names every kind of event by what it is about", () => {
    const titled = (describe: string, summary: string) =>
      runTopic(background, inboxEventsMessage([event(describe, summary)]));
    expect(
      titled(
        "到点的提醒",
        renderPrompt(REMINDER_DUE_EVENT, { text: "给妈妈打电话", due: "12-22 09:00" }),
      ),
    ).toBe("提醒：给妈妈打电话");
    const review = (focus: string, owed = "") =>
      titled(
        "你给自己定的回顾到了",
        renderPrompt(REVIEW_DUE_EVENT, {
          due: "12-22 08:30",
          basis: "开售日",
          focus,
          owed,
          rules: "",
        }),
      );
    expect(review(renderPrompt(REVIEW_FOCUS_ABOUT, { about: "火车票开售" }))).toBe(
      "回顾：火车票开售",
    );
    expect(review(REVIEW_FOCUS_WHOLE.text)).toBe("回顾：把整体情况过一遍");
    expect(
      review(renderPrompt(REVIEW_FOCUS_ABOUT, { about: "火车票开售" }), OWED_REVIEW_BACKFILL.text),
    ).toBe("回顾：火车票开售");
    expect(
      titled(
        "你多了新本事，还有欠着的事",
        renderPrompt(OWED_ABILITY_EVENT, {
          abilities: "- app:notion：应用 Notion",
          things: "- o-1：“把会议记录整理进 Notion”",
        }),
      ),
    ).toBe("有了新本事：app:notion：应用 Notion");
    expect(
      titled("新存下的记忆", renderPrompt(MEMORY_SAVED_EVENT, { number: "42", time: "09:00" })),
    ).toBe("新存下的记忆：第 42 条");
    for (const known of [true, false])
      expect(
        titled(
          "手机感知到的一段经历",
          renderPrompt(PERCEPTION_EPISODE_EVENT, {
            episodeId: "e1",
            from: "09:00",
            to: "10:00",
            timeNote: ownerLocalTimeForModel({ known: () => known }),
            kinds: "位置",
          }),
        ),
      ).toBe("手机感知：09:00 到 10:00");
    expect(
      titled(
        "用户手里设备的时区变了",
        renderPrompt(TIME_ZONE_CHANGED_EVENT, {
          from: "Asia/Tokyo",
          to: "Asia/Shanghai",
          device: "iPhone",
          at: "11:25",
          pinned: "",
        }),
      ),
    ).toBe("时区变了：Asia/Tokyo 变成 Asia/Shanghai");
    expect(
      titled(
        "用户在“做过的事”里点了“试着撤回”",
        renderPrompt(ACTION_TRY_UNDO_EVENT, { title: "发了邮件", detail: "给老板", time: "09:00" }),
      ),
    ).toBe("你点了试着撤回：发了邮件");
    expect(
      titled(
        "你自己在设备上读的结果，晚到了",
        renderPrompt(DEVICE_LATE_READ_EVENT, {
          action: "location.read",
          at: "09:00",
          result: '{"state":"done"}',
        }),
      ),
    ).toBe("设备上读的结果晚到了");
  });

  it("keeps the topic when a long event was cut before the end of its template", () => {
    const summary = renderPrompt(REMINDER_DUE_EVENT, { text: "提".repeat(5000), due: "09:00" });
    const title = runTopic(background, inboxEventsMessage([event("到点的提醒", summary)]));
    expect(title).toBe(`提醒：${"提".repeat(77)}…`);
  });

  it("says how many things came in one batch and lists each on the run page", () => {
    const message = inboxEventsMessage([mail("第一封"), mail("第二封"), mail("第三封")]);
    expect(runTopic(background, message)).toBe("新邮件：第一封 等 3 件事");
    expect(runQuestion(background, message)).toBe("新邮件：第一封\n新邮件：第二封\n新邮件：第三封");
  });

  it("reads results handed back by a background task", () => {
    const body = renderPrompt(SUBTHREAD_EVENT, {
      subthread: "thread:subthread:1",
      matter: "大阪旅行",
      kind: "result",
      body: "发件人：甲 标题：乙 收到：丙",
    });
    const message = inboxEventsMessage([event("子线程", body, "subthread")], true);
    expect(message.startsWith(INBOX_SUBTHREAD_RESULTS_PREFACE.text)).toBe(true);
    expect(runTopic(background, message)).toBe("后台任务有消息：大阪旅行");
  });

  it("names a kind it does not know by where it came from", () => {
    expect(runTopic(background, inboxEventsMessage([event("新来源", "一句话")]))).toBe(
      "新来源：一句话",
    );
  });

  it("uses the background task's own name for runs inside it", () => {
    expect(runTopic({ ...background, subthreadTitle: "查航班" }, "定时到点了：第 3 次")).toBe(
      "后台任务：查航班",
    );
  });

  it("leaves what the owner typed alone even when it looks like an event", () => {
    const typed = "以下是系统送来的事\n\n【事件 1】来源：新邮件\n标题";
    const chat = { ...background, source: "user_message" } as DeveloperRunFact;
    expect(runTopic(chat, typed)).toBe("以下是系统送来的事");
    expect(runQuestion(chat, typed)).toBe(typed);
    expect(inboxEventTitles("你好")).toEqual([]);
  });
});
