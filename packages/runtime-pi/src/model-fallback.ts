import { randomUUID } from "node:crypto";
import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
  getSupportedThinkingLevels,
  type Model,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import {
  closestThinkingLevel,
  END_CALL_TOOL_NAME,
  type RuntimeModelRefusal,
  type RuntimeRequest,
} from "@himawari-agent/application/runtime-port";
import { piErrorEvent, unansweredMessage } from "./admitted-model-stream.js";
import type { AskedAhead } from "./ask-ahead.js";
import type {
  ModelResponse,
  PiModelBinding,
  PiModelFallback,
  PiStreamFunction,
} from "./model-binding.js";
import { levelHeldByRequestHead } from "./model-presentation.js";

const THINKING_IN_CALL = "low";

export const NEVER_SENT_AWAY = Promise.resolve(false);

export function hangsUpMessage(model: Model<Api>): AssistantMessage {
  return {
    ...unansweredMessage(model),
    content: [
      {
        type: "toolCall",
        id: `call_${randomUUID().replaceAll("-", "")}`,
        name: END_CALL_TOOL_NAME,
        arguments: {},
      },
    ],
    stopReason: "toolUse",
  };
}

export async function fallbackAtStart(
  fallback: PiModelFallback | undefined,
  chosenModelRef: string,
): Promise<{ readonly modelRef: string; readonly refused: RuntimeModelRefusal } | undefined> {
  if (fallback === undefined) return undefined;
  const refused = await fallback.unavailable(chosenModelRef);
  if (refused === undefined) return undefined;
  const fallbackRef = fallback.fallbackRef();
  if (fallbackRef === undefined || fallbackRef === chosenModelRef) return undefined;
  if ((await fallback.unavailable(fallbackRef)) !== undefined) return undefined;
  void fallback.recheck(chosenModelRef).catch(() => undefined);
  return { modelRef: fallbackRef, refused };
}

export type AskedAnswer = NonNullable<
  Awaited<ReturnType<AskedAhead<PiModelBinding, ModelResponse>["take"]>>
>;

export interface AnsweringRoute {
  readonly isOther: boolean;
  readonly left: AbortController;
  response?: ModelResponse | undefined;
}

type RunThinking = NonNullable<RuntimeRequest["thinkingLevel"]>;

export function fittedThinkingLevel(model: Model<Api>, wanted: string | undefined): RunThinking {
  return closestThinkingLevel(getSupportedThinkingLevels(model), wanted ?? "off") ?? "off";
}

export function fittedStreamOptions(
  model: Model<Api>,
  options: SimpleStreamOptions | undefined,
): SimpleStreamOptions | undefined {
  if (options === undefined) return undefined;
  const fitted: SimpleStreamOptions = { ...options };
  if (fitted.maxTokens !== undefined)
    fitted.maxTokens = Math.min(fitted.maxTokens, model.maxTokens);
  if (fitted.reasoning !== undefined) {
    const level = fittedThinkingLevel(model, fitted.reasoning);
    if (level === "off") delete fitted.reasoning;
    else fitted.reasoning = level as NonNullable<SimpleStreamOptions["reasoning"]>;
  }
  return fitted;
}

export function withThinkingInCall(
  model: Model<Api>,
  options: SimpleStreamOptions | undefined,
): SimpleStreamOptions | undefined {
  const level = options?.reasoning ?? "off";
  return levelHeldByRequestHead(model, level) === level
    ? options
    : fittedStreamOptions(model, { ...options, reasoning: THINKING_IN_CALL });
}

export function withLeastThinking(
  model: Model<Api>,
  options: SimpleStreamOptions | undefined,
): SimpleStreamOptions {
  const level = fittedThinkingLevel(model, "off");
  const { reasoning: _reasoning, ...rest } = options ?? {};
  return level === "off" ? rest : { ...rest, reasoning: level };
}

export function forwardThrough(binding: PiModelBinding): PiStreamFunction {
  return (model, context, options) => binding.modelRuntime.streamSimple(model, context, options);
}

export function withFallbackOnRefusal(
  first: AssistantMessageEventStream,
  model: Model<Api>,
  refused: (errorMessage: string | undefined) => boolean,
  fallback: () => Promise<AssistantMessageEventStream | undefined>,
): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream();
  void (async () => {
    const held: AssistantMessageEvent[] = [];
    let deciding = true;
    try {
      for await (const event of first) {
        if (!deciding) {
          output.push(event);
          continue;
        }
        if (event.type === "start") {
          held.push(event);
          continue;
        }
        deciding = false;
        if (event.type === "error" && refused(event.error.errorMessage)) {
          const replacement = await fallback().catch(() => undefined);
          if (replacement !== undefined) {
            for await (const next of replacement) output.push(next);
            return;
          }
        }
        for (const kept of held) output.push(kept);
        output.push(event);
      }
      for (const kept of deciding ? held : []) output.push(kept);
    } catch {
      output.push(piErrorEvent(model, "Model request failed"));
    } finally {
      output.end();
    }
  })().catch(() => undefined);
  return output;
}
