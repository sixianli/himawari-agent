import type { DeveloperSpendFact } from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock } from "@himawari-agent/gateway-contracts";
import { isRouteGroup } from "../production-magpie-models.js";
import {
  daysInMonth,
  keepaliveSpend,
  localDays,
  monthStart,
  runsAcross,
  type ScreenContext,
  type SpendRecord,
  spendIn,
  within,
} from "./context.js";
import { DAY_MS, dollars, localParts, percent, row, spokenTime, wholeDollars } from "./format.js";
import { money, runRow } from "./runs.js";
import {
  columns,
  dayName,
  type Finding,
  type Issue,
  type Slot,
  section,
  slots,
  thisRange,
  verdict,
} from "./say.js";
import { compactedRuns } from "./speed.js";

export const FORECAST_DAYS = 7;
const TOP_RUNS = 5;
const MONTH = "month";

type Payer = "mine" | "own" | "memory";

function payer(spend: DeveloperSpendFact): Payer {
  if (spend.source === null) return "memory";
  return spend.source === "user_message" ? "mine" : "own";
}

const PAYERS = [
  { key: "mine", swatch: "first", title: "回你的话", legend: "回你的话" },
  { key: "own", swatch: "second", title: "它自己跑的", legend: "自己跑的" },
  { key: "memory", swatch: "third", title: "整理记忆", legend: "整理记忆" },
] as const;

function paidBy(context: ScreenContext, from: number, to: number): Record<Payer, number> {
  const totals = { mine: 0, own: 0, memory: 0 };
  for (const spend of context.facts.spend)
    if (spend.confirmed && within(spend.at, from, to)) totals[payer(spend)] += spend.costMicros;
  return totals;
}

export interface MonthSoFar {
  readonly recent: { readonly from: number; readonly to: number } | null;
  readonly perDay: number;
  readonly length: number;
  readonly days: readonly { readonly key: string; readonly start: number; readonly end: number }[];
  readonly past: number;
  readonly spent: number;
  readonly actual: readonly { readonly day: number; readonly micros: number }[];
  readonly forecast: number | null;
  readonly cap: number;
}

export function monthSoFar(
  context: Pick<ScreenContext, "now" | "timeZone" | "dailyBudgetMicros"> & SpendRecord,
): MonthSoFar {
  const start = monthStart(context.now, context.timeZone);
  const length = daysInMonth(context.now, context.timeZone);
  const days = localDays(start, start + length * DAY_MS, context.timeZone).slice(0, length);
  const today = localParts(context.now, context.timeZone).day;
  const past = days.filter((day) => day.key < today);
  let spent = 0;
  const actual = [{ day: 0, micros: 0 }];
  for (const [index, day] of past.entries()) {
    spent += spendIn(context, day.start, day.end);
    actual.push({ day: index + 1, micros: Math.round(spent) });
  }
  const end = past.at(-1)?.end ?? start;
  const from = end - FORECAST_DAYS * DAY_MS;
  const known = context.facts.spend.some((spend) => Date.parse(spend.at) < from + DAY_MS);
  const perDay = spendIn(context, from, end) / FORECAST_DAYS;
  return {
    recent: known ? { from, to: end } : null,
    perDay,
    length,
    days,
    past: past.length,
    spent,
    actual,
    forecast: known ? Math.round(spent + perDay * (length - past.length)) : null,
    cap: context.dailyBudgetMicros * length,
  };
}

export function moneyFinding(context: ScreenContext): Finding {
  const { forecast, cap } = monthSoFar(context);
  const paid = paidBy(context, context.from, context.to);
  const total = paid.mine + paid.own + paid.memory;
  const facts = [
    `上限 ${wholeDollars(cap)}`,
    `${thisRange(context)}花了 ${dollars(total)}${
      total > 0 ? `，${percent(paid.own / total)} 是它自己跑的` : ""
    }`,
  ].join("。");
  if (forecast === null)
    return {
      judgement: "unsure",
      title: "还看不出月底会花多少",
      detail: `满 ${FORECAST_DAYS} 天才预计。${facts}`,
      issues: [],
    };
  const over = forecast > cap;
  const issues: Issue[] = over
    ? [
        {
          level: "bad",
          title: "月底会超过上限",
          value: wholeDollars(forecast),
          detail: `上限 ${wholeDollars(cap)}`,
          open: { screen: "money", target: null },
        },
      ]
    : [];
  return {
    judgement: over ? "bad" : "good",
    title: `月底约 ${wholeDollars(forecast)}，${over ? "会超过" : "没超过"}上限`,
    detail: facts,
    issues,
  };
}

