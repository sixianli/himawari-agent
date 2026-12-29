import type {
  DeveloperBlock,
  DeveloperRow,
  DeveloperScreenRoute,
} from "@himawari-agent/gateway-contracts";
import { hitchProblem, reportsIn } from "./app.js";
import {
  MODEL_ERROR_RATE_RED,
  modelErrorRate,
  type ScreenContext,
  unexpectedRestarts,
  within,
} from "./context.js";
import { crashDoubt, crashProblem } from "./crashes.js";
import { percent, row } from "./format.js";
import { skippedMessages } from "./memory.js";
import { commitOfRelease } from "./release-history.js";
import { type Finding, verdict } from "./say.js";

interface Part {
  readonly title: string;
  readonly problems: readonly string[];
  readonly doubt?: string | null;
  readonly note: string | null;
  readonly open: DeveloperScreenRoute;
}

export function liveVersion(context: ScreenContext): string | null {
  const latest = context.facts.releases.at(-1);
  if (!latest) return null;
  return commitOfRelease(context.history, latest.release)?.version ?? latest.release;
}

function parts(context: ScreenContext): Part[] {
  const crashed = crashProblem(context);
  const hangs = reportsIn(context, "hang").length;
  const hitch = hitchProblem(context);
  const restarts = unexpectedRestarts(context).length;
  const lastAttempt = context.history.attempts
    .filter((attempt) => attempt.outcome !== "skipped")
    .at(-1);
  const deployFailed =
    lastAttempt?.outcome === "failed" &&
    within(lastAttempt.finishedAt, context.from, context.now + 1);
  const errorRate = modelErrorRate(context);
  const skipped = skippedMessages(context).length;
  return [
    {
      title: "App",
      problems: [
        ...(hitch ? [hitch] : []),
        ...(crashed ? [crashed] : []),
        ...(hangs ? [`卡死 ${hangs} 次`] : []),
      ],
      doubt: crashDoubt(context),
      note: null,
      open: { screen: "app", target: null },
    },
    {
      title: "服务器",
      problems: [
        ...(restarts ? [`意外重启 ${restarts} 次`] : []),
        ...(deployFailed ? ["最近一次上线失败"] : []),
      ],
      note: liveVersion(context),
      open: { screen: "server", target: null },
    },
    {
      title: "模型服务",
      problems:
        errorRate !== null && errorRate > MODEL_ERROR_RATE_RED
          ? [`出错 ${percent(errorRate)}`]
          : [],
      note: null,
      open: { screen: "model", target: null },
    },
    {
      title: "记忆整理",
      problems: skipped ? [`跳过 ${skipped} 条消息`] : [],
      note: null,
      open: { screen: "memory", target: null },
    },
  ];
}

export function healthFinding(context: ScreenContext): Finding {
  const all = parts(context);
  const troubled = all.filter((part) => part.problems.length);
  const doubtful = all.filter((part) => part.doubt);
  const issues = [
    ...troubled.map((part) => ({
      level: "bad" as const,
      title: `${part.title}：${part.problems.join("，")}`,
      value: "",
      detail: null,
      open: part.open,
    })),
    ...doubtful.map((part) => ({
      level: "look" as const,
      title: `${part.title}：${part.doubt}`,
      value: "",
      detail: null,
      open: part.open,
    })),
  ];
  if (troubled.length)
    return {
      judgement: "bad",
      title: `${troubled.map((part) => part.title).join("、")}有问题`,
      detail: troubled.flatMap((part) => part.problems).join("，"),
      issues,
    };
  if (doubtful.length)
    return {
      judgement: "unsure",
      title: `${doubtful.map((part) => part.title).join("、")}还看不出来`,
      detail: doubtful.map((part) => part.doubt).join("，"),
      issues,
    };
  return { judgement: "good", title: `${all.length} 样都正常`, detail: null, issues };
}

function healthRow(part: Part): DeveloperRow {
  return row({
    title: part.title,
    value: part.problems.length ? part.problems.join("，") : part.doubt ? "还看不出来" : "正常",
    valueTone: part.problems.length ? "red" : "sub",
    detail: part.note,
    open: part.open,
  });
}

export function machineScreen(context: ScreenContext): DeveloperBlock[] {
  return [verdict(healthFinding(context)), { kind: "card", rows: parts(context).map(healthRow) }];
}
