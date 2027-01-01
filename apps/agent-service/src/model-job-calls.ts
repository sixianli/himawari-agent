import { THINKING_TOKENS } from "@himawari-agent/runtime-pi";
import type { ModelJob } from "./model-jobs.js";

export interface ModelCallLimits {
  readonly maxOutputTokens: number;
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
  return { maxOutputTokens: tokens + items * tokensPerItem, requestTimeoutMs };
}

export function outputCeiling(
  model: { readonly reasoning: boolean; readonly maxTokens: number },
  answer: { readonly maxOutputTokens: number; readonly omitThinking?: boolean },
): number {
  const thinking = model.reasoning && answer.omitThinking !== true ? THINKING_TOKENS : 0;
  return Math.min(model.maxTokens, answer.maxOutputTokens + thinking);
}