function monthBlock(context: ScreenContext): DeveloperBlock[] {
  const { length, days, past, spent, actual, forecast, cap } = monthSoFar(context);
  const label = (day: { key: string } | undefined) => (day ? day.key.slice(5) : "");
  const red = forecast !== null && forecast > cap;
  return [
    {
      kind: "headline",
      items: [
        { value: dollars(spent), valueTone: "ink", label: "本月到昨天", sub: null, subTone: "sub" },
        {
          value: forecast === null ? "—" : dollars(forecast),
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
      forecast:
        forecast === null
          ? []
          : [
              { day: past, micros: Math.round(spent) },
              { day: length, micros: forecast },
            ],
      capMicros: cap,
      capRed: red,
      labels: [
        { day: 0, label: label(days[0]) },
        ...(past > 0 && past < length ? [{ day: past, label: label(days[past - 1]) }] : []),
        { day: length, label: label(days.at(-1)) },
      ],
    },
  ];
}

function unconfirmed(context: ScreenContext): DeveloperSpendFact[] {
  const start = monthStart(context.now, context.timeZone);
  return context.facts.spend.filter(
    (spend) => !spend.confirmed && within(spend.at, start, context.now + 1),
  );
}

function guessed(context: ScreenContext): DeveloperSpendFact[] {
  const start = monthStart(context.now, context.timeZone);
  const groups = context.models.filter(({ model }) => isRouteGroup(model));
  return context.facts.spend.filter(
    ({ at, confirmed, pricedAs }) =>
      confirmed &&
      within(at, start, context.now + 1) &&
      groups.some(
        ({ model, cost }) =>
          pricedAs?.model === model &&
          pricedAs.input === cost.input &&
          pricedAs.output === cost.output &&
          pricedAs.cacheRead === cost.cacheRead &&
          pricedAs.cacheWrite === cost.cacheWrite,
      ),
  );
}

function total(spends: readonly DeveloperSpendFact[]): number {
  return spends.reduce((sum, spend) => sum + spend.costMicros, 0);
}

function dailyBlock(
  context: ScreenContext,
  list: readonly Slot[],
  day: Slot | undefined,
): DeveloperBlock {
  return columns({
    title: day ? `${day.spoken} ${dollars(spendIn(context, day.start, day.end))}` : "花了多少",
    hint: day ? "再点一下取消" : "点一根柱子，下面跟着变",
    format: "usd",
    slots: list,
    selected: day?.key ?? null,
    segments: (slot) => {
      const paid = paidBy(context, slot.start, slot.end);
      return PAYERS.map(({ key, swatch }) => ({ swatch, value: paid[key] }));
    },
    spoken: (slot) => dollars(spendIn(context, slot.start, slot.end)),
    open: (slot) => ({ screen: "money", target: slot.key === day?.key ? null : slot.key }),
    legend: PAYERS.map(({ swatch, legend }) => ({ swatch, label: legend })),
  });
}

function atLeast(seconds: number): string {
  const step = seconds >= 2 * 3600 ? 3600 : seconds >= 600 ? 600 : 60;
  const whole = spokenTime(Math.floor(seconds / step) * step);
  return seconds < 60 ? whole : `约 ${whole}`;
}

function voiceRows({ voice, timeZone }: ScreenContext) {
  if (!voice) return [];
  const { spokenSeconds, leftSeconds, creditMicros, usedUp, resetsAt } = voice;
  const { month, date } = localParts(Date.parse(resetsAt), timeZone);
  const again = `${month} 月 ${date} 日重新算`;
  const left = usedUp ? "用完了" : leftSeconds === null ? null : atLeast(leftSeconds);
  return [
    row({
      title: "这个月说了",
      value: spokenSeconds === 0 ? "还没说过" : spokenTime(spokenSeconds),
    }),
    ...(left === null
      ? []
      : [
          row({
            title: "还剩",
            value: left,
            detail: usedUp
              ? `${again}，打字和听写照常`
              : `只用送的 ${Math.round(creditMicros / 1e6)} 美元，${again}`,
          }),
        ]),
  ];
}

export function moneyScreen(context: ScreenContext): DeveloperBlock[] {
  const monthly = context.target === MONTH;
  const list = slots(context);
  const day = list.find((slot) => slot.key === context.target);
  const [from, to] = day ? [day.start, day.end] : [context.from, context.to];
  const paid = paidBy(context, from, to);
  const most = Math.max(1, ...Object.values(paid));
  const keptWarm = total(keepaliveSpend(context, from, to));
  const when = day ? day.spoken : `${thisRange(context)}里`;
  const costs = new Map<string, number>();
  for (const spend of context.facts.spend)
    if (spend.confirmed && spend.runId !== null && within(spend.at, from, to))
      costs.set(spend.runId, (costs.get(spend.runId) ?? 0) + spend.costMicros);
  const runs = new Map(runsAcross(context).map((run) => [run.id, run]));
  const compacted = compactedRuns(context);
  const top = [...costs.entries()]
    .flatMap(([id, micros]) => {
      const run = runs.get(id);
      return run ? [{ run, micros }] : [];
    })
    .sort((left, right) => right.micros - left.micros)
    .slice(0, TOP_RUNS);
  const unsure = total(unconfirmed(context));
  const guesses = guessed(context);
  return [
    verdict(moneyFinding(context)),
    {
      kind: "picker",
      options: [
        { label: "每天", selected: !monthly, open: { screen: "money", target: null } },
        { label: "本月累计", selected: monthly, open: { screen: "money", target: MONTH } },
      ],
    },
    ...(monthly ? monthBlock(context) : [dailyBlock(context, list, day)]),
    ...section(
      `${when}，谁花的`,
      PAYERS.map(({ key, swatch, title }) =>
        row({
          title,
          value: money(paid[key]),
          detail:
            key === "own" && keptWarm > 0 ? `其中 ${dollars(keptWarm)} 是两轮之间续缓存` : null,
          bar: { share: paid[key] / most, swatch },
          open:
            key === "memory" || day || paid[key] === 0
              ? null
              : { screen: "runs", target: `${key}|costliest` },
        }),
      ),
    ),
    ...section("语音通话", day ? [] : voiceRows(context)),
    ...section(
      day ? `${day.spoken}最贵的几轮` : "最贵的几轮",
      top.map(({ run, micros }) =>
        runRow(context, run, {
          value: money(micros),
          tag: compacted.has(run.id) ? "中途压缩了以前的对话" : null,
          bar: { share: micros / (top[0]?.micros || 1), swatch: "first" },
        }),
      ),
    ),
    {
      kind: "card",
      rows: [
        ...(unsure > 0
          ? [
              row({
                title: "没确认花没花",
                value: dollars(unsure),
                detail: "本月没收到用量回执的，按上限记，没算进上面",
                open: { screen: "unconfirmed", target: null },
              }),
            ]
          : []),
        ...(guesses.length > 0
          ? [
              row({
                title: "按固定单价估的",
                value: dollars(total(guesses)),
                detail: `本月 ${guesses.length} 次选了路由组，没记下是哪个模型答的，实际可能多也可能少`,
              }),
            ]
          : []),
        row({ title: "重算以前的内容", open: { screen: "cache", target: null } }),
      ],
    },
  ];
}

export function unconfirmedScreen(context: ScreenContext): DeveloperBlock[] {
  const spends = unconfirmed(context);
  const byDay = new Map<string, { micros: number; calls: number }>();
  for (const spend of spends) {
    const key = dayName(Date.parse(spend.at), context.timeZone);
    const seen = byDay.get(key) ?? { micros: 0, calls: 0 };
    byDay.set(key, { micros: seen.micros + spend.costMicros, calls: seen.calls + 1 });
  }
  const most = Math.max(1, ...[...byDay.values()].map((day) => day.micros));
  return [
    verdict(
      spends.length
        ? {
            judgement: "unsure",
            title: `${dollars(total(spends))} 是按上限记的，不算已花`,
            detail: `本月 ${spends.length} 次调用没收到用量回执`,
          }
        : { judgement: "good", title: "本月每次调用都收到了用量回执", detail: null },
    ),
    ...section(
      "哪几天",
      [...byDay.entries()]
        .sort((left, right) => right[1].micros - left[1].micros)
        .map(([day, entry]) =>
          row({
            title: day,
            value: dollars(entry.micros),
            detail: `${entry.calls} 次调用`,
            bar: { share: entry.micros / most, swatch: "third" },
          }),
        ),
    ),
  ];
}
