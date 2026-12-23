import type { DeveloperRunFact } from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import {
  isChat,
  isHalted,
  localDays,
  runDurationMs,
  runsIn,
  runVersion,
  type ScreenContext,
  within,
} from "./context.js";
import { row, seconds, stamp } from "./format.js";

const MODEL = "模型调用";
const TOOL = "工具调用";
const SERVER = "服务器";
const NO_CODE = "none";

const CAUSES: Readonly<Record<string, { readonly name: string; readonly where: string }>> = {
  PI_MODEL_RATE_LIMITED: { name: "模型服务限流（429）", where: MODEL },
  PI_MODEL_QUOTA_EXCEEDED: { name: "模型服务额度用完或要付费", where: MODEL },
  PI_MODEL_AUTH_FAILED: { name: "模型服务不认密钥（401/403）", where: MODEL },
  PI_MODEL_KEY_REJECTED: { name: "模型服务说密钥不对（401）", where: MODEL },
  PI_MODEL_REFUSED: { name: "模型服务拒绝使用（403，常见是套餐到期）", where: MODEL },
  PI_MODEL_GONE: { name: "模型服务说这个模型没了（404/410）", where: MODEL },
  PI_MODEL_UNAVAILABLE: { name: "模型服务出错（5xx）", where: MODEL },
  PI_MODEL_ERROR: { name: "模型服务报错", where: MODEL },
  PI_CONTEXT_WINDOW_EXHAUSTED: { name: "上下文太长，模型没地方写回答", where: MODEL },
  PI_FINAL_ANSWER_EMPTY: { name: "模型最后没写回答", where: MODEL },
  RUNTIME_FINAL_ANSWER_INVALID: { name: "最后的回答不合格式", where: MODEL },
  MODEL_ROUTE_UNAVAILABLE: { name: "没有能用的模型", where: MODEL },
  PI_TOOL_LOOP_DETECTED: { name: "同一个工具绕圈调用", where: TOOL },
  RUNTIME_TOOL_EXECUTION_UNRESOLVED: { name: "工具跑完没有结果", where: TOOL },
  RUNTIME_TOOL_CHECKPOINT_FAILED: { name: "工具结果没存下", where: TOOL },
  RUNTIME_KNOWN_RESULT_UNAVAILABLE: { name: "工具结果读不回来", where: TOOL },
  RUNTIME_TOOL_RESULT_UNKNOWN: { name: "不知道工具办没办成", where: TOOL },
  RUN_EXECUTION_DEADLINE_EXCEEDED: { name: "一步卡住，一直没有动静", where: SERVER },
  RUNTIME_ATTEMPT_INTERRUPTED: { name: "跑到一半服务重启", where: SERVER },
  PI_RUNTIME_DID_NOT_SETTLE: { name: "Agent 循环没有收尾", where: SERVER },
  PI_RUNTIME_ERROR: { name: "Agent 循环出错", where: SERVER },
  PI_UNKNOWN_EVENT_TYPE: { name: "Agent 循环收到不认识的事件", where: SERVER },
  RUNTIME_COMPLETION_OUTPUT_MISSING: { name: "跑完了但回答丢了", where: SERVER },
  WORKER_BUDGET_EXCEEDED: { name: "花费到了这一轮的上限", where: SERVER },
  WORKER_PROGRESS_BUDGET_EXCEEDED: { name: "步数到了这一轮的上限", where: SERVER },
  SANDBOX_ADMINISTRATOR_CONFIRMED_CLEANUP: { name: "工作区被手动清理", where: SERVER },
};

export function causeOf(code: string | null): {
  readonly key: string;
  readonly name: string;
  readonly where: string;
} {
  if (code === null) return { key: NO_CODE, name: "没记下原因", where: "—" };
  const known = CAUSES[code];
  return known ? { key: code, ...known } : { key: code, name: code, where: "—" };
}

