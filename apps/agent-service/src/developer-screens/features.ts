import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import { recordedSince, runsIn, type ScreenContext, within } from "./context.js";
import { featureSuiteRows, featureSuites } from "./evals.js";
import { HOUR_MS, percent, row } from "./format.js";

export const PROPOSAL_IGNORED_AFTER_MS = 24 * HOUR_MS;

interface Feature {
  readonly key: string;
  readonly title: string;
  readonly short: string;
  readonly evals: string;
  readonly shown: (context: ScreenContext) => boolean;
  readonly value: (context: ScreenContext) => string;
  readonly usage: (context: ScreenContext) => DeveloperRow[];
}

function inRange<T>(context: ScreenContext, list: readonly T[], at: (entry: T) => string): T[] {
  return list.filter((entry) => within(at(entry), context.from, context.to));
}

export function proposalOutcomes(context: ScreenContext) {
  const proposals = inRange(context, context.facts.usage.proposals, (entry) => entry.createdAt);
  const taken = proposals.filter(
    (entry) => entry.outcome === "accepted" || entry.outcome === "chose",
  ).length;
  const refused = proposals.filter(
    (entry) => entry.outcome === "rejected" || entry.outcome === "dismissed",
  ).length;
  const ignored = proposals.filter(
    (entry) =>
      entry.outcome === null &&
      context.now - Date.parse(entry.createdAt) >= PROPOSAL_IGNORED_AFTER_MS,
  ).length;
  const settled = taken + refused + ignored;
  return {
    sent: proposals.length,
    taken,
    refused,
    ignored,
    unwanted: settled ? (refused + ignored) / settled : null,
  };
}

function toolTotals(context: ScreenContext) {
  const runs = recordedSince(runsIn(context), context.facts.recordingStarts.toolCalls);
  const calls = runs.reduce((sum, run) => sum + run.toolCalls, 0);
  const failures = runs.reduce((sum, run) => sum + run.toolFailures, 0);
  return { calls, failures, rate: calls ? failures / calls : null };
}

function evalMisses(context: ScreenContext, feature: string): string {
  const graded = featureSuites(context, feature).filter(
    (standing) => standing.latest.questions !== null,
  );
  if (!graded.length) return "没有成绩";
  const total = graded.reduce((sum, standing) => sum + (standing.latest.questions?.length ?? 0), 0);
  const wrong = graded.reduce(
    (sum, standing) => sum + (standing.latest.questions?.filter((entry) => !entry.ok).length ?? 0),
    0,
  );
  return `${wrong} / ${total}`;
}

function subthreads(context: ScreenContext) {
  return inRange(context, context.facts.usage.subthreads, (entry) => entry.createdAt);
}

