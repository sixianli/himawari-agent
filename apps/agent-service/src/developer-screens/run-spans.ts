import type {
  DeveloperRunCall,
  DeveloperRunDetail,
  DeveloperRunTool,
} from "@himawari-agent/application/developer-metrics";
import type { ModelRequestPart } from "@himawari-agent/application/model-usage";

export const ACTIVE_RUN_STATUSES: ReadonlySet<string> = new Set([
  "accepted",
  "building_context",
  "running",
  "awaiting_approval",
  "reconciling_external_result",
]);

const PURPOSES: Readonly<Record<string, string>> = {
  "thread-title": "起标题",
  "step-result": "写步骤的结果",
  "memory-capture": "记下记忆",
  "memory-episode": "记这一段",
  "memory-consolidation": "整理记忆",
  "mail-judgment": "判断邮件",
  "action-review": "审查要办的事",
  "review-prereview": "预审",
  "home-urgency": "判断急不急",
  "rule-review": "审规则",
  compaction: "压缩对话",
  "cache-keepalive": "续缓存",
  project: "做项目",
  judgment: "判断",
  "phone-call": "打电话",
  other: "其他",
};

const TOOL_OUTCOMES: Readonly<Record<string, string>> = {
  failed: "出错",
  not_dispatched: "没执行",
  unresolved: "不知道办没办成",
};

const APPROVALS: Readonly<Record<string, string>> = {
  approved: "你同意了",
  denied: "你拒绝了",
  expired: "过期没答",
  pending: "还在等你",
};

export type SpanKind = "queue" | "prep" | "model" | "tool" | "wait";

export interface Span {
  readonly index: number;
  readonly kind: SpanKind;
  readonly name: string;
  readonly sub: string | null;
  readonly depth: number;
  readonly start: number;
  readonly end: number;
  readonly failed: boolean;
  readonly waits: readonly (readonly [number, number])[];
  readonly firstChunk: number | null;
  readonly call: DeveloperRunCall | null;
  readonly chatNumber: number | null;
  readonly tool: DeveloperRunTool | null;
  readonly children: readonly number[];
  readonly output: Output | null;
  readonly input: ModelRequestPart | null;
  readonly result: ModelRequestPart | null;
}

export type Output =
  | { readonly kind: "parts"; readonly parts: readonly ModelRequestPart[] }
  | { readonly kind: "answer" };

export interface RunView {
  readonly detail: DeveloperRunDetail;
  readonly created: number;
  readonly end: number;
  readonly active: boolean;
  readonly waits: readonly (readonly [number, number])[];
  readonly spans: readonly Span[];
}

function isChatCall(call: DeveloperRunCall): boolean {
  return call.purpose === null || call.purpose === "chat";
}

function stepsOf(call: DeveloperRunCall): readonly ModelRequestPart[] {
  return (call.parts ?? []).filter((part) => part.section === "steps");
}

function outputsOf(chat: readonly DeveloperRunCall[], status: string): Map<string, Output> {
  const outputs = new Map<string, Output>();
  chat.forEach((call, index) => {
    const next = chat[index + 1];
    if (next?.parts && call.parts) {
      const added = stepsOf(next).slice(stepsOf(call).length);
      const stop = added.findIndex((part) => part.kind === "tool_result");
      const said = stop < 0 ? added : added.slice(0, stop);
      if (said.length) outputs.set(call.invocationId, { kind: "parts", parts: said });
    } else if (!next && status === "completed" && call.status === "settled")
      outputs.set(call.invocationId, { kind: "answer" });
  });
  return outputs;
}

function toolPairs(
  chat: readonly DeveloperRunCall[],
): Map<string, { call: ModelRequestPart | null; result: ModelRequestPart | null }[]> {
  const longest = chat
    .map(stepsOf)
    .reduce<readonly ModelRequestPart[]>(
      (best, steps) => (steps.length > best.length ? steps : best),
      [],
    );
  const pairs = new Map<
    string,
    { call: ModelRequestPart | null; result: ModelRequestPart | null }[]
  >();
  const results = new Map<string, number>();
  for (const part of longest) {
    if (part.kind === "tool_call") {
      pairs.set(part.name, [...(pairs.get(part.name) ?? []), { call: part, result: null }]);
    } else if (part.kind === "tool_result") {
      const at = results.get(part.name) ?? 0;
      const list = pairs.get(part.name) ?? [];
      const pair = list[at];
      if (pair) list[at] = { ...pair, result: part };
      else pairs.set(part.name, [...list, { call: null, result: part }]);
      results.set(part.name, at + 1);
    }
  }
  return pairs;
}

