import type { DeveloperRunFact } from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import {
  confirmedCosts,
  earlierContext,
  fastTally,
  firstTextMs,
  isChat,
  runsAcross,
  type ScreenContext,
  usedTools,
  within,
} from "./context.js";
import { dollars, percent, row, seconds, stamp } from "./format.js";
import { type ChangeDay, changeDay, type DayTally } from "./judge.js";
import { median } from "./numbers.js";
import { commitOfRelease } from "./release-history.js";
import { tokens } from "./run.js";
import { columns, type Finding, type Slot, section, slots, verdict } from "./say.js";
import { versionTarget } from "./server.js";

const FEWEST_FOR_AVERAGE = 3;

const GROUPS = [
  { name: "用工具的轮次", chart: "用工具时，按时开口的占比", keep: usedTools },
  {
    name: "不用工具的轮次",
    chart: "不用工具时，按时开口的占比",
    keep: (run: DeveloperRunFact) => !usedTools(run),
  },
] as const;

type Group = (typeof GROUPS)[number];

interface Change {
  readonly group: Group;
  readonly found: ChangeDay;
  readonly slot: Slot;
}

function runsOn(runs: readonly DeveloperRunFact[], slot: Slot): DeveloperRunFact[] {
  return runs.filter((run) => within(run.createdAt, slot.start, slot.end));
}

function tallies(context: ScreenContext, group: Group, list: readonly Slot[]): DayTally[] {
  const runs = runsAcross(context).filter(group.keep);
  return list.map((slot) => ({ key: slot.key, ...fastTally(context, runsOn(runs, slot)) }));
}

function changes(context: ScreenContext, list: readonly Slot[]): Change[] {
  return GROUPS.flatMap((group) => {
    const days = tallies(context, group, list).filter((day) => day.total > 0);
    const found = changeDay(days, context.judgement);
    const slot = found && list.find((entry) => entry.key === found.key);
    return found && slot ? [{ group, found, slot }] : [];
  }).sort(
    (left, right) =>
      Number(right.found.direction === "worse") - Number(left.found.direction === "worse"),
  );
}

function releasesAcross(context: ScreenContext) {
  const seen = new Map(
    [...(earlierContext(context)?.facts.releases ?? []), ...context.facts.releases].map(
      (release) => [release.startedAt, release],
    ),
  );
  return [...seen.values()].sort((left, right) => left.startedAt.localeCompare(right.startedAt));
}

function releasesOn(context: ScreenContext, slot: Slot) {
  return releasesAcross(context).filter((release) =>
    within(release.startedAt, slot.start, slot.end),
  );
}

function mostUsed(models: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const model of models) counts.set(model, (counts.get(model) ?? 0) + 1);
  return [...counts].sort((left, right) => right[1] - left[1])[0]?.[0] ?? null;
}

function modelSwitchedOn(
  context: ScreenContext,
  slot: Slot,
): { readonly from: string; readonly to: string } | null {
  const chats = new Set(
    runsAcross(context)
      .filter(isChat)
      .map((run) => run.id),
  );
  const calls = [...(earlierContext(context)?.facts.calls ?? []), ...context.facts.calls].filter(
    (call) => call.purpose === "chat" && chats.has(call.runId),
  );
  const models = (keep: (at: number) => boolean) =>
    calls.filter((call) => keep(Date.parse(call.occurredAt))).map((call) => call.model);
  const earlier = models((at) => at < slot.start);
  const from = mostUsed(earlier);
  const to = mostUsed(
    models((at) => at >= slot.start && at < slot.end).filter((model) => !earlier.includes(model)),
  );
  const since = mostUsed(models((at) => at >= slot.start));
  return from && to && since !== from ? { from, to } : null;
}

function bareModel(model: string): string {
  return model.slice(model.lastIndexOf("/") + 1);
}

function whatChanged(context: ScreenContext, slot: Slot): string {
  const switched = modelSwitchedOn(context, slot);
  const released = releasesOn(context, slot).length;
  if (switched)
    return `那天主对话的模型从 ${bareModel(switched.from)} 换成了 ${bareModel(switched.to)}${
      released ? `，另外上线 ${released} 次` : ""
    }`;
  return released ? `那天上线 ${released} 次` : "那天没有上线，对不上任何一次改动";
}