const FEATURES: readonly Feature[] = [
  {
    key: "memory",
    title: "长期记忆",
    short: "评测漏掉",
    evals: "memory",
    shown: () => true,
    value: (context) => evalMisses(context, "memory"),
    usage: (context) => {
      const undone = inRange(
        context,
        context.facts.usage.undoneMemoryBatches,
        (entry) => entry.undoneAt,
      );
      return [
        row({
          title: "你撤回的记忆改动",
          value: `${undone.length} 批`,
          open: { screen: "memory", target: null },
        }),
      ];
    },
  },
  {
    key: "apps",
    title: "接应用办事",
    short: "工具失败率",
    evals: "apps",
    shown: () => true,
    value: (context) => percent(toolTotals(context).rate),
    usage: (context) => {
      const tools = toolTotals(context);
      const approvals = inRange(context, context.facts.usage.approvals, (entry) => entry.decidedAt);
      const denied = approvals.filter((entry) => entry.status === "denied").length;
      const undone = inRange(context, context.facts.usage.undoneActions, (entry) => entry.at);
      const reconnects = context.facts.usage.reconnects;
      return [
        row({
          title: "工具调用失败率",
          value: percent(tools.rate),
          open: { screen: "tools", target: null },
        }),
        row({
          title: "你拒绝的批准",
          value: `${denied} / ${approvals.length}`,
          open: { screen: "runs", target: "denied" },
        }),
        row({
          title: "做完又撤回",
          value: `${undone.length} 次`,
          open: { screen: "runs", target: "undone" },
        }),
        row({
          title: "要重新授权的连接",
          value: `${reconnects.length} 个`,
          valueTone: reconnects.length ? "red" : "ink",
          open: { screen: "server", target: null },
        }),
      ];
    },
  },
  {
    key: "proactive",
    title: "主动",
    short: "提案被拒或没理",
    evals: "proactive",
    shown: () => true,
    value: (context) => percent(proposalOutcomes(context).unwanted),
    usage: (context) => {
      const outcomes = proposalOutcomes(context);
      const met = inRange(context, context.facts.usage.conditionsMet, (entry) => entry.at);
      return [
        row({
          title: "发出的提案",
          value: `${outcomes.sent} 条`,
          open: { screen: "runs", target: "proposed" },
        }),
        row({
          title: "你采纳 / 没理 / 拒绝",
          value: `${outcomes.taken} / ${outcomes.ignored} / ${outcomes.refused}`,
          open: { screen: "runs", target: "proposed" },
        }),
        row({ title: "条件满足、触发了的任务", value: `${met.length} 个` }),
      ];
    },
  },
  {
    key: "tasks",
    title: "拆任务",
    short: "子任务失败",
    evals: "conversation",
    shown: () => true,
    value: (context) => `${subthreads(context).filter((entry) => entry.failed).length} 次`,
    usage: (context) => {
      const list = subthreads(context);
      const runs = new Set(list.map((entry) => entry.runId));
      return [
        row({
          title: "拆了子任务的轮次",
          value: `${runs.size} 轮`,
          open: { screen: "runs", target: "subtasks" },
        }),
        row({
          title: "子任务失败 / 卡住",
          value: `${list.filter((entry) => entry.failed).length} / ${list.filter((entry) => entry.stuck).length}`,
          open: { screen: "runs", target: "subtaskfailed" },
        }),
        row({
          title: "你停掉的子任务",
          value: `${list.filter((entry) => entry.status === "stopped").length} 个`,
          open: { screen: "runs", target: "subtaskstopped" },
        }),
      ];
    },
  },
  {
    key: "onboarding",
    title: "新用户起步",
    short: "导入的记忆",
    evals: "onboarding",
    shown: (context) =>
      inRange(context, context.facts.usage.imports, (entry) => entry.createdAt).length > 0,
    value: (context) =>
      `${inRange(context, context.facts.usage.imports, (entry) => entry.createdAt).reduce((sum, entry) => sum + entry.items, 0)} 条`,
    usage: (context) => {
      const imports = inRange(context, context.facts.usage.imports, (entry) => entry.createdAt);
      return [
        row({ title: "导入", value: `${imports.length} 批` }),
        row({
          title: "导入后又撤回",
          value: `${imports.filter((entry) => entry.undone).length} 批`,
        }),
      ];
    },
  },
];

export function featureRows(context: ScreenContext): DeveloperRow[] {
  return FEATURES.filter((feature) => feature.shown(context)).map((feature) =>
    row({
      title: feature.title,
      detail: feature.short,
      value: feature.value(context),
      open: { screen: "feature", target: feature.key },
    }),
  );
}

export function featureTitle(context: ScreenContext): string | null {
  return FEATURES.find((feature) => feature.key === context.target)?.title ?? null;
}

export function featureScreen(context: ScreenContext): DeveloperBlock[] {
  const feature = FEATURES.find((entry) => entry.key === context.target);
  if (!feature) return [{ kind: "card", rows: [row({ title: "没有这个功能", titleTone: "sub" })] }];
  return [
    { kind: "section", title: "实际使用" },
    { kind: "card", rows: feature.usage(context) },
    { kind: "section", title: "评测" },
    { kind: "card", rows: featureSuiteRows(context, feature.evals) },
  ];
}
