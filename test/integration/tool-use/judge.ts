import { parseReasoningVerdict, reasoningPrompt } from "../jarvis-test/gateway-judges.ts";
import type { ReasoningJudge } from "../jarvis-test/judge.ts";
import type { RelayFetch } from "./relay.ts";

export interface RelayJudgeUsage {
  inputTokens: number;
  outputTokens: number;
}

export function relayReasoningJudge(input: {
  readonly baseUrl: string;
  readonly model: string;
  readonly fetch: RelayFetch;
  readonly usage: RelayJudgeUsage;
}): ReasoningJudge {
  return {
    identity: { id: input.model, version: "relay" },
    judge: async (item) => {
      const response = await input.fetch(`${input.baseUrl.replace(/\/+$/u, "")}/chat/completions`, {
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
