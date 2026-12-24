import type { AskPhoneJudge } from "@himawari-agent/application";
import {
  budgetedFetch,
  type createEvalBudget,
  type EvalPrice,
  unlessOverBudget,
} from "./eval-budget.mjs";

export const MODEL = process.env["EVAL_MODEL"]?.trim() ?? "";
const BASE_URL = process.env["EVAL_BASE_URL"] ?? "https://api.anthropic.com/v1";
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const MAX_TOKENS = 1500;
const ATTEMPTS = 4;
const CERTAIN = 1000;

export const text = { type: "string" };
export const maybeText = { anyOf: [text, { type: "null" }] };
export const object = (properties: Readonly<Record<string, unknown>>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
export const maybe = (schema: unknown) => ({ anyOf: [schema, { type: "null" }] });

export function price(): EvalPrice {
  const raw = process.env["EVAL_MODEL_COST"];
  if (!raw) throw new Error("EVAL_MODEL_COST_REQUIRED");
  return JSON.parse(raw) as EvalPrice;
}

export type Budget = ReturnType<typeof createEvalBudget>;

export type Thinking = { readonly type: string } | null;

export async function ask(
  budget: Budget,
  system: string,
  messages: readonly { readonly role: string; readonly content: string }[],
  schema: unknown,
  thinking: Thinking = null,
): Promise<string> {
  let lastError = "";
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    const response = await budgetedFetch(budget, `${BASE_URL}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        cache_control: { type: "ephemeral" },
        ...(thinking ? { thinking } : {}),
        output_config: { effort: "low", format: { type: "json_schema", schema } },
        system,
        messages,
      }),
    }).catch((error: Error) => unlessOverBudget(error));
    if (response instanceof Error) {
      lastError = response.message;
      continue;
    }
    const body = await response.json().catch(() => ({}));
    if (response.ok)
      return ((body.content ?? []) as { readonly type: string; readonly text?: string }[])
        .filter(({ type }) => type === "text")
        .map(({ text: words }) => words ?? "")
        .join("");
    lastError = `EVAL_GATEWAY_${response.status}: ${JSON.stringify(body).slice(0, 300)}`;
    if (response.status !== 429 && response.status < 500) break;
  }
  throw new Error(lastError);
}

export function claudeJudge(budget: Budget): AskPhoneJudge {
  return ({ questions, data }) =>
    Promise.all(
      questions.map(async ({ name, instructions, choices }) => {
        const output = await ask(
          budget,
          instructions,
          [{ role: "user", content: JSON.stringify(data) }],
          object({ verdict: { type: "string", enum: choices } }),
        );
        const { verdict } = JSON.parse(output) as { readonly verdict: string };
        return { name, choice: verdict, confidence: CERTAIN };
      }),
    );
}
