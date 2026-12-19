import { parseReasoningVerdict, reasoningPrompt } from "../answer-eval/gateway-judges.ts";
import type { ReasoningJudge } from "../answer-eval/judge.ts";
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
  readonly temperature?: number | null;
}): ReasoningJudge {
  const temperature = input.temperature === undefined ? 0 : input.temperature;
  const attempts = input.attempts ?? 4;
  const pause = (attempt: number, retryAfter: string | null) => {
    const seconds = Number(retryAfter);
    const wait =
      Number.isFinite(seconds) && seconds > 0
        ? seconds * 1_000
        : (input.retryDelayMs ?? 2_000) * 2 ** (attempt - 1);
    return new Promise((resolve) => setTimeout(resolve, wait));
  };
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
            ...(temperature === null ? {} : { temperature }),
            max_tokens: 8000,
            messages: [{ role: "user", content: reasoningPrompt(item) }],
          }),
        });
      for (let attempt = 1; ; attempt += 1) {
        const last = attempt >= attempts;
        const response = await request();
        if (RETRYABLE.has(response.status) && !last) {
          await pause(attempt, response.headers.get("retry-after"));
          continue;
        }
        if (!response.ok)
          throw new Error(
            `TOOL_USE_JUDGE_HTTP_${response.status} ${(await response.text().catch(() => "")).slice(0, 300)}`,
          );
        const body = (await response.json()) as {
          choices?: { message?: { content?: unknown } }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        input.usage.inputTokens += body.usage?.prompt_tokens ?? 0;
        input.usage.outputTokens += body.usage?.completion_tokens ?? 0;
        const content = body.choices?.[0]?.message?.content;
        try {
          if (typeof content !== "string") throw new Error("TOOL_USE_JUDGE_ANSWER_MISSING");
          return parseReasoningVerdict(content);
        } catch (error) {
          if (last) throw error;
          await pause(attempt, null);
        }
      }
    },
  };
}
