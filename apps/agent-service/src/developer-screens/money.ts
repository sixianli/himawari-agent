import type { DeveloperBlock } from "@himawari-agent/gateway-contracts";
import { avoidableMicros, missShares } from "./cache-misses.js";
import {
  daysInMonth,
  isChat,
  localDays,
  monthStart,
  runsIn,
  type ScreenContext,
  spendIn,
  within,
} from "./context.js";
import { DAY_MS, dollars, localParts, row, stamp } from "./format.js";
import { tokens } from "./run.js";
import { noneRow } from "./runs.js";

export const FORECAST_DAYS = 7;
const TOP_RUNS = 5;

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function monthBlocks(context: ScreenContext): DeveloperBlock[] {
  const start = monthStart(context.now, context.timeZone);
  const length = daysInMonth(context.now, context.timeZone);
  const days = localDays(start, start + length * DAY_MS, context.timeZone).slice(0, length);
  const today = localParts(context.now, context.timeZone).day;
  const past = days.filter((day) => day.key < today);
  let total = 0;
  const actual = [{ day: 0, micros: 0 }];
  for (const [index, day] of past.entries()) {
    total += spendIn(context, day.start, day.end);
    actual.push({ day: index + 1, micros: Math.round(total) });
  }
  const yesterdayEnd = past.at(-1)?.end ?? start;
  const perDay =
    spendIn(context, yesterdayEnd - FORECAST_DAYS * DAY_MS, yesterdayEnd) / FORECAST_DAYS;
  const end = Math.round(total + perDay * (length - past.length));
  const cap = context.dailyBudgetMicros * length;
  const red = end >= cap;
  const label = (day: { key: string } | undefined) => (day ? day.key.slice(5) : "");
  return [
    {
      kind: "headline",
      items: [
        { value: dollars(total), valueTone: "ink", label: "本月到昨天", sub: null, subTone: "sub" },
        {
          value: dollars(end),
          valueTone: red ? "red" : "sub",
          label: "月底预计",
          sub: null,
          subTone: "sub",
        },
      ],
    },
    {
      kind: "budget",
      days: length,
      actual,
      forecast: [
        { day: past.length, micros: Math.round(total) },
        { day: length, micros: end },
      ],
      capMicros: cap,
      capRed: red,
      labels: [
        { day: 0, label: label(days[0]) },
        ...(past.length > 0 && past.length < length
          ? [{ day: past.length, label: label(past.at(-1)) }]
          : []),
        { day: length, label: label(days.at(-1)) },
      ],
    },
  ];
}

export function moneyScreen(context: ScreenContext): DeveloperBlock[] {
  const spend = context.facts.spend.filter((entry) => within(entry.at, context.from, context.to));
  const total = sum(spend.map((entry) => entry.costMicros));
  const runs = runsIn(context);
  const calls = context.facts.calls.filter((call) =>
    within(call.occurredAt, context.from, context.to),
  );
  const input = sum(calls.map((call) => call.inputTokens));
  const cached = sum(calls.map((call) => call.cacheReadTokens));
  const output = sum(calls.map((call) => call.outputTokens));
  const byRun = new Map<string, number>();
  for (const entry of spend)
    if (entry.runId !== null)
      byRun.set(entry.runId, (byRun.get(entry.runId) ?? 0) + entry.costMicros);
  const runById = new Map(runs.map((run) => [run.id, run]));
  const top = [...byRun.entries()]
    .flatMap(([runId, micros]) => {
      const run = runById.get(runId);
      return run ? [{ run, micros }] : [];
    })
    .sort((left, right) => right.micros - left.micros)
    .slice(0, TOP_RUNS);
  const chat = sum(
    spend.filter((entry) => entry.source === "user_message").map((entry) => entry.costMicros),
  );
  const automatic = sum(
    spend
      .filter((entry) => entry.source !== null && entry.source !== "user_message")
      .map((entry) => entry.costMicros),
  );
  const background = total - chat - automatic;
  const failed = sum(
    [...byRun.entries()]
      .filter(([runId]) => runById.get(runId)?.status === "failed")
      .map(([, micros]) => micros),
  );
  const wasted = avoidableMicros(missShares(context));
  const models = new Map<string, number>();
  for (const entry of spend)
    models.set(entry.model, (models.get(entry.model) ?? 0) + entry.costMicros);
  return [
    ...monthBlocks(context),
    {
      kind: "card",
      rows: [
        row({ title: "一共", value: dollars(total) }),
        row({
          title: "每轮平均",
          value: runs.length ? `$${(total / runs.length / 1e6).toFixed(3)}` : "—",
        }),
      ],
    },
    { kind: "section", title: "token" },
    {
      kind: "card",
      rows: [
        row({ title: "输入", value: tokens(Math.max(0, input - cached)) }),
        row({ title: "缓存输入", value: tokens(cached) }),
        row({ title: "输出", value: tokens(output) }),
      ],
    },
    { kind: "section", title: "谁触发的" },
    {
      kind: "card",
      rows: [
        row({ title: "你发起的对话", value: dollars(chat) }),
        row({ title: "收件箱和定时自动跑的", value: dollars(automatic) }),
        ...(background > 0 ? [row({ title: "后台整理记忆", value: dollars(background) })] : []),
      ],
    },
    { kind: "section", title: "最贵的几轮" },
    {
      kind: "card",
      rows: top.length
        ? top.map(({ run, micros }) =>
            row({
              title: context.questions.get(run.id) ?? (isChat(run) ? "对话" : "收件箱"),
              detail: [
                stamp(Date.parse(run.createdAt), context.timeZone),
                isChat(run) ? "你发起的" : "收件箱触发",
                ...(run.status === "failed" ? ["失败"] : []),
              ].join(" · "),
              detailTone: run.status === "failed" ? "red" : "sub",
              value: dollars(micros),
              open: { screen: "run", target: run.id },
            }),
          )
        : [noneRow()],
    },
    { kind: "section", title: "白花的钱" },
    {
      kind: "card",
      rows: [
        row({
          title: "缓存可以避免的重算",
          value: dollars(wasted),
          valueTone: wasted > 0 ? "red" : "ink",
          open: { screen: "cache", target: null },
        }),
        row({ title: "失败的轮次花掉的", detail: "失败了，钱已经花了", value: dollars(failed) }),
      ],
    },
    { kind: "section", title: "按模型" },
    {
      kind: "card",
      rows: models.size
        ? [...models.entries()]
            .sort((left, right) => right[1] - left[1])
            .map(([model, micros]) => row({ title: model, value: dollars(micros) }))
        : [noneRow()],
    },
  ];
}
