import type {
  DeveloperCallFact,
  DeveloperSpendFact,
} from "@himawari-agent/application/developer-metrics";
import { describe, expect, it } from "vitest";
import { monthEndSpend } from "../src/month-end-spend.js";

const NOW = Date.parse("2027-01-15T03:00:00.000Z");
const PRICES = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };
const models = [
  { ref: "main", provider: "magpie", model: "group/main", cost: PRICES },
  {
    ref: "clever",
    provider: "magpie",
    model: "account/clever",
    cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  },
  {
    ref: "small",
    provider: "magpie",
    model: "account/small",
    cost: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  },
];

function call(occurredAt: string, over: Partial<DeveloperCallFact> = {}): DeveloperCallFact {
  return {
    runId: "run",
    invocationId: `call-${occurredAt}`,
    occurredAt,
    purpose: "chat",
    provider: "magpie",
    model: "group/main",
    inputTokens: 1_000_000,
    outputTokens: 10_000,
    cacheReadTokens: 700_000,
    cacheWriteTokens: 200_000,
    cacheWrite5mTokens: 50_000,
    cacheWrite1hTokens: 150_000,
    cacheReported: true,
    shapeRecorded: true,
    comparedInvocationId: null,
    missCause: null,
    missedTokens: null,
    inputPrice: null,
    cacheReadPrice: null,
    cacheWritePrice: null,
    ...over,
  };
}

const spent = (at: string, costMicros: number): DeveloperSpendFact => ({
  at,
  costMicros,
  confirmed: true,
  source: "user_message",
  runId: "run",
  model: "main",
  pricedAs: null,
});

const days = Array.from({ length: 14 }, (_, day) =>
  new Date(Date.parse("2027-01-01T03:00:00.000Z") + day * 86_400_000).toISOString(),
);
const chatCostMicros = 100_000 * 2 + 700_000 * 0.1 + 50_000 * 2.5 + 150_000 * 2 * 2 + 10_000 * 10;

function spend(over: Partial<Parameters<typeof monthEndSpend>[0]> = {}) {
  return monthEndSpend({
    now: NOW,
    timeZone: "Asia/Tokyo",
    dailyBudgetMicros: 5_000_000,
    facts: {
      calls: days.flatMap((day) => [
        call(day),
        call(day, { purpose: "thread-title", model: "account/small", outputTokens: 200_000 }),
      ]),
      spend: days.map((day) => spent(day, chatCostMicros + 500_000)),
    },
    models,
    ...over,
  });
}

describe("换一个模型聊天，月底大约花多少", () => {
  it("用最近 7 天真实的用量，按各个模型的目录价重算；小活另算，不跟着换价", () => {
    const month = spend();
    expect(month).toMatchObject({ capUsd: 155, daysLeft: 17 });
    expect(month?.spentUsd).toBeCloseTo((14 * (chatCostMicros + 500_000)) / 1e6, 6);
    expect(month?.otherUsdPerDay).toBeCloseTo(0.5, 6);
    expect(month?.mainConversationUsdPerDay("main")).toBeCloseTo(chatCostMicros / 1e6, 6);
    expect(month?.mainConversationUsdPerDay("clever")).toBeCloseTo((2 * chatCostMicros) / 1e6, 6);
    expect(month?.mainConversationUsdPerDay("gone")).toBeNull();
  });

  it("没考过的小活跟着聊天用同一个模型，所以也按换上的模型算", () => {
    const facts = {
      calls: days.flatMap((day) => [call(day), call(day, { purpose: "memory-episode" })]),
      spend: days.map((day) => spent(day, 2 * chatCostMicros)),
    };
    const month = spend({ facts });
    expect(month?.otherUsdPerDay).toBeCloseTo(0, 6);
    expect(month?.mainConversationUsdPerDay("clever")).toBeCloseTo((4 * chatCostMicros) / 1e6, 6);
  });

  it("反向：记录还不满 7 天就不推算", () => {
    const recent = days.slice(-3);
    expect(
      spend({
        facts: {
          calls: recent.map((day) => call(day)),
          spend: recent.map((day) => spent(day, chatCostMicros)),
        },
      }),
    ).toBeNull();
  });
});
