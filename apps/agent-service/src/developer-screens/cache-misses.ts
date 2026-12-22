import { ONE_HOUR_CACHE_WRITE_INPUT_MULTIPLIER } from "@himawari-agent/application";
import type { DeveloperCallFact } from "@himawari-agent/application/developer-metrics";
import { type CacheCall, cacheCalls, type ScreenContext, within } from "./context.js";

export const MISS_KINDS = ["expired", "rewritten", "changed", "compaction", "new"] as const;

export type MissKind = (typeof MISS_KINDS)[number];

export const AVOIDABLE_KINDS: readonly MissKind[] = [
  "expired",
  "rewritten",
  "changed",
  "compaction",
];

export const MISS_TITLES: Readonly<Record<MissKind, string>> = {
  expired: "缓存过期",
  rewritten: "发过的内容被改写",
  changed: "换了模型、工具、系统提示或设置",
  compaction: "压缩请求没读到缓存",
  new: "第一次发的新内容",
};

export const MISS_DETAILS: Readonly<Record<MissKind, string>> = {
  expired: "内容没变，缓存没留住",
  rewritten: "清理旧工具结果、压缩之后",
  changed: "缓存按模型和开头各算各的",
  compaction: "压缩对话时的总结请求",
  new: "追加在末尾，本来就没法命中",
};

const CAUSE_KINDS: Readonly<Record<string, MissKind>> = {
  model_changed: "changed",
  system_changed: "changed",
  tools_changed: "changed",
  settings_changed: "changed",
  compacted: "rewritten",
  messages_changed: "rewritten",
  expired_or_short: "expired",
};

export interface MissShare {
  readonly call: DeveloperCallFact & { readonly at: number };
  readonly previous: DeveloperCallFact | null;
  readonly gapMs: number | null;
  readonly kind: MissKind;
  readonly tokens: number;
  readonly micros: number;
}

export interface CacheRetention {
  readonly model: string;
  readonly retentionMs: number | null;
}

function written(call: DeveloperCallFact): { short: number; long: number } | null {
  if (call.cacheWrite5mTokens === null || call.cacheWrite1hTokens === null) return null;
  return { short: call.cacheWrite5mTokens, long: call.cacheWrite1hTokens };
}

export function retentionOf(call: DeveloperCallFact): number | null {
  const tiers = written(call);
  if (!tiers) return null;
  if (tiers.long > 0) return 60 * 60_000;
  if (tiers.short > 0) return 5 * 60_000;
  return null;
}

function writeRate(call: DeveloperCallFact, fallback: DeveloperCallFact | null): number {
  const input = call.inputPrice ?? 0;
  const short = call.cacheWritePrice ?? input;
  const long = input * ONE_HOUR_CACHE_WRITE_INPUT_MULTIPLIER;
  const own = written(call);
  const tiers = own && own.short + own.long > 0 ? own : fallback ? written(fallback) : null;
  if (!tiers || tiers.short + tiers.long === 0) return short;
  return (tiers.short * short + tiers.long * long) / (tiers.short + tiers.long);
}

export function recomputeMicros(
  call: DeveloperCallFact,
  tokens: number,
  tierSource: DeveloperCallFact | null = null,
): number {
  const gap = writeRate(call, tierSource) - (call.cacheReadPrice ?? 0);
  return Math.max(0, Math.round(tokens * gap));
}

function lastTierWriter(calls: readonly DeveloperCallFact[]): Map<string, DeveloperCallFact> {
  const latest = new Map<string, DeveloperCallFact>();
  for (const call of calls) {
    const tiers = written(call);
    if (tiers && tiers.short + tiers.long > 0) latest.set(call.model, call);
  }
  return latest;
}

function chatShares(calls: readonly CacheCall[]): MissShare[] {
  const tierOf = new Map<string, DeveloperCallFact>();
  const shares: MissShare[] = [];
  for (const call of calls) {
    const uncached = Math.max(0, call.inputTokens - call.cacheReadTokens);
    const tierSource = tierOf.get(call.model) ?? null;
    const tiers = written(call);
    if (tiers && tiers.short + tiers.long > 0) tierOf.set(call.model, call);
    if (uncached === 0) continue;
    const previous = call.previous;
    const appended = previous ? Math.max(0, call.inputTokens - previous.inputTokens) : uncached;
    const fresh = Math.min(uncached, appended);
    const old = uncached - fresh;
    const share = (kind: MissKind, tokens: number) =>
      tokens > 0
        ? shares.push({
            call,
            previous,
            gapMs: call.gapMs,
            kind,
            tokens,
            micros: recomputeMicros(call, tokens, tierSource),
          })
        : 0;
    share(CAUSE_KINDS[call.missCause ?? ""] ?? "expired", old);
    share("new", fresh);
  }
  return shares;
}