function shareText(tally: { readonly hits: number; readonly total: number }): string {
  return `${percent(tally.hits / tally.total)}（${tally.total} 轮）`;
}

export function changesFinding(context: ScreenContext): Finding {
  const list = slots(context);
  const [first] = changes(context, list);
  if (first) {
    const { found, group, slot } = first;
    const worse = found.direction === "worse";
    const title = `${slot.spoken}起，${group.name}${worse ? "变慢了" : "变快了"}`;
    return {
      judgement: worse ? "bad" : "good",
      title,
      detail: `${context.judgement.fastAnswerSeconds} 秒内开口从 ${shareText(found.before)}变成 ${shareText(found.after)}。${whatChanged(context, slot)}`,
      issues: worse
        ? [
            {
              level: "bad",
              title,
              value: percent(found.after.hits / found.after.total),
              detail: `之前 ${percent(found.before.hits / found.before.total)}`,
              open: { screen: "changes", target: null },
            },
          ]
        : [],
    };
  }
  const total = fastTally(context, runsAcross(context)).total;
  return total >= 2 * context.judgement.minimumRounds
    ? {
        judgement: "good",
        title: "看不出变化",
        detail: `比了 ${total} 轮，没有哪天起明显变快或变慢`,
        issues: [],
      }
    : {
        judgement: "unsure",
        title: `还看不出来：只有 ${total} 轮`,
        detail: `前后各满 ${context.judgement.minimumRounds} 轮才能比`,
        issues: [],
      };
}

function trend(
  title: string,
  format: "usd" | "tokens",
  list: readonly Slot[],
  chosen: Slot | undefined,
  value: (slot: Slot) => number | null,
  spoken: (value: number) => string,
): DeveloperBlock[] {
  const first = list[0];
  const last = list.at(-1);
  const points = list.map((slot) => ({
    t: Math.round((slot.start + slot.end) / 2),
    v: value(slot),
  }));
  const known = points.flatMap(({ v }) => (v === null ? [] : [v]));
  if (!first || !last || !known.length) return [];
  const here = chosen ? value(chosen) : null;
  return [
    {
      kind: "timeline",
      title,
      header: chosen ? `${chosen.spoken} ${here === null ? "次数太少" : spoken(here)}` : null,
      from: first.start,
      to: last.end,
      points,
      dots: false,
      minimum: 0,
      maximum: Math.max(...known) * 1.15 || 1,
      target: null,
      redBelow: null,
      redAbove: null,
      format,
      deploys: [],
    },
  ];
}

