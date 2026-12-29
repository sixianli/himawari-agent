import {
  type ConfiguredModelDescriptor,
  type ModelCostDescriptor,
  type MonthEndSpend,
  ONE_HOUR_CACHE_WRITE_INPUT_MULTIPLIER,
  type ProductConfiguration,
} from "@himawari-agent/application";
import type {
  DeveloperCallFact,
  DeveloperFacts,
  DeveloperMetricsPort,
} from "@himawari-agent/application/developer-metrics";
import { monthStart, spendIn, within } from "./developer-screens/context.js";
import { DAY_MS } from "./developer-screens/format.js";
import { FORECAST_DAYS, monthSoFar } from "./developer-screens/money.js";
import { DEFAULT_DAILY_SPEND_BUDGET_MICROS } from "./production-developer-control.js";

const MICROS_PER_USD = 1_000_000;

export interface MonthEndSpendInput {
  readonly now: number;
  readonly timeZone: string;
  readonly dailyBudgetMicros: number;
  readonly facts: Pick<DeveloperFacts, "spend" | "calls">;
  readonly models: readonly Pick<
    ConfiguredModelDescriptor,
    "ref" | "provider" | "model" | "cost"
  >[];
}

export function callCostMicros(call: DeveloperCallFact, price: ModelCostDescriptor): number {
  const oneHourWrites = call.cacheWrite1hTokens ?? 0;
  return (
    (call.inputTokens - call.cacheReadTokens - call.cacheWriteTokens) * price.input +
    call.cacheReadTokens * price.cacheRead +
    (call.cacheWriteTokens - oneHourWrites) * price.cacheWrite +
    oneHourWrites * price.input * ONE_HOUR_CACHE_WRITE_INPUT_MULTIPLIER +
    call.outputTokens * price.output
  );
}

export function monthEndSpend(input: MonthEndSpendInput): MonthEndSpend | null {
  const month = monthSoFar(input);
  if (!month.recent) return null;
  const { from, to } = month.recent;
  const days = (to - from) / DAY_MS;
  const recent = input.facts.calls.filter(({ occurredAt }) => within(occurredAt, from, to));
  const used = (call: DeveloperCallFact) => JSON.stringify([call.provider, call.model]);
  const conversationModels = new Set(recent.filter(({ purpose }) => purpose === "chat").map(used));
  const conversation = recent.filter((call) => conversationModels.has(used(call)));
  const spentOnConversation = conversation.reduce((sum, call) => {
    const model = input.models.find(
      ({ provider, model: name }) => provider === call.provider && name === call.model,
    );
    return sum + (model ? callCostMicros(call, model.cost) : 0);
  }, 0);
  return Object.freeze({
    spentUsd: month.spent / MICROS_PER_USD,
    capUsd: month.cap / MICROS_PER_USD,
    daysLeft: month.length - month.past,
    otherUsdPerDay:
      Math.max(0, spendIn(input, from, to) - spentOnConversation) / days / MICROS_PER_USD,
    mainConversationUsdPerDay: (modelRef: string) => {
      const model = input.models.find(({ ref }) => ref === modelRef);
      return model
        ? conversation.reduce((sum, call) => sum + callCostMicros(call, model.cost), 0) /
            days /
            MICROS_PER_USD
        : null;
    },
  });
}

export async function readSpendOutsideProjects(input: {
  readonly metrics: Pick<DeveloperMetricsPort, "readFacts">;
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId" | "modelDescriptors">;
  readonly since: number;
  readonly until: number;
}): Promise<readonly { readonly at: number; readonly micros: number }[]> {
  const { configuration, metrics } = input;
  const until = new Date(input.until).toISOString();
  const { calls } = await metrics.readFacts({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    since: new Date(input.since).toISOString(),
    until,
    spendSince: until,
    actionsSince: until,
  });
  return calls
    .filter(({ purpose }) => purpose !== "project")
    .flatMap((call) => {
      const model = configuration.modelDescriptors.find(
        ({ provider, model: name }) => provider === call.provider && name === call.model,
      );
      return model
        ? [{ at: Date.parse(call.occurredAt), micros: callCostMicros(call, model.cost) }]
        : [];
    });
}

export async function readMonthEndSpend(input: {
  readonly metrics: Pick<DeveloperMetricsPort, "readFacts">;
  readonly configuration: Pick<
    ProductConfiguration,
    "ownerId" | "agentId" | "modelDescriptors" | "runPolicy"
  >;
  readonly now: number;
  readonly timeZone: string;
}): Promise<MonthEndSpend | null> {
  const { configuration, now, timeZone } = input;
  const recentSince = now - (FORECAST_DAYS + 1) * DAY_MS;
  const facts = await input.metrics.readFacts({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    since: new Date(recentSince).toISOString(),
    until: new Date(now).toISOString(),
    spendSince: new Date(Math.min(monthStart(now, timeZone), recentSince)).toISOString(),
    actionsSince: new Date(now).toISOString(),
  });
  return monthEndSpend({
    now,
    timeZone,
    dailyBudgetMicros:
      configuration.runPolicy?.dailySpendBudgetMicros ?? DEFAULT_DAILY_SPEND_BUDGET_MICROS,
    facts,
    models: configuration.modelDescriptors,
  });
}