function failedIn(context: ScreenContext): DeveloperRunFact[] {
  return runsIn(context)
    .filter((run) => run.status === "failed")
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export function runFlags(run: DeveloperRunFact): string[] {
  return [
    ...(run.status === "failed" ? ["失败"] : []),
    ...(isHalted(run) ? [run.denied > 0 ? "你拒绝" : "你叫停"] : []),
    ...(run.toolFailures > 0 ? ["工具出错"] : []),
  ];
}

export function runTitle(context: ScreenContext, run: DeveloperRunFact): string {
  return context.questions.get(run.id) ?? (isChat(run) ? "对话" : "收件箱");
}

export function runRow(context: ScreenContext, run: DeveloperRunFact): DeveloperRow {
  const flags = runFlags(run);
  return row({
    title: runTitle(context, run),
    detail: [
      stamp(Date.parse(run.createdAt), context.timeZone),
      seconds(runDurationMs(run)),
      `工具 ${run.toolCalls} 次`,
      runVersion(context, run),
    ].join(" · "),
    value: flags.length ? flags.join("、") : null,
    valueTone: run.status === "failed" ? "red" : "sub",
    open: { screen: "run", target: run.id },
  });
}

export function failedScreen(context: ScreenContext): DeveloperBlock[] {
  const failed = failedIn(context);
  const days = localDays(context.from, context.to, context.timeZone);
  const perDay = days.map((day) => ({
    label: day.key.slice(5),
    value: failed.filter((run) => within(run.createdAt, day.start, day.end)).length,
  }));
  const groups = new Map<string, DeveloperRunFact[]>();
  for (const run of failed) {
    const key = causeOf(run.failureCode).key;
    groups.set(key, [...(groups.get(key) ?? []), run]);
  }
  const causes = [...groups.entries()].sort((left, right) => right[1].length - left[1].length);
  return [
    {
      kind: "headline",
      items: [
        {
          value: `${failed.length} 轮`,
          valueTone: failed.length ? "red" : "ink",
          label: `失败 · 共 ${runsIn(context).length} 轮`,
          sub: null,
          subTone: "sub",
        },
      ],
    },
    {
      kind: "bars",
      bars: perDay,
      maximum: Math.max(3, ...perDay.map((day) => day.value)),
      redFrom: 1,
      format: "count",
    },
    ...(causes.length
      ? [
          { kind: "section" as const, title: "按原因" },
          {
            kind: "card" as const,
            rows: causes.map(([key, runs]) => {
              const cause = causeOf(runs[0]?.failureCode ?? null);
              return row({
                title: cause.name,
                detail: cause.where,
                value: `${runs.length} 轮`,
                valueTone: "red",
                open: { screen: "cause", target: key },
              });
            }),
          },
          { kind: "section" as const, title: "这几轮" },
          {
            kind: "card" as const,
            rows: failed.slice(0, 6).map((run) =>
              row({
                title: stamp(Date.parse(run.createdAt), context.timeZone),
                value: runVersion(context, run),
                valueTone: "sub",
                open: { screen: "run", target: run.id },
              }),
            ),
          },
        ]
      : []),
  ];
}

export function causeScreen(context: ScreenContext): DeveloperBlock[] {
  const key = context.target ?? NO_CODE;
  const runs = failedIn(context).filter((run) => causeOf(run.failureCode).key === key);
  const cause = causeOf(key === NO_CODE ? null : key);
  return [
    {
      kind: "pairs",
      pairs: [
        { key: "错误", value: cause.name, valueTone: "ink" },
        { key: "出在", value: cause.where, valueTone: "ink" },
        { key: "次数", value: String(runs.length), valueTone: "ink" },
        {
          key: "涉及版本",
          value: [...new Set(runs.map((run) => runVersion(context, run)))].join("、") || "—",
          valueTone: "ink",
        },
      ],
    },
    { kind: "section", title: "这几轮 · 点进去看是哪一步" },
    {
      kind: "card",
      rows: runs.length
        ? runs.map((run) => runRow(context, run))
        : [row({ title: "这段时间没有", titleTone: "sub" })],
    },
  ];
}