function averageOf(values: readonly number[]): number | null {
  return values.length < FEWEST_FOR_AVERAGE
    ? null
    : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function slowSteps(context: ScreenContext, change: Change): DeveloperRow[] {
  const before = earlierContext(context);
  const all = [...(before ? [before.facts] : []), context.facts];
  const runs = new Map(
    runsAcross(context)
      .filter((run) => isChat(run) && change.group.keep(run) && firstTextMs(run) !== null)
      .map((run) => [run.id, run]),
  );
  const isAfter = (runId: string) =>
    Date.parse(runs.get(runId)?.createdAt ?? "") >= change.slot.start;
  const purposes = new Map(
    all.flatMap((facts) => facts.calls).map((call) => [call.invocationId, call.purpose]),
  );
  const invocations = all
    .flatMap((facts) => facts.invocations)
    .filter((invocation) => runs.has(invocation.runId));
  const waits = invocations.flatMap((invocation) => {
    const spoke = runs.get(invocation.runId)?.firstTextAt ?? "";
    return invocation.firstChunkAt !== null &&
      invocation.startedAt <= spoke &&
      purposes.get(invocation.invocationId) === "chat"
      ? [
          {
            runId: invocation.runId,
            ms: Date.parse(invocation.firstChunkAt) - Date.parse(invocation.startedAt),
          },
        ]
      : [];
  });
  const compactions = invocations.flatMap((invocation) =>
    invocation.endedAt !== null && purposes.get(invocation.invocationId) === "compaction"
      ? [
          {
            runId: invocation.runId,
            ms: Date.parse(invocation.endedAt) - Date.parse(invocation.startedAt),
          },
        ]
      : [],
  );
  const tools = all
    .flatMap((facts) => facts.tools)
    .flatMap((call) =>
      runs.has(call.runId) && call.durationMs !== null
        ? [{ runId: call.runId, ms: call.durationMs }]
        : [],
    );
  const step = (title: string, entries: readonly { runId: string; ms: number }[]) => {
    const middle = (after: boolean) =>
      median(entries.filter((entry) => isAfter(entry.runId) === after).map((entry) => entry.ms));
    const [then, now] = [middle(false), middle(true)];
    if (then === null && now === null) return [];
    const later = entries.filter((entry) => isAfter(entry.runId));
    return [
      row({
        title,
        value: `${then === null ? "没有" : seconds(then)} → ${now === null ? "没有" : seconds(now)}`,
        detail: `之后 ${change.found.after.total} 轮里 ${new Set(later.map((entry) => entry.runId)).size} 轮碰上`,
      }),
    ];
  };
  return [
    ...step("每次等模型开口", waits),
    ...step("中途压缩以前的对话", compactions),
    ...step("每次用工具", tools),
  ];
}

export function changesScreen(context: ScreenContext): DeveloperBlock[] {
  const list = slots(context);
  const [change] = changes(context, list);
  const shownGroup = change?.group ?? GROUPS[0];
  const days = new Map(tallies(context, shownGroup, list).map((day) => [day.key, day]));
  const chosen = list.find((slot) => slot.key === context.target) ?? change?.slot ?? list.at(-1);
  const costs = new Map([
    ...confirmedCosts({ ...context, facts: earlierContext(context)?.facts ?? context.facts }),
    ...confirmedCosts(context),
  ]);
  const chats = runsAcross(context).filter(isChat);
  const calls = [...(earlierContext(context)?.facts.calls ?? []), ...context.facts.calls].filter(
    (call) => call.purpose === "chat",
  );
  const released = chosen ? releasesOn(context, chosen) : [];
  return [
    verdict(changesFinding(context)),
    columns({
      title: shownGroup.chart,
      hint: `${context.judgement.fastAnswerSeconds} 秒内算按时`,
      format: "percent",
      maximum: 1,
      slots: list,
      segments: (slot) => {
        const day = days.get(slot.key);
        const worse = change?.found.direction === "worse" && slot.start >= change.slot.start;
        return day?.total
          ? [{ swatch: worse ? "fail" : "first", value: day.hits / day.total }]
          : [];
      },
      spoken: (slot) => {
        const day = days.get(slot.key);
        return day?.total ? `${day.total} 轮里 ${day.hits} 轮` : "没有轮次";
      },
    }),
    ...trend(
      "回你一轮花多少",
      "usd",
      list,
      chosen,
      (slot) =>
        averageOf(
          runsOn(chats, slot).flatMap((run) => {
            const cost = costs.get(run.id);
            return cost === undefined ? [] : [cost];
          }),
        ),
      dollars,
    ),
    ...trend(
      "每次发给模型多少",
      "tokens",
      list,
      chosen,
      (slot) =>
        averageOf(
          calls
            .filter((call) => within(call.occurredAt, slot.start, slot.end))
            .map((call) => call.inputTokens),
        ),
      (value) => `${tokens(Math.round(value))} token`,
    ),
    columns({
      title: "上线几次",
      hint: "点一根柱子看上线了什么",
      format: "count",
      slots: list,
      selected: chosen?.key ?? null,
      segments: (slot) => [{ swatch: "first", value: releasesOn(context, slot).length }],
      spoken: (slot) => `上线 ${releasesOn(context, slot).length} 次`,
      open: (slot) => ({ screen: "changes", target: slot.key }),
    }),
    ...(change ? section("慢在哪一段，前后各多少", slowSteps(context, change)) : []),
    ...(chosen
      ? section(
          `${chosen.spoken}上线了什么`,
          released.length
            ? [...released].reverse().map((release) => {
                const commit = commitOfRelease(context.history, release.release);
                return row({
                  title: commit?.title ?? "这一版没记下改了什么",
                  detail: [
                    stamp(Date.parse(release.startedAt), context.timeZone),
                    ...(commit?.pr ? [`#${commit.pr}`] : []),
                  ].join(" · "),
                  open: { screen: "version", target: versionTarget(release) },
                });
              })
            : [row({ title: "这天没有上线", titleTone: "sub" })],
        )
      : []),
  ];
}
