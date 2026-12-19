import type { DeveloperCallFact } from "@himawari-agent/application/developer-metrics";
import { describe, expect, it } from "vitest";
import {
  AVOIDABLE_KINDS,
  avoidableMicros,
  keepaliveCalls,
  MISS_KINDS,
  missedInputTokens,
  missShares,
  readsByGap,
  retentions,
} from "../src/developer-screens/cache-misses.js";
import type { ScreenContext } from "../src/developer-screens/context.js";

const T0 = Date.parse("2026-12-19T00:00:00.000Z");
const MINUTE = 60_000;
const HOUR_TIER_MODEL = "hour-tier-model";

function call(
  id: string,
  minutes: number,
  fields: Partial<DeveloperCallFact> & { inputTokens: number; cacheReadTokens: number },
): DeveloperCallFact {
  return {
    runId: `run:${id}`,
    invocationId: id,
    occurredAt: new Date(T0 + minutes * MINUTE).toISOString(),
    purpose: "chat",
    provider: "magpie",
    model: HOUR_TIER_MODEL,
    outputTokens: 100,
    cacheWriteTokens: 0,
    cacheWrite5mTokens: 0,
    cacheWrite1hTokens: 0,
    cacheReported: true,
    shapeRecorded: true,
    comparedInvocationId: null,
    missCause: null,
    missedTokens: null,
    inputPrice: 3,
    cacheReadPrice: 0.3,
    cacheWritePrice: 3.75,
    ...fields,
  };
}

function contextOf(calls: readonly DeveloperCallFact[]): ScreenContext {
  return {
    from: T0 - MINUTE,
    to: T0 + 24 * 60 * MINUTE,
    facts: { calls },
  } as unknown as ScreenContext;
}

const week = [
  call("c1", 0, { inputTokens: 50_000, cacheReadTokens: 0, cacheWrite1hTokens: 50_000 }),
  call("c2", 54, {
    inputTokens: 52_000,
    cacheReadTokens: 50_000,
    cacheWrite1hTokens: 2_000,
    comparedInvocationId: "c1",
  }),
  call("c3", 138, {
    inputTokens: 53_000,
    cacheReadTokens: 0,
    cacheWrite1hTokens: 53_000,
    comparedInvocationId: "c2",
    missCause: "expired_or_short",
  }),
  call("c4", 141, {
    inputTokens: 60_000,
    cacheReadTokens: 42_000,
    cacheWrite1hTokens: 18_000,
    comparedInvocationId: "c3",
    missCause: "messages_changed",
  }),
  call("c5", 142, {
    model: "deepseek-v4-flash",
    inputTokens: 60_000,
    cacheReadTokens: 0,
    cacheWrite5mTokens: null,
    cacheWrite1hTokens: null,
    comparedInvocationId: "c4",
    missCause: "model_changed",
    inputPrice: 0.1,
    cacheReadPrice: 0.01,
    cacheWritePrice: null,
  }),
  call("k1", 143, { purpose: "compaction", inputTokens: 40_000, cacheReadTokens: 0 }),
  call("w1", 195, { purpose: "cache-keepalive", inputTokens: 60_000, cacheReadTokens: 60_000 }),
];

function tokensBy(context: ScreenContext): Record<string, number> {
  const shares = missShares(context);
  return Object.fromEntries(
    MISS_KINDS.map((kind) => [
      kind,
      shares.filter((share) => share.kind === kind).reduce((sum, share) => sum + share.tokens, 0),
    ]),
  );
}

describe("[ADR-0339] cache page splits every missed token into exactly one cause", () => {
  it("the five rows add up to all missed input tokens, chat and compaction together", () => {
    const context = contextOf(week);
    const byKind = tokensBy(context);
    expect(byKind).toEqual({
      expired: 52_000,
      rewritten: 11_000,
      changed: 60_000,
      compaction: 40_000,
      new: 60_000,
    });
    expect(Object.values(byKind).reduce((sum, value) => sum + value, 0)).toBe(
      missedInputTokens(context),
    );
  });

  it("prices recomputed tokens at that call's write price minus read price, an hour write at twice input", () => {
    const shares = missShares(contextOf(week));
    const micros = (kind: string) =>
      shares.filter((share) => share.kind === kind).reduce((sum, share) => sum + share.micros, 0);
    expect(micros("expired")).toBe(Math.round(52_000 * (6 - 0.3)));
    expect(micros("rewritten")).toBe(Math.round(11_000 * (6 - 0.3)));
    expect(micros("changed")).toBe(Math.round(60_000 * (0.1 - 0.01)));
    expect(micros("compaction")).toBe(Math.round(40_000 * (6 - 0.3)));
    expect(avoidableMicros(shares)).toBe(
      AVOIDABLE_KINDS.reduce((sum, kind) => sum + micros(kind), 0),
    );
  });

  it("reads retention from the tier the provider reported and lists real reads by gap", () => {
    const context = contextOf(week);
    expect(retentions(context)).toEqual([
      { model: HOUR_TIER_MODEL, retentionMs: 60 * MINUTE },
      { model: "deepseek-v4-flash", retentionMs: null },
    ]);
    expect(readsByGap(context, HOUR_TIER_MODEL)).toEqual([
      { label: "隔不到 5 分钟", read: 1, total: 1 },
      { label: "隔 5～30 分钟", read: 0, total: 0 },
      { label: "隔 30～60 分钟", read: 1, total: 1 },
      { label: "隔 1 小时以上", read: 0, total: 1 },
    ]);
    expect(keepaliveCalls(context).map((entry) => entry.invocationId)).toEqual(["w1"]);
  });

  it("finds nothing to avoid when every call reads all it sent before", () => {
    const context = contextOf([
      call("h1", 0, { inputTokens: 10_000, cacheReadTokens: 10_000 }),
      call("h2", 2, { inputTokens: 10_000, cacheReadTokens: 10_000, comparedInvocationId: "h1" }),
    ]);
    expect(missShares(context)).toEqual([]);
    expect(avoidableMicros(missShares(context))).toBe(0);
    expect(keepaliveCalls(context)).toEqual([]);
    expect(retentions(context)).toEqual([{ model: HOUR_TIER_MODEL, retentionMs: null }]);
  });
});
