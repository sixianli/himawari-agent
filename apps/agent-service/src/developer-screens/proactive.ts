import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import { REVIEW_EVENT_KIND } from "../production-reviews.js";
import { confirmedCosts, localDays, runsIn, type ScreenContext, within } from "./context.js";
import { DAY_MS, HOUR_MS, row, stamp } from "./format.js";
import { money, noneRow, runTitle } from "./runs.js";
import {
  columns,
  dayName,
  type Finding,
  type Issue,
  section,
  slots,
  thisRange,
  verdict,
} from "./say.js";
import { followedUp, type WakeRound, wakeName, wakeRounds, wakeRoundsAcross } from "./wakes.js";

const STUCK_SHOWN = 60;

function silentReviewStreak(context: ScreenContext): number {
  const reviews = wakeRoundsAcross(context)
    .filter((round) => round.kind === REVIEW_EVENT_KIND)
    .sort((left, right) => right.at - left.at);
  const spoke = reviews.findIndex((round) => round.spoke);
  return spoke < 0 ? reviews.length : spoke;
}

function emptyDay(context: ScreenContext, rounds: readonly WakeRound[]): string | null {
  const last = context.facts.usage.lastWakeAt;
  if (last === null) return null;
  if (context.to >= context.now && context.now - Date.parse(last) >= DAY_MS)
    return `已经 ${Math.floor((context.now - Date.parse(last)) / HOUR_MS)} 小时没有一件事叫它看`;
  const day = localDays(context.from, context.to, context.timeZone)
    .filter((entry) => entry.start >= context.from && entry.end <= context.to)
    .find((entry) => !rounds.some((round) => round.at >= entry.start && round.at < entry.end));
  return day ? `${dayName(day.start, context.timeZone)}一整天没有一件事叫它看` : null;
}

function stuckSpan(context: ScreenContext): string {
  const days = [
    ...new Set(
      context.facts.usage.stuckWakes.map((wake) =>
        dayName(Date.parse(wake.createdAt), context.timeZone),
      ),
    ),
  ];
  const first = days[0] ?? "";
  const last = days.at(-1) ?? "";
  return first === last ? `${first}积下的` : `${first}到 ${last}积下的`;
}

export function proactiveIssues(context: ScreenContext): Issue[] {
  const { usage } = context.facts;
  const rounds = wakeRounds(context);
  const missed = usage.missed.filter((entry) => within(entry.at, context.from, context.to));
  const streak = silentReviewStreak(context);
  const empty = emptyDay(context, rounds);
  const known = usage.lastWakeAt !== null;
  const here = { screen: "proactive", target: null } as const;
  return [
    ...(usage.stuckWakes.length
      ? [
          {
            level: "bad" as const,
            title: "有事没处理成",
            value: `${usage.stuckWakes.length} 件`,
            detail: stuckSpan(context),
            open: { screen: "stuck", target: null } as const,
          },
        ]
      : []),
    ...(known && usage.nextReview === null
      ? [
          {
            level: "bad" as const,
            title: "没有定下一次回顾",
            value: "断了",
            detail: "它每次回顾完要自己定下一次，断了就再也不看",
            open: here,
          },
        ]
      : []),
    ...(missed.length
      ? [
          {
            level: "bad" as const,
            title: "它承认漏说了",
            value: `${missed.length} 次`,
            detail: null,
            open: { screen: "runs", target: "only:missed" } as const,
          },
        ]
      : []),
    ...(streak >= context.judgement.silentReviews
      ? [
          {
            level: "look" as const,
            title: "自己回顾，一次没开口",
            value: `${streak} 次`,
            detail: `连着 ${context.judgement.silentReviews} 次没开口就提醒你看一眼`,
            open: { screen: "reviews", target: null } as const,
          },
        ]
      : []),
    ...(empty !== null
      ? [
          {
            level: "look" as const,
            title: empty,
            value: "0 件",
            detail: null,
            open: here,
          },
        ]
      : []),
  ];
}

export function proactiveCounts(context: ScreenContext) {
  const rounds = wakeRounds(context);
  return { looked: rounds.length, spoke: rounds.filter((round) => round.spoke).length };
}

export function proactiveFinding(context: ScreenContext): Finding {
  const issues = proactiveIssues(context);
  const { looked, spoke } = proactiveCounts(context);
  const last = context.facts.usage.lastWakeAt;
  const facts = `${thisRange(context)}看了 ${looked} 件事，开口 ${spoke} 次`;
  const worst = issues.find((issue) => issue.level === "bad") ?? issues[0];
  if (worst)
    return {
      judgement: worst.level === "bad" ? "bad" : "unsure",
      title: [
        worst.title,
        ...(worst.value === "断了" || worst.value === "0 件" ? [] : [worst.value]),
      ].join("："),
      detail: facts,
      issues,
    };
  if (last === null)
    return {
      judgement: "unsure",
      title: "还看不出来：还没有一件事叫它看过",
      detail: null,
      issues,
    };
  if (looked === 0)
    return {
      judgement: "good",
      title: `${thisRange(context)}没有，这是正常的`,
      detail: `没有卡住的，下一次回顾定好了。上一次是 ${stamp(Date.parse(last), context.timeZone)}`,
      issues,
    };
  return {
    judgement: "good",
    title: facts,
    detail: looked > spoke ? "其余没打扰你，没有卡住的" : "没有卡住的",
    issues,
  };
}