export function compactionCalls(context: ScreenContext): (DeveloperCallFact & { at: number })[] {
  return context.facts.calls
    .filter(
      (call) =>
        call.purpose === "compaction" &&
        call.cacheReported &&
        within(call.occurredAt, context.from, context.to),
    )
    .map((call) => ({ ...call, at: Date.parse(call.occurredAt) }));
}

export function missShares(context: ScreenContext): MissShare[] {
  const chat = chatShares(cacheCalls(context));
  const tiers = lastTierWriter(context.facts.calls.filter((call) => call.purpose === "chat"));
  const compaction = compactionCalls(context).flatMap((call): MissShare[] => {
    const tokens = Math.max(0, call.inputTokens - call.cacheReadTokens);
    return tokens > 0
      ? [
          {
            call,
            previous: null,
            gapMs: null,
            kind: "compaction",
            tokens,
            micros: recomputeMicros(call, tokens, tiers.get(call.model) ?? null),
          },
        ]
      : [];
  });
  return [...chat, ...compaction].sort((left, right) => left.call.at - right.call.at);
}

export function missedInputTokens(context: ScreenContext): number {
  return [
    ...cacheCalls(context),
    ...compactionCalls(context).map((call) => ({ ...call, previous: null, gapMs: null })),
  ].reduce((sum, call) => sum + Math.max(0, call.inputTokens - call.cacheReadTokens), 0);
}

export function avoidableMicros(shares: readonly MissShare[]): number {
  return shares
    .filter((share) => AVOIDABLE_KINDS.includes(share.kind))
    .reduce((sum, share) => sum + share.micros, 0);
}

export function keepaliveCalls(context: ScreenContext): (DeveloperCallFact & { at: number })[] {
  return context.facts.calls
    .filter(
      (call) =>
        call.purpose === "cache-keepalive" && within(call.occurredAt, context.from, context.to),
    )
    .map((call) => ({ ...call, at: Date.parse(call.occurredAt) }));
}

export function keepaliveMicros(calls: readonly DeveloperCallFact[]): number {
  return calls.reduce(
    (sum, call) =>
      sum +
      Math.round(call.cacheReadTokens * (call.cacheReadPrice ?? 0)) +
      Math.round(Math.max(0, call.inputTokens - call.cacheReadTokens) * writeRate(call, null)),
    0,
  );
}

export function retentions(context: ScreenContext): CacheRetention[] {
  const calls = cacheCalls(context);
  const models = [...new Set(calls.map((call) => call.model))];
  return models.map((model) => {
    const own = calls.filter((call) => call.model === model);
    const known = own.map(retentionOf).filter((ms): ms is number => ms !== null);
    return { model, retentionMs: known.length ? Math.max(...known) : null };
  });
}

export const GAP_BINS: readonly { readonly label: string; readonly upToMs: number }[] = [
  { label: "隔不到 5 分钟", upToMs: 5 * 60_000 },
  { label: "隔 5～30 分钟", upToMs: 30 * 60_000 },
  { label: "隔 30～60 分钟", upToMs: 60 * 60_000 },
  { label: "隔 1 小时以上", upToMs: Number.POSITIVE_INFINITY },
];

export function readsByGap(
  context: ScreenContext,
  model: string,
): { label: string; read: number; total: number }[] {
  const calls = cacheCalls(context).filter(
    (call) => call.model === model && call.previous !== null && call.gapMs !== null,
  );
  let lower = 0;
  return GAP_BINS.map((bin) => {
    const inBin = calls.filter(
      (call) => (call.gapMs ?? 0) >= lower && (call.gapMs ?? 0) < bin.upToMs,
    );
    lower = bin.upToMs;
    return {
      label: bin.label,
      read: inBin.filter((call) => call.cacheReadTokens > 0).length,
      total: inBin.length,
    };
  });
}
