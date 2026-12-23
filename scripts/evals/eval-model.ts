import {
  OPENCODE_GO_COST,
  OPENCODE_GO_MODEL,
} from "../../test/integration/fixtures/openrouter-live-configuration.ts";
import type { EvalPrice } from "./eval-budget.mjs";

export interface EvalModel {
  readonly model: string;
  readonly cost: EvalPrice;
  readonly messagesEndpoint: boolean;
}

function modelCost(raw: string | undefined): EvalPrice {
  if (raw === undefined || raw.trim() === "") return OPENCODE_GO_COST;
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const field = (name: keyof EvalPrice) => {
    const value = parsed[name];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      throw new Error(`EVAL_MODEL_COST_INVALID ${name}`);
    return value;
  };
  return Object.freeze({
    input: field("input"),
    output: field("output"),
    cacheRead: field("cacheRead"),
    cacheWrite: field("cacheWrite"),
  });
}

export function evalModel(environment: Readonly<Record<string, string | undefined>>): EvalModel {
  return Object.freeze({
    model: environment["EVAL_MODEL"]?.trim() || OPENCODE_GO_MODEL,
    cost: modelCost(environment["EVAL_MODEL_COST"]),
    messagesEndpoint: environment["EVAL_MODEL_API"] === "anthropic-messages",
  });
}