function reasonRows(context: ScreenContext, spoken: readonly WakeRound[]): DeveloperRow[] {
  const kinds = [...new Set(spoken.map((round) => round.kind))]
    .map((kind) => ({ kind, rounds: spoken.filter((round) => round.kind === kind) }))
    .sort((left, right) => right.rounds.length - left.rounds.length);
  const most = kinds[0]?.rounds.length ?? 1;
  const minutes = context.judgement.followUpMinutes;
  const window = minutes % 60 === 0 ? `${minutes / 60} 小时` : `${minutes} 分钟`;
  return kinds.map(({ kind, rounds }) => {
    const followed = rounds.filter((round) => followedUp(context, round)).length;
    return row({
      title: wakeName(kind),
      value: `${rounds.length} 次`,
      detail: `${followed} 次你 ${window}内接着说了话`,
      bar: { share: rounds.length / most, swatch: "first" },
      open: { screen: "runs", target: `woke:${kind}` },
    });
  });
}

export function proactiveScreen(context: ScreenContext): DeveloperBlock[] {
  const { usage } = context.facts;
  const rounds = wakeRounds(context);
  const across = wakeRoundsAcross(context);
  const spoken = rounds.filter((round) => round.spoke);
  const reviews = rounds.filter((round) => round.kind === REVIEW_EVENT_KIND);
  const issues = proactiveIssues(context).filter(
    (issue) => issue.open.screen === "stuck" || issue.open.target === "only:missed",
  );
  const next = usage.nextReview;
  const count = (list: readonly WakeRound[], slot: { start: number; end: number }) =>
    list.filter((round) => round.at >= slot.start && round.at < slot.end);
  return [
    verdict(proactiveFinding(context)),
    columns({
      title: "看了几件，开口几次",
      format: "count",
      slots: slots(context),
      segments: (slot) => {
        const here = count(across, slot);
        const spoke = here.filter((round) => round.spoke).length;
        return [
          { swatch: "first", value: spoke },
          { swatch: "third", value: here.length - spoke },
        ];
      },
      spoken: (slot) => {
        const here = count(across, slot);
        return `看了 ${here.length} 件，开口 ${here.filter((round) => round.spoke).length} 次`;
      },
      legend: [
        { swatch: "first", label: "开口" },
        { swatch: "third", label: "看了，没打扰你" },
      ],
    }),
    ...section(`开口的 ${spoken.length} 次，因为什么`, reasonRows(context, spoken)),
    ...section("该看的有没有漏", [
      row({
        title: "自己回顾",
        value: `${reviews.length} 次`,
        detail: reviews.length
          ? reviews.some((round) => round.spoke)
            ? `开口 ${reviews.filter((round) => round.spoke).length} 次`
            : "一次没开口"
          : null,
        ...(reviews.length ? { open: { screen: "reviews", target: null } as const } : {}),
      }),
      row({
        title: "下一次回顾",
        value: next ? stamp(Date.parse(next.dueAt), context.timeZone) : "没有定",
        valueTone: next || usage.lastWakeAt === null ? "ink" : "red",
        detail: next?.status === "paused" ? "暂停着" : null,
      }),
      ...issues.map((issue) =>
        row({
          title: issue.title,
          value: issue.value,
          valueTone: "red",
          detail: issue.detail,
          open: issue.open,
        }),
      ),
    ]),
  ];
}

export function reviewsScreen(context: ScreenContext): DeveloperBlock[] {
  const reviews = wakeRounds(context)
    .filter((round) => round.kind === REVIEW_EVENT_KIND)
    .sort((left, right) => right.at - left.at);
  const streak = silentReviewStreak(context);
  const spoke = reviews.filter((round) => round.spoke).length;
  const costs = confirmedCosts(context);
  const needed = context.judgement.silentReviews;
  return [
    verdict(
      streak >= needed
        ? {
            judgement: "unsure",
            title: `连着 ${streak} 次没开口，点进去看它为什么不说`,
            detail: `满 ${needed} 次没开口就提醒你`,
          }
        : reviews.length
          ? {
              judgement: spoke ? "good" : "unsure",
              title: spoke
                ? `回顾 ${reviews.length} 次，开口 ${spoke} 次`
                : `还看不出来：回顾 ${reviews.length} 次，都没开口`,
              detail: `连着 ${needed} 次没开口才提醒你`,
            }
          : { judgement: "unsure", title: `${thisRange(context)}没有回顾`, detail: null },
    ),
    {
      kind: "card",
      rows: reviews.length
        ? reviews.map((round) => {
            const cost = round.runId === null ? undefined : costs.get(round.runId);
            return row({
              title: "回顾",
              icon: "bolt",
              detail: [
                stamp(round.at, context.timeZone),
                round.spoke ? "开口了" : "没出声",
                ...(cost === undefined ? [] : [money(cost)]),
              ].join(" · "),
              open: round.runId === null ? null : { screen: "run", target: round.runId },
            });
          })
        : [noneRow()],
    },
  ];
}

export function stuckScreen(context: ScreenContext): DeveloperBlock[] {
  const { stuckWakes } = context.facts.usage;
  const runs = new Map(runsIn(context).map((run) => [run.id, run]));
  return [
    verdict(
      stuckWakes.length
        ? {
            judgement: "bad",
            title: `${stuckWakes.length} 件没处理成，不会自己重来`,
            detail: stuckSpan(context),
          }
        : { judgement: "good", title: "没有没处理成的事", detail: null },
    ),
    {
      kind: "card",
      rows: stuckWakes.length
        ? [...stuckWakes]
            .reverse()
            .slice(0, STUCK_SHOWN)
            .map((wake) => {
              const run = wake.runId === null ? undefined : runs.get(wake.runId);
              return row({
                title: run ? runTitle(context, run) : wakeName(wake.kind),
                detail: stamp(Date.parse(wake.createdAt), context.timeZone),
                icon: "bolt",
                open: wake.runId === null ? null : { screen: "run", target: wake.runId },
              });
            })
        : [noneRow("没有")],
    },
  ];
}
