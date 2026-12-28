import {
  type AssistantMessage,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
} from "@earendil-works/pi-ai";
import type { InterruptedDraft } from "./interrupted-draft.js";

export interface CutAnswer {
  readonly draft: InterruptedDraft;
  letGo(): void;
}

function draftOf({ content }: AssistantMessage): InterruptedDraft {
  return {
    thought: content
      .flatMap((part) => (part.type === "thinking" ? [part.thinking] : []))
      .join("\n"),
    answer: "",
    calls: content.flatMap((part) =>
      part.type === "toolCall" ? [{ name: part.name, arguments: part.arguments }] : [],
    ),
  };
}

export class AnswerInHand {
  readonly #unanswered: () => AssistantMessage;
  readonly #hangUp = new AbortController();
  readonly #output = createAssistantMessageEventStream();
  #latest: AssistantMessage | undefined;
  #ended = false;

  constructor(unanswered: () => AssistantMessage) {
    this.#unanswered = unanswered;
  }

  get hungUp(): boolean {
    return this.#hangUp.signal.aborted;
  }

  signalWith(signal: AbortSignal | undefined): AbortSignal {
    const own = this.#hangUp.signal;
    return signal === undefined ? own : AbortSignal.any([signal, own]);
  }

  follow(stream: AssistantMessageEventStream): AssistantMessageEventStream {
    void (async () => {
      try {
        for await (const event of stream) {
          if (this.#ended) continue;
          if (event.type === "done" || event.type === "error") this.#ended = true;
          else this.#latest = event.partial;
          this.#output.push(event);
        }
      } finally {
        if (!this.hungUp) {
          this.#ended = true;
          this.#output.end();
        }
      }
    })().catch(() => undefined);
    return this.#output;
  }

  cut(): CutAnswer | null {
    if (this.#ended) return null;
    this.#ended = true;
    const written = structuredClone(this.#latest ?? this.#unanswered());
    this.#hangUp.abort();
    const message: AssistantMessage = {
      ...written,
      content: written.content.filter(({ type }) => type === "text"),
      stopReason: "stop",
    };
    return {
      draft: draftOf(written),
      letGo: () => this.#output.push({ type: "done", reason: "stop", message }),
    };
  }
}
