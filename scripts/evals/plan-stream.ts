const OPENCODE_GO = "https://opencode.ai/inference/go";
const ANSWER_MS = 60_000;

export type PlanApi = "anthropic-messages" | "openai-completions";

export interface PlanBlock {
  readonly type: "tool_use" | "tool_result" | "text";
  readonly id?: string;
  readonly name?: string;
  readonly input?: object;
  readonly tool_use_id?: string;
  readonly content?: string;
  readonly text?: string;
}

export interface PlanTurn {
  readonly role: "user" | "assistant";
  readonly content: string | readonly PlanBlock[];
}

export interface PlanTool {
  readonly name: string;
  readonly description: string;
  readonly input_schema: object;
}

export interface PlanUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
}

export interface PlanRequest {
  readonly model: string;
  readonly effort: string;
  readonly maxTokens: number;
  readonly system: string;
  readonly tools: readonly PlanTool[];
  readonly turns: readonly PlanTurn[];
}

export interface PlanPiece {
  readonly text?: string;
  readonly tool?: string;
  readonly usage?: Partial<PlanUsage>;
}

export function planApi(environment: Readonly<Record<string, string | undefined>>): PlanApi {
  const named = environment["EVAL_MODEL_API"]?.trim() || "anthropic-messages";
  if (named !== "anthropic-messages" && named !== "openai-completions")
    throw new Error(`EVAL_MODEL_API_UNKNOWN ${named}`);
  return named;
}

export function planUpstream(
  api: PlanApi,
  environment: Readonly<Record<string, string | undefined>>,
): string {
  const chosen = environment["EVAL_BASE_URL"]?.trim();
  const usual = `${OPENCODE_GO}/${api === "anthropic-messages" ? "anthropic" : "openai"}/v1`;
  return (chosen || usual).replace(/\/+$/u, "");
}

function chatMessages(turns: readonly PlanTurn[]): object[] {
  return turns.flatMap(({ role, content }): object[] => {
    if (typeof content === "string") return [{ role, content }];
    return content.map((block) => {
      if (block.type === "tool_use")
        return {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: block.id,
              type: "function",
              function: { name: block.name, arguments: JSON.stringify(block.input) },
            },
          ],
        };
      return block.type === "tool_result"
        ? { role: "tool", tool_call_id: block.tool_use_id, content: block.content }
        : { role, content: block.text };
    });
  });
}

export function planBody(api: PlanApi, request: PlanRequest): string {
  const { model, effort, maxTokens, system, tools, turns } = request;
  if (api === "anthropic-messages")
    return JSON.stringify({
      model,
      max_tokens: maxTokens,
      stream: true,
      thinking: { type: "adaptive" },
      output_config: { effort },
      system,
      tools,
      messages: turns,
    });
  return JSON.stringify({
    model,
    max_tokens: maxTokens,
    stream: true,
    stream_options: { include_usage: true },
    reasoning_effort: effort,
    tools: tools.map(({ name, description, input_schema }) => ({
      type: "function",
      function: { name, description, parameters: input_schema },
    })),
    messages: [{ role: "system", content: system }, ...chatMessages(turns)],
  });
}

function defined(usage: Readonly<Record<keyof PlanUsage, number | undefined>>): Partial<PlanUsage> {
  return Object.fromEntries(Object.entries(usage).filter(([, count]) => count !== undefined));
}

function messagesPiece(event: {
  readonly message?: { readonly usage?: Record<string, number> };
  readonly usage?: Record<string, number>;
  readonly content_block?: { readonly type?: string; readonly name?: string };
  readonly delta?: { readonly text?: string };
}): PlanPiece {
  const spent = event.message?.usage ?? event.usage;
  return {
    ...(event.delta?.text ? { text: event.delta.text } : {}),
    ...(event.content_block?.type === "tool_use" && event.content_block.name
      ? { tool: event.content_block.name }
      : {}),
    ...(spent
      ? {
          usage: defined({
            input: spent["input_tokens"],
            output: spent["output_tokens"],
            cacheRead: spent["cache_read_input_tokens"],
          }),
        }
      : {}),
  };
}

function chatPiece(event: {
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly prompt_tokens_details?: { readonly cached_tokens?: number };
  } | null;
  readonly choices?: readonly {
    readonly delta?: {
      readonly content?: string | null;
      readonly tool_calls?: readonly { readonly function?: { readonly name?: string } }[];
    };
  }[];
}): PlanPiece {
  const delta = event.choices?.[0]?.delta;
  const tool = delta?.tool_calls?.map((call) => call.function?.name).find(Boolean);
  const cacheRead = event.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    ...(delta?.content ? { text: delta.content } : {}),
    ...(tool ? { tool } : {}),
    ...(event.usage
      ? {
          usage: defined({
            input: (event.usage.prompt_tokens ?? 0) - cacheRead,
            output: event.usage.completion_tokens,
            cacheRead,
          }),
        }
      : {}),
  };
}

export async function* planStream(options: {
  readonly api: PlanApi;
  readonly upstream: string;
  readonly apiKey: string;
  readonly session: string;
  readonly body: string;
}): AsyncGenerator<PlanPiece> {
  const { api, upstream, apiKey, session, body } = options;
  const messagesApi = api === "anthropic-messages";
  const response = await fetch(`${upstream}/${messagesApi ? "messages" : "chat/completions"}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(messagesApi
        ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
        : { authorization: `Bearer ${apiKey}` }),
      "x-opencode-session": session,
    },
    body,
    signal: AbortSignal.timeout(ANSWER_MS),
  });
  if (!response.ok || !response.body)
    throw new Error(`EVAL_GATEWAY_${response.status} ${(await response.text()).slice(0, 300)}`);
  const decoder = new TextDecoder();
  let waiting = "";
  for await (const chunk of response.body) {
    waiting += decoder.decode(chunk, { stream: true });
    const lines = waiting.split("\n");
    waiting = lines.pop() ?? "";
    for (const line of lines) {
      const data = line.startsWith("data:") ? line.slice("data:".length).trim() : "";
      if (data === "" || data === "[DONE]") continue;
      const event = JSON.parse(data);
      if (event.type === "error" || event.error)
        throw new Error(`EVAL_STREAM ${data.slice(0, 300)}`);
      yield messagesApi ? messagesPiece(event) : chatPiece(event);
    }
  }
}
