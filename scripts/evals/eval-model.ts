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

type Environment = Readonly<Record<string, string | undefined>>;

export const EVAL_UPSTREAM = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1";
export const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";

export function evalModelCost(
  environment: Environment,
  variable: string,
  fallback: EvalPrice = OPENCODE_GO_COST,
): EvalPrice {
  const raw = environment[variable];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const field = (name: keyof EvalPrice) => {
    const value = parsed[name];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      throw new Error(`${variable}_INVALID ${name}`);
    return value;
  };
  return Object.freeze({
    input: field("input"),
    output: field("output"),
    cacheRead: field("cacheRead"),
    cacheWrite: field("cacheWrite"),
  });
}

export function evalModel(environment: Environment): EvalModel {
  return Object.freeze({
    model: environment["EVAL_MODEL"]?.trim() || OPENCODE_GO_MODEL,
    cost: evalModelCost(environment, "EVAL_MODEL_COST"),
    messagesEndpoint: environment["EVAL_MODEL_API"] === "anthropic-messages",
  });
}

export const EVAL_MODEL = evalModel(process.env);
