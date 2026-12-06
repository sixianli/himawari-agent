import { parseReasoningVerdict, reasoningPrompt } from "../jarvis-test/gateway-judges.ts";
import type { ReasoningJudge } from "../jarvis-test/judge.ts";
import type { RelayFetch } from "./relay.ts";

export interface RelayJudgeUsage {
  inputTokens: number;
  outputTokens: number;
}

const RETRYABLE = new Set([429, 500, 502, 503, 504]);

export function relayReasoningJudge(input: {
  readonly baseUrl: string;
  readonly model: string;
  readonly fetch: RelayFetch;
  readonly usage: RelayJudgeUsage;
  readonly attempts?: number;
  readonly retryDelayMs?: number;
}): ReasoningJudge {
  const attempts = input.attempts ?? 3;
  return {
    identity: { id: input.model, version: "relay" },
    judge: async (item) => {
      const request = () =>
        input.fetch(`${input.baseUrl.replace(/\/+$/u, "")}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: input.model,
            stream: false,
            temperature: 0,
            max_tokens: 2000,
            messages: [{ role: "user", content: reasoningPrompt(item) }],
          }),
        });
      let response = await request();
      for (let attempt = 1; attempt < attempts && RETRYABLE.has(response.status); attempt += 1) {
        await new Promise((resolve) =>
          setTimeout(resolve, (input.retryDelayMs ?? 2_000) * attempt),
        );
        response = await request();
      }
      if (!response.ok) throw new Error(`TOOL_USE_JUDGE_HTTP_${response.status}`);
      const body = (await response.json()) as {
        choices?: { message?: { content?: unknown } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const content = body.choices?.[0]?.message?.content;
      if (typeof content !== "string") throw new Error("TOOL_USE_JUDGE_ANSWER_MISSING");
      input.usage.inputTokens += body.usage?.prompt_tokens ?? 0;
      input.usage.outputTokens += body.usage?.completion_tokens ?? 0;
      return parseReasoningVerdict(content);
    },
  };
}
