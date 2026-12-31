import type {
  ModelDescriptor,
  ModelInvocationRequest,
} from "@himawari-agent/application/runtime-port";
import {
  ConfiguredPiModelBindingPort,
  leastThinkingLevel,
  PiModelTransport,
} from "@himawari-agent/runtime-pi";
import { testModelEgress } from "@himawari-agent/testing";
import { EnvHttpProxyAgent, fetch as proxiedFetch } from "undici";
import { type RelayFetch, startModelRelay } from "../../test/integration/tool-use/relay.ts";
import { createEvalBudget, type EvalBudget } from "./eval-budget.mjs";
import { evalModel } from "./eval-model.ts";

const ATTEMPTS = 6;
const REQUEST_TIMEOUT_MS = 300_000;
const UNFIT_ANSWERS = [
  "AI_GATEWAY_OUTPUT_TRUNCATED",
  "AI_GATEWAY_TOOL_CALL_UNSUPPORTED",
  "AI_GATEWAY_EMPTY_RESPONSE",
];

export interface ExamineeAnswer {
  readonly text: string;
  readonly ms: number;
  readonly usd: number;
}

export interface Examinee {
  readonly model: string;
  readonly thinkingLevel: string | null;
  readonly relayBaseUrl: string;
  readonly budget: EvalBudget;
  ask(prompt: string, maxOutputTokens: number): Promise<ExamineeAnswer>;
  close(): Promise<void>;
}

export interface ExamineeOptions {
  readonly capUsd: number;
  readonly fetch?: RelayFetch;
  readonly pauseMs?: (attempt: number) => number;
}

function throughProxy(): RelayFetch {
  const dispatcher =
    process.env["HTTPS_PROXY"] || process.env["https_proxy"] ? new EnvHttpProxyAgent() : undefined;
  return (url, init) =>
    proxiedFetch(url, {
      ...(init as object),
      ...(dispatcher ? { dispatcher } : {}),
    }) as unknown as Promise<Response>;
}

function withThinking(ask: RelayFetch, level: string | undefined): RelayFetch {
  if (level === undefined) return ask;
  return (url, init) =>
    ask(url, {
      ...init,
      body: new TextEncoder().encode(
        JSON.stringify({
          ...JSON.parse(new TextDecoder().decode(init.body as Uint8Array)),
          reasoning_effort: level,
        }),
      ),
    });
}

export async function openExaminee(options: ExamineeOptions): Promise<Examinee> {
  const upstream = (
    process.env["EVAL_BASE_URL"]?.trim() || "https://opencode.ai/inference/go/v1"
  ).replace(/\/+$/u, "");
  const { model, cost, messagesEndpoint, ...abilities } = evalModel(process.env);
  const apiKey = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
  const chosenLevel = process.env["EVAL_THINKING_LEVEL"]?.trim() || undefined;
  if (chosenLevel !== undefined && messagesEndpoint)
    throw new Error("EVAL_THINKING_LEVEL_UNSUPPORTED");
  const ask = withThinking(options.fetch ?? throughProxy(), chosenLevel);
  const pauseMs = options.pauseMs ?? ((attempt: number) => 5000 * attempt);
  const budget = createEvalBudget({ capUsd: options.capUsd, price: cost });
  const relay = await startModelRelay({ upstream, apiKey, budget, fetch: ask });
  const descriptor = {
    ref: `magpie:${model}`,
    routingClass: "primary" as const,
    priority: 1,
    provider: "magpie" as const,
    model,
    version: "eval",
    name: model,
    api: "openai-completions" as const,
    ...(messagesEndpoint ? { nativeApi: "anthropic-messages" as const } : {}),
    baseUrl: relay.baseUrl,
    reasoning: abilities.thinkingLevels.length > 0,
    ...(abilities.thinkingLevels.length > 0 ? { thinkingLevels: abilities.thinkingLevels } : {}),
    input: ["text" as const],
    cost: { ...cost },
    contextWindow: abilities.contextWindow,
    maxTokens: abilities.maxTokens,
    capabilities: ["text"],
    disclosure: "external_remote" as const,
    secretRequirement: {
      secretRef: "eval-key",
      secretVersion: "v1",
      purpose: "model-provider-auth",
    },
  };
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [descriptor],
    secretSource: { productionSuitable: true, resolve: async () => apiKey },
  });
  const binding = await models.resolve(descriptor.ref);
  let asked = 0;

  async function once(prompt: string, maxOutputTokens: number) {
    asked += 1;
    const written: string[] = [];
    const transport = new PiModelTransport({
      egress: testModelEgress(),
      models,
      payloads: {
        readText: async () => prompt,
        writeText: async ({ content }) => {
          written.push(content);
          return `eval-output-${written.length}`;
        },
      },
      clock: { now: () => new Date().toISOString() },
      maxOutputTokens,
      requestTimeoutMs: REQUEST_TIMEOUT_MS,
      disableThinking: true,
    });
    const request: ModelInvocationRequest = {
      invocationId: `eval:${asked}`,
      runId: `eval-run:${asked}` as never,
      modelRef: descriptor.ref,
      inputRef: "eval-prompt",
      dataClassification: "private",
      allowedDisclosureRef: "eval",
      secretHandleRefs: ["eval"],
      correlationId: `eval:${asked}`,
    };
    for await (const event of transport.invoke({
      descriptor: descriptor as unknown as ModelDescriptor,
      request,
      secretValues: [apiKey],
    })) {
      if (event.type === "model.failed") return { failed: event };
      if (event.type === "model.completed") {
        const cacheRead = event.cacheReadTokens ?? 0;
        const cacheWrite = event.cacheWriteTokens ?? 0;
        return {
          answer: {
            text: written.join(""),
            ms: event.latencyMs,
            usd:
              ((event.inputTokens - cacheRead - cacheWrite) * cost.input +
                event.outputTokens * cost.output +
                cacheRead * cost.cacheRead +
                cacheWrite * cost.cacheWrite) /
              1_000_000,
          },
        };
      }
    }
    throw new Error("EVAL_MODEL_NEVER_FINISHED");
  }

  return {
    model,
    thinkingLevel:
      chosenLevel ??
      (abilities.thinkingLevels.length > 0 ? leastThinkingLevel(binding.model) : null),
    relayBaseUrl: relay.baseUrl,
    budget,
    async ask(prompt, maxOutputTokens) {
      for (let attempt = 1; ; attempt += 1) {
        const { answer, failed } = await once(prompt, maxOutputTokens);
        if (answer) return answer;
        if (relay.refusedOverBudget) throw relay.refusedOverBudget;
        if (UNFIT_ANSWERS.includes(failed.errorCode) && (!failed.retryable || attempt >= ATTEMPTS))
          return {
            text: "",
            ms: failed.latencyMs,
            usd: (maxOutputTokens * cost.output) / 1_000_000,
          };
        if (!failed.retryable || attempt >= ATTEMPTS)
          throw new Error(`EVAL_MODEL_FAILED ${failed.errorCode}`);
        await new Promise((resolve) => setTimeout(resolve, pauseMs(attempt)));
      }
    },
    async close() {
      await models.close();
      await relay.close();
    },
  };
}
