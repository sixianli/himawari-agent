import {
  type Api,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
  type Model,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import type { ToolAppendOutcomes } from "@himawari-agent/application/runtime-port";
import { isToolChange } from "./tool-loadout.js";

type TranscriptContext = { readonly messages: readonly { readonly role: string }[] };

type StreamFunction<C extends TranscriptContext> = (
  model: Model<Api>,
  context: C,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;

const INVALID_REQUEST = 400;

function compatOf(model: Model<Api>): Record<string, unknown> | undefined {
  return (model as { readonly compat?: Record<string, unknown> }).compat;
}

function declaresNativeToolChanges(model: Model<Api>): boolean {
  const compat = compatOf(model);
  return (
    compat?.["supportsMidConvoSystemMessages"] === true &&
    compat?.["supportsMidConvoToolChanges"] === true
  );
}

function withoutNativeToolChanges(model: Model<Api>): Model<Api> {
  return {
    ...model,
    compat: {
      ...compatOf(model),
      supportsMidConvoSystemMessages: false,
      supportsMidConvoToolChanges: false,
    },
  } as Model<Api>;
}

function modelKey(model: Model<Api>): string {
  return `${model.provider}/${model.id}`;
}

function startsOutput(event: AssistantMessageEvent): boolean {
  return event.type !== "start" && event.type !== "error";
}

export class ToolChangeSupport {
  readonly #known = new Map<string, boolean>();
  readonly #losesCache = new Set<string>();

  appendable(model: Model<Api>): boolean {
    const key = modelKey(model);
    return (
      declaresNativeToolChanges(model) &&
      this.#known.get(key) !== false &&
      !this.#losesCache.has(key)
    );
  }

  learnFromUsage(model: Model<Api>, { kept, lost }: ToolAppendOutcomes): void {
    if (lost > kept) this.#losesCache.add(modelKey(model));
    else this.#losesCache.delete(modelKey(model));
  }

  forward<C extends TranscriptContext>(forward: StreamFunction<C>): StreamFunction<C> {
    return async (model, context, options) => {
      if (!declaresNativeToolChanges(model)) return forward(model, context, options);
      const key = modelKey(model);
      if (!this.appendable(model))
        return forward(withoutNativeToolChanges(model), context, options);
      if (this.#known.get(key) === true || !context.messages.slice(1).some(isToolChange))
        return forward(model, context, options);
      let status: number | undefined;
      const fetch = options?.fetch ?? globalThis.fetch;
      const observed: SimpleStreamOptions = {
        ...options,
        fetch: async (input, init) => {
          const response = await fetch(input, init);
          status ??= response.status;
          return response;
        },
      };
      const first = await forward(model, context, observed);
      const events = first[Symbol.asyncIterator]();
      const held: AssistantMessageEvent[] = [];
      for (;;) {
        const next = await events.next();
        if (next.done) break;
        held.push(next.value);
        if (startsOutput(next.value)) {
          this.#known.set(key, true);
          break;
        }
        if (next.value.type === "error") {
          if (status !== INVALID_REQUEST) break;
          const retried = await forward(withoutNativeToolChanges(model), context, options);
          return this.#learnFrom(retried, key);
        }
      }
      const output = createAssistantMessageEventStream();
      void (async () => {
        try {
          for (const event of held) output.push(event);
          if (held.at(-1)?.type !== "error")
            for (let next = await events.next(); !next.done; next = await events.next())
              output.push(next.value);
        } finally {
          output.end();
        }
      })().catch(() => undefined);
      return output;
    };
  }

  #learnFrom(stream: AssistantMessageEventStream, key: string): AssistantMessageEventStream {
    const output = createAssistantMessageEventStream();
    void (async () => {
      try {
        for await (const event of stream) {
          if (startsOutput(event)) this.#known.set(key, false);
          output.push(event);
        }
      } finally {
        output.end();
      }
    })().catch(() => undefined);
    return output;
  }
}
