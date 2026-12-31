import {
  type AssistantMessage,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
} from "@earendil-works/pi-ai";
import { draftOf, type InterruptedDraft } from "./interrupted-draft.js";

export interface CutAnswer {
  readonly draft: InterruptedDraft;
  letGo(): void;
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

  cut(leaves: "words" | "nothing" | "unfinished" = "words"): CutAnswer | null {
    if (this.#ended) return null;
    this.#ended = true;
    const written = structuredClone(this.#latest ?? this.#unanswered());
    this.#hangUp.abort();
    const reason = leaves === "unfinished" ? "length" : "stop";
    const message: AssistantMessage = {
      ...written,
      content: leaves === "words" ? written.content.filter(({ type }) => type === "text") : [],
      stopReason: reason,
    };
    return {
      draft: draftOf(written),
      letGo: () => this.#output.push({ type: "done", reason, message }),
    };
  }
}
