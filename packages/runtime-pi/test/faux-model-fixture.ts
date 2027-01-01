import { setTimeout as sleep } from "node:timers/promises";
import {
  getCurrentSystemPrompt,
  getCurrentTools,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { ModelDescriptor } from "@himawari-agent/application/runtime-port";
import type { PiModelBinding, PiModelBindingPort } from "../src/pi-runtime-adapter.js";

interface FauxTool {
  readonly name: string;
  readonly id: string;
  readonly arguments: Record<string, unknown>;
}

export interface FauxProviderFailure {
  readonly failure: string;
}

export function observedRequest(context: unknown) {
  const { messages } = context as TranscriptContext;
  if (
    messages
      .slice(1)
      .some(
        (message) =>
          message.role === "system" &&
          (message.content !== "" ||
            message.sections !== undefined ||
            (message.toolsAdded === undefined && message.toolsRemoved === undefined)),
      )
  )
    throw new Error(
      "A system message other than a tool change reached the provider after the head",
    );
  return {
    systemPrompt: getCurrentSystemPrompt(messages),
    tools: getCurrentTools(messages),
    messages: messages.filter((message) => message.role !== "system"),
    transcript: messages,
  };
}

const calling = (batch: readonly FauxTool[] | FauxProviderFailure): ScriptedReply =>
  "failure" in batch ? { failsWith: batch.failure } : { tools: batch };

export async function createFauxModelFixture(
  answer: string | FauxProviderFailure,
  tool?: FauxTool | readonly FauxTool[] | FauxProviderFailure,
  followingBatches: readonly (readonly FauxTool[] | FauxProviderFailure)[] = [],
  laterAnswers: readonly (string | FauxProviderFailure)[] = [],
  duringAnswer?: (answerIndex: number) => void,
) {
  return createScriptedModelFixture([
    ...(tool ? [calling("name" in tool ? [tool] : tool)] : []),
    ...followingBatches.map(calling),
    ...[answer, ...laterAnswers].map((reply, answerIndex) => ({
      ...(typeof reply === "string" ? { text: reply } : { failsWith: reply.failure }),
      before: () => duringAnswer?.(answerIndex),
    })),
  ]);
}

export interface ScriptedReply {
  readonly thinking?: string;
  readonly text?: string;
  readonly tools?: readonly FauxTool[];
  readonly failsWith?: string;
  readonly before?: () => unknown;
  readonly silentForMs?: number;
}

export async function createScriptedModelFixture(
  replies: readonly ScriptedReply[],
  tokensPerSecond?: number,
  {
    reasoning = false,
    input,
  }: { readonly reasoning?: boolean; readonly input?: readonly ("text" | "image")[] } = {},
) {
  const ai = (await import("@earendil-works/pi-ai")) as unknown as {
    InMemoryCredentialStore: new () => unknown;
    fauxProvider(options?: { tokensPerSecond?: number; models?: readonly unknown[] }): {
      provider: unknown;
      getModel(): unknown;
      setResponses(responses: readonly unknown[]): void;
    };
    fauxAssistantMessage(
      content: unknown,
      options?: { stopReason?: string; errorMessage?: string; timestamp?: number },
    ): unknown;
  };
  const faux = ai.fauxProvider({
    ...(tokensPerSecond === undefined ? {} : { tokensPerSecond }),
    ...(reasoning || input
      ? { models: [{ id: "faux-1", name: "Faux", reasoning, ...(input ? { input } : {}) }] }
      : {}),
  });
  const observed: unknown[] = [];
  let lastWritten = 0;
  const writtenAt = () => {
    lastWritten = Math.max(Date.now(), lastWritten + 1);
    return lastWritten;
  };
  faux.setResponses(
    replies.map((reply) => async (context: unknown, options?: { signal?: AbortSignal }) => {
      const { thinking, text, tools = [], failsWith, before, silentForMs } = reply;
      observed.push(observedRequest(context));
      await before?.();
      if (silentForMs !== undefined)
        await sleep(silentForMs, undefined, { signal: options?.signal }).catch(() => undefined);
      if (failsWith !== undefined)
        return ai.fauxAssistantMessage(text ?? "", {
          stopReason: "error",
          errorMessage: failsWith,
          timestamp: writtenAt(),
        });
      if (tools.length === 0 && thinking === undefined)
        return ai.fauxAssistantMessage(text ?? "", { timestamp: writtenAt() });
      return ai.fauxAssistantMessage(
        [
          ...(thinking === undefined ? [] : [{ type: "thinking", thinking }]),
          ...(text === undefined ? [] : [{ type: "text", text }]),
          ...tools.map((call) => ({ type: "toolCall", ...call })),
        ],
        { stopReason: tools.length === 0 ? "stop" : "toolUse", timestamp: writtenAt() },
      );
    }),
  );
  const runtime = await ModelRuntime.create({
    credentials: new ai.InMemoryCredentialStore() as never,
    refreshOnCreate: false,
    modelsPath: null,
  });
  runtime.registerNativeProvider(faux.provider as never);
  const descriptor = {
    ref: "pi-local-test",
    provider: "faux",
    model: "faux-1",
    version: "1.5.0-test",
    routingClass: "local",
    priority: 1,
    disclosure: "local_only",
    capabilities: ["text", "tool_calling"],
    secretRequirement: null,
    pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    estimatedCostMicros: 1,
  } satisfies ModelDescriptor & {
    pricing: { input: number; output: number; cacheRead: number; cacheWrite: number };
    estimatedCostMicros: number;
  };
  const models: PiModelBindingPort = {
    resolve: async (ref) => {
      if (ref !== descriptor.ref) throw new Error("Unknown test model");
      return {
        model: faux.getModel(),
        modelRuntime: runtime,
        descriptor,
        admissionCost: {
          pricing: descriptor.pricing,
          estimatedCostMicros: descriptor.estimatedCostMicros,
        },
      } as PiModelBinding;
    },
  };
  return { models, descriptor, observed };
}

const THOUGHT_ABOUT = [
  "关卡",
  "障碍",
  "计分",
  "音效",
  "画面",
  "操作",
  "难度",
  "存档",
  "奖励",
  "敌人",
];
const about = (seed: number) =>
  THOUGHT_ABOUT[Math.floor(Math.abs(Math.sin(seed) * 10_000)) % THOUGHT_ABOUT.length];

export function longThought(sentences: number): string {
  return `先想好关卡。${Array.from({ length: sentences }, (_, at) => `先想好${about(at)}和${about(at * 3 + 1)}。`).join("")}`;
}
