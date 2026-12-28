import type { DeveloperRunFact } from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock } from "@himawari-agent/gateway-contracts";
import {
  deployTicks,
  fastTally,
  firstTextMs,
  isChat,
  runsIn,
  type ScreenContext,
  usedTools,
} from "./context.js";
import { percent, row, seconds } from "./format.js";
import { judgeShare, type Tally } from "./judge.js";
import { runRow } from "./runs.js";
import { type Finding, section, thisRange, verdict } from "./say.js";

const SLOWEST = 5;

function share(tally: Tally): string {
  return percent(tally.total ? tally.hits / tally.total : null);
}

export function isSlow(context: ScreenContext, run: DeveloperRunFact): boolean {
  const ms = firstTextMs(run);
  return isChat(run) && ms !== null && ms > context.judgement.fastAnswerSeconds * 1000;
}

export function compactedRuns(context: ScreenContext): ReadonlySet<string> {
  return new Set(
    context.facts.calls.filter((call) => call.purpose === "compaction").map((call) => call.runId),
  );
}

export function compactedBeforeSpeaking(context: ScreenContext): ReadonlySet<string> {
  const spokeAt = new Map(
    runsIn(context).map((run) => [run.id, run.firstTextAt ? Date.parse(run.firstTextAt) : null]),
  );
  return new Set(
    context.facts.calls
      .filter((call) => {
        const spoke = spokeAt.get(call.runId) ?? null;
        return (
          call.purpose === "compaction" && spoke !== null && Date.parse(call.occurredAt) <= spoke
        );
      })
      .map((call) => call.runId),
  );
}

export type SlowPart = "tool" | "compacted" | "model";

export const SLOW_PARTS: readonly { readonly key: SlowPart; readonly title: string }[] = [
  { key: "tool", title: "先去用工具" },
  { key: "compacted", title: "用工具，又中途压缩以前的对话" },
  { key: "model", title: "模型自己慢" },
];

export function slowPart(run: DeveloperRunFact, compacted: ReadonlySet<string>): SlowPart {
  if (!usedTools(run)) return "model";
  return compacted.has(run.id) ? "compacted" : "tool";
}

export function speedFinding(context: ScreenContext): Finding {
  const { judgement } = context;
  const runs = runsIn(context);
  const all = fastTally(context, runs);
  const withTools = fastTally(context, runs.filter(usedTools));
  const without = fastTally(
    context,
    runs.filter((run) => !usedTools(run)),
  );
  const target = judgement.fastSharePermille / 1000;
  const limit = `${judgement.fastAnswerSeconds} 秒`;
  const goal = `目标 ${percent(target)}`;
  const slowWithTools = judgeShare(withTools, target, judgement) === "bad";
  if (slowWithTools && judgeShare(without, target, judgement) !== "bad")
    return {
      judgement: "bad",
      title: `慢在用工具：只有 ${share(withTools)} 能在 ${limit}内开口`,
      detail: `不用工具时 ${share(without)}。${goal}，${thisRange(context)} ${all.total} 轮`,
      issues: [
        {
          level: "bad",
          title: "要用工具时，开口慢",
          value: share(withTools),
          detail: `${limit}内开口的占比，${goal}`,
          open: { screen: "ttft", target: null },
        },
      ],
    };
  const judged = judgeShare(all, target, judgement);
  if (judged === "bad")
    return {
      judgement: "bad",
      title: `只有 ${share(all)} 能在 ${limit}内开口`,
      detail: `${goal}，${thisRange(context)} ${all.total} 轮`,
      issues: [
        {
          level: "bad",
          title: "开口慢",
          value: share(all),
          detail: `${limit}内开口的占比，${goal}`,
          open: { screen: "ttft", target: null },
        },
      ],
    };
  if (judged === "good")
    return {
      judgement: "good",
      title: `${share(all)} 在 ${limit}内开口`,
      detail: `${goal}，${thisRange(context)} ${all.total} 轮`,
      issues: [],
    };
  return {
    judgement: "unsure",
    title: `还看不出来：${thisRange(context)}有 ${all.total} 轮`,
    detail:
      all.total < judgement.minimumRounds
        ? `${all.hits} 轮在 ${limit}内开口。满 ${judgement.minimumRounds} 轮才判好坏`
        : `${share(all)} 在 ${limit}内开口，${goal}。轮数还不够分出好坏`,
    issues: [],
  };
}

export function speedScreen(context: ScreenContext): DeveloperBlock[] {
  const thresholdMs = context.judgement.fastAnswerSeconds * 1000;
  const timed = runsIn(context)
    .filter(isChat)
    .flatMap((run) => {
      const ms = firstTextMs(run);
      return ms === null ? [] : [{ run, ms }];
    });
  const slowestMs = Math.max(1, ...timed.map(({ ms }) => ms));
  const slow = timed
    .filter(({ run }) => isSlow(context, run))
    .sort((left, right) => right.ms - left.ms);
  const compacted = compactedBeforeSpeaking(context);
  const parts = SLOW_PARTS.map((part) => ({
    ...part,
    count: slow.filter(({ run }) => slowPart(run, compacted) === part.key).length,
  })).filter((part) => part.count > 0);
  return [
    verdict(speedFinding(context)),
    {
      kind: "scatter",
      from: context.from,
      to: context.to,
      thresholdMs,
      deploys: deployTicks(context),
      legend: [
        { swatch: "tool", label: "先用了工具" },
        { swatch: "model", label: "没用工具" },
        { swatch: "fail", label: `超过 ${context.judgement.fastAnswerSeconds} 秒` },
      ],
      points: timed.map(({ run, ms }) => ({
        t: Date.parse(run.createdAt),
        ms,
        scale: Math.min(1, ms / slowestMs),
        lead: usedTools(run) ? "tool" : "model",
        parts: [],
        row: runRow(context, run),
      })),
    },
    ...section(
      `慢的 ${slow.length} 轮，慢在哪`,
      parts.map((part) =>
        row({
          title: part.title,
          value: `${part.count} 轮`,
          bar: { share: part.count / slow.length, swatch: "first" },
          open: { screen: "runs", target: `slow:${part.key}` },
        }),
      ),
    ),
    ...section(
      "最慢的",
      slow.slice(0, SLOWEST).map(({ run, ms }) =>
        runRow(context, run, {
          value: seconds(ms),
          tag: compacted.has(run.id) ? "中途压缩" : null,
        }),
      ),
    ),
  ];
}
