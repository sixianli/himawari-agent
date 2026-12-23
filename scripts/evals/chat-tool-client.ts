import type { RuntimeToolDescriptor } from "@himawari-agent/application/runtime-port";
import {
  OPENCODE_GO_COST,
  OPENCODE_GO_MODEL,
} from "../../test/integration/fixtures/openrouter-live-configuration.ts";
import {
  budgetedFetch,
  type EvalBudget,
  type EvalPrice,
  unlessOverBudget,
} from "./eval-budget.mjs";

const ATTEMPTS = 4;
const MAX_OUTPUT_TOKENS = { chat: 4_096, messages: 8_000 } as const;
const PRICES: Readonly<Record<string, EvalPrice>> = {
  "deepseek-v4.1-flash": OPENCODE_GO_COST,
  "glm-5.3-flash": { input: 0.15, output: 0.5, cacheRead: 0.03, cacheWrite: 0.15 },
};

export interface ChatToolCall {
  readonly id: string;
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
}

export interface ChatReply {
  readonly text: string;
  readonly calls: readonly ChatToolCall[];
  readonly turn: ChatTurn;
}

export type ChatTurn =
  | { readonly role: "user"; readonly content: string }
  | { readonly role: "assistant"; readonly content: string }
  | { readonly role: "assistant"; readonly raw: unknown }
  | { readonly role: "tool"; readonly callId: string; readonly content: string };

export function chosenChatModel(): string {
  return (
    process.env["EVAL_MODEL"]?.trim() || process.env["EVAL_CHAT_MODEL"]?.trim() || OPENCODE_GO_MODEL
  );
}

export function chatModelPrice(model: string): EvalPrice {
  const raw = process.env["EVAL_MODEL_COST"]?.trim();
  if (!raw) {
    const known = PRICES[model];
    if (!known) throw new Error(`EVAL_MODEL_COST_REQUIRED ${model}`);
    return known;
  }
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const field = (name: keyof EvalPrice) => {
    const value = parsed[name];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      throw new Error(`EVAL_MODEL_COST_INVALID ${name}`);
    return value;
  };
  return {
    input: field("input"),
    output: field("output"),
    cacheRead: field("cacheRead"),
    cacheWrite: field("cacheWrite"),
  };
}

function argumentsOf(value: unknown): Readonly<Record<string, unknown>> {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value || "{}") : (value ?? {});
    return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return { unparsed: value };
  }
}

export function chatToolClient(options: {
  readonly model: string;
  readonly budget: EvalBudget;
  readonly session: string;
  readonly system?: string;
  readonly tools?: readonly RuntimeToolDescriptor[];
}) {
  const gateway = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1";
  const { model, budget } = options;
  const price = chatModelPrice(model);
  const tools = (options.tools ?? []).map((tool) => {
    if (!("parameters" in tool) || !("description" in tool))
      throw new Error(`EVAL_TOOL_NOT_DESCRIBED ${tool.name}`);
    const { name, description, parameters } = tool;
    return { name, description, parameters };
  });
  const messagesApi = process.env["EVAL_MODEL_API"] === "anthropic-messages";
  const apiKey = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";

  async function send(path: string, headers: Record<string, string>, body: unknown) {
    let lastError = "";
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt));
      const response = await budgetedFetch(
        budget,
        `${gateway}/${path}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
        },
        { price },
      ).catch((error: Error) => unlessOverBudget(error));
      if (response instanceof Error) {
        lastError = `EVAL_NETWORK: ${response.message}`;
        continue;
      }
      const parsed = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (response.ok) return parsed;
      lastError = `EVAL_GATEWAY_${response.status}: ${JSON.stringify(parsed).slice(0, 300)}`;
      if (response.status !== 429 && response.status < 500) break;
    }
    throw new Error(lastError);
  }

  async function chatCompletions(turns: readonly ChatTurn[]): Promise<ChatReply> {
    const body = await send(
      "chat/completions",
      { authorization: `Bearer ${apiKey}`, "x-opencode-session": options.session },
      {
        model,
        temperature: 0,
        max_tokens: MAX_OUTPUT_TOKENS.chat,
        ...(tools.length > 0
          ? { tools: tools.map((tool) => ({ type: "function", function: tool })) }
          : {}),
        messages: [
          ...(options.system ? [{ role: "system", content: options.system }] : []),
          ...turns.map((turn) => {
            if ("raw" in turn) return turn.raw;
            return turn.role === "tool"
              ? { role: "tool", tool_call_id: turn.callId, content: turn.content }
              : { role: turn.role, content: turn.content };
          }),
        ],
      },
    );
    const message = ((body["choices"] as { message?: Record<string, unknown> }[] | undefined)?.[0]
      ?.message ?? {}) as Record<string, unknown>;
    const requested = (message["tool_calls"] ?? []) as {
      id: string;
      function: { name: string; arguments: string };
    }[];
    return {
      text: String(message["content"] ?? ""),
      calls: requested.map(({ id, function: call }) => ({
        id,
        name: call.name,
        args: argumentsOf(call.arguments),
      })),
      turn: { role: "assistant", raw: message },
    };
  }

  async function messages(turns: readonly ChatTurn[]): Promise<ChatReply> {
    const sent: { role: string; content: unknown[] }[] = [];
    const push = (role: string, blocks: readonly unknown[]) => {
      const last = sent.at(-1);
      if (last?.role === role) last.content.push(...blocks);
      else sent.push({ role, content: [...blocks] });
    };
    for (const turn of turns) {
      if ("raw" in turn) push("assistant", turn.raw as unknown[]);
      else if (turn.role === "tool")
        push("user", [{ type: "tool_result", tool_use_id: turn.callId, content: turn.content }]);
      else push(turn.role, [{ type: "text", text: turn.content }]);
    }
    const body = await send(
      "messages",
      { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      {
        model,
        max_tokens: MAX_OUTPUT_TOKENS.messages,
        cache_control: { type: "ephemeral" },
        ...(options.system
          ? {
              system: [
                { type: "text", text: options.system, cache_control: { type: "ephemeral" } },
              ],
            }
          : {}),
        ...(tools.length > 0
          ? {
              tools: tools.map(({ name, description, parameters }) => ({
                name,
                description,
                input_schema: parameters,
              })),
            }
          : {}),
        messages: sent,
      },
    );
    if (body["stop_reason"] === "max_tokens") throw new Error("EVAL_ANSWER_CUT_AT_MAX_TOKENS");
    const blocks = (body["content"] ?? []) as Record<string, unknown>[];
    return {
      text: blocks
        .filter((block) => block["type"] === "text")
        .map((block) => String(block["text"]))
        .join("\n"),
      calls: blocks
        .filter((block) => block["type"] === "tool_use")
        .map((block) => ({
          id: String(block["id"]),
          name: String(block["name"]),
          args: argumentsOf(block["input"]),
        })),
      turn: { role: "assistant", raw: blocks },
    };
  }

  return {
    gateway,
    model,
    reply: (turns: readonly ChatTurn[]) => (messagesApi ? messages(turns) : chatCompletions(turns)),
  };
}
