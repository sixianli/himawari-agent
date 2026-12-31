import { THINKING_TOKENS } from "@himawari-agent/runtime-pi";
import type { ModelJob } from "./model-jobs.js";

export interface ModelCallLimits {
  readonly maxOutputTokens: number;
  readonly reasoningOutputTokens: number;
  readonly requestTimeoutMs: number;
}

const JOB_ANSWERS: Readonly<
  Record<
    ModelJob,
    { readonly tokens: number; readonly tokensPerItem: number; readonly requestTimeoutMs: number }
  >
> = Object.freeze({
  "thread-title": { tokens: 128, tokensPerItem: 0, requestTimeoutMs: 20_000 },
  "episode-summary": { tokens: 1024, tokensPerItem: 0, requestTimeoutMs: 45_000 },
  "memory-dream": { tokens: 8192, tokensPerItem: 0, requestTimeoutMs: 300_000 },
  "memory-cascade": { tokens: 8192, tokensPerItem: 0, requestTimeoutMs: 300_000 },
  "step-results": { tokens: 128, tokensPerItem: 160, requestTimeoutMs: 30_000 },
});

export function modelJobLimits(job: ModelJob, items = 0): ModelCallLimits {
  const { tokens, tokensPerItem, requestTimeoutMs } = JOB_ANSWERS[job];
  const maxOutputTokens = tokens + items * tokensPerItem;
  return {
    maxOutputTokens,
    reasoningOutputTokens: maxOutputTokens + THINKING_TOKENS,
    requestTimeoutMs,
  };
}

export function outputCeiling(
  model: { readonly reasoning: boolean; readonly maxTokens: number },
  limits: Pick<ModelCallLimits, "maxOutputTokens" | "reasoningOutputTokens">,
): number {
  return Math.min(
    model.maxTokens,
    model.reasoning ? limits.reasoningOutputTokens : limits.maxOutputTokens,
  );
}