function merged(intervals: readonly (readonly [number, number])[]): [number, number][] {
  const sorted = [...intervals].sort((left, right) => left[0] - right[0]);
  const out: [number, number][] = [];
  for (const [start, end] of sorted) {
    const last = out[out.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

function overlap(left: readonly [number, number], right: readonly [number, number]): number {
  return Math.max(0, Math.min(left[1], right[1]) - Math.max(left[0], right[0]));
}

function callSub(
  call: DeveloperRunCall,
  output: Output | undefined,
  active: boolean,
): string | null {
  if (!isChatCall(call)) return null;
  if (call.status === "unknown" || call.status === "released") return "出错";
  if (output?.kind === "answer") return "写回答";
  const tools = output?.parts.filter((part) => part.kind === "tool_call").map((part) => part.name);
  if (tools?.length) return `调用 ${[...new Set(tools)].join("、")}`;
  if (output?.parts.length) return "写回答";
  return call.endedAt === null && active ? "进行中" : null;
}

export function runView(
  detail: DeveloperRunDetail,
  status: string,
  now: number,
  waitedForWords: string | null = null,
): RunView {
  const created = Date.parse(detail.createdAt);
  const active = ACTIVE_RUN_STATUSES.has(status);
  const end = Math.max(created, active ? now : Date.parse(detail.updatedAt));
  const at = (value: string | null, fallback: number) =>
    value === null ? fallback : Math.min(Math.max(Date.parse(value), created), end);
  const calls = detail.calls;
  const chat = calls.filter(isChatCall);
  const outputs = outputsOf(chat, status);
  const pairs = toolPairs(chat);
  const waits = merged(
    detail.approvals.map(
      (approval) => [at(approval.requestedAt, created), at(approval.decidedAt, end)] as const,
    ),
  ).filter(([start, stop]) => stop > start);
  const firstCall = calls[0];
  const draft: Omit<Span, "index" | "children">[] = [];
  const started = detail.waitedFor === null ? created : at(detail.startedAt, end);
  const prepEnd = Math.max(started, firstCall ? at(firstCall.startedAt, end) : end);
  if (detail.waitedFor)
    draft.push({
      kind: "queue",
      name: "排队",
      sub: waitedForWords === null ? "在等前面一件" : `在等“${waitedForWords}”`,
      depth: 0,
      start: created,
      end: started,
      failed: false,
      waits: [],
      firstChunk: null,
      call: null,
      chatNumber: null,
      tool: null,
      output: null,
      input: null,
      result: null,
    });
  if (detail.waitedFor === null || detail.startedAt !== null)
    draft.push({
      kind: "prep",
      name: "准备",
      sub: null,
      depth: 0,
      start: started,
      end: prepEnd,
      failed: false,
      waits: [],
      firstChunk: null,
      call: null,
      chatNumber: null,
      tool: null,
      output: null,
      input: null,
      result: null,
    });
  const eventAt = (type: string) => {
    const found = detail.events.find((event) => event.eventType === type);
    return found ? at(found.occurredAt, created) : null;
  };
  const query = eventAt("memory.query");
  const candidates = eventAt("memory.candidates");
  const picked = eventAt("memory.selection");
  const formed = eventAt("context.formed");
  const recallWasWaitedFor = picked !== null && formed !== null && picked <= formed;
  const child = (name: string, start: number | null, stop: number | null) => {
    if (start === null || stop === null || stop < start || start >= prepEnd) return;
    draft.push({
      kind: "prep",
      name,
      sub: null,
      depth: 1,
      start,
      end: Math.min(stop, prepEnd),
      failed: false,
      waits: [],
      firstChunk: null,
      call: null,
      chatNumber: null,
      tool: null,
      output: null,
      input: null,
      result: null,
    });
  };
  child("找记忆和以前的对话", query, candidates);
  child("判断哪些用得上", candidates, picked);
  child("拼上下文", recallWasWaitedFor ? picked : query, formed);
  const top: Omit<Span, "index" | "children">[] = [];
  let chatNumber = 0;
  for (const call of calls) {
    const start = at(call.startedAt, end);
    const isChat = isChatCall(call);
    if (isChat) chatNumber += 1;
    const output = outputs.get(call.invocationId);
    const stop = at(call.endedAt, end);
    top.push({
      kind: "model",
      name: isChat
        ? `模型 第 ${chatNumber} 次`
        : `模型 · ${PURPOSES[call.purpose ?? ""] ?? call.purpose}`,
      sub: callSub(call, output, active),
      depth: 0,
      start,
      end: Math.max(start, stop),
      failed: call.status === "unknown",
      waits: [],
      firstChunk: call.firstChunkAt === null ? null : at(call.firstChunkAt, end),
      call,
      chatNumber: isChat ? chatNumber : null,
      tool: null,
      output: output ?? null,
      input: null,
      result: null,
    });
  }
  const seen = new Map<string, number>();
  const tools = [...detail.tools]
    .map((tool) => {
      const stop = at(tool.occurredAt, end);
      return { tool, start: Math.max(created, stop - (tool.durationMs ?? 0)), stop };
    })
    .sort((left, right) => left.start - right.start || left.stop - right.stop);
  const toolSpans = tools.map(({ tool, start, stop }) => {
    const nth = seen.get(tool.tool) ?? 0;
    seen.set(tool.tool, nth + 1);
    const pair = pairs.get(tool.tool)?.[nth];
    return {
      kind: "tool" as const,
      name: tool.tool,
      sub: TOOL_OUTCOMES[tool.outcome] ?? null,
      depth: 0,
      start,
      end: stop,
      failed: tool.outcome !== "succeeded",
      waits: [] as [number, number][],
      firstChunk: null,
      call: null,
      chatNumber: null,
      tool,
      output: null,
      input: pair?.call ?? null,
      result: pair?.result ?? null,
    };
  });
  for (const wait of waits) {
    const host = toolSpans
      .map((span) => ({ span, shared: overlap([span.start, span.end], wait) }))
      .filter((entry) => entry.shared > 0)
      .sort((left, right) => right.shared - left.shared)[0];
    if (host) host.span.waits.push([wait[0], wait[1]]);
    else
      top.push({
        kind: "wait",
        name: "等你批准",
        sub:
          APPROVALS[
            detail.approvals.find((approval) => {
              const asked = at(approval.requestedAt, created);
              return asked >= wait[0] && asked <= wait[1];
            })?.status ?? ""
          ] ?? null,
        depth: 0,
        start: wait[0],
        end: wait[1],
        failed: false,
        waits: [wait],
        firstChunk: null,
        call: null,
        chatNumber: null,
        tool: null,
        output: null,
        input: null,
        result: null,
      });
  }
  top.push(...toolSpans);
  top.sort((left, right) => left.start - right.start || left.end - right.end);
  const ordered = [...draft, ...top];
  const spans: Span[] = ordered.map((span, index) => ({
    ...span,
    index,
    children: [],
  }));
  const prepAt = spans.findIndex((span) => span.kind === "prep");
  const prep = spans[prepAt];
  if (prep)
    spans[prepAt] = {
      ...prep,
      children: spans.filter((span) => span.depth === 1).map((span) => span.index),
    };
  return { detail, created, end, active, waits, spans };
}

export function waitInside(span: Span, waits: readonly (readonly [number, number])[]): number {
  return waits.reduce((sum, wait) => sum + overlap([span.start, span.end], wait), 0);
}

export function activeAt(view: RunView, at: number): number {
  return (
    at - view.created - view.waits.reduce((sum, wait) => sum + overlap([view.created, at], wait), 0)
  );
}
