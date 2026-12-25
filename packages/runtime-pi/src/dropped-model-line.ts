import {
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
  isContextOverflow,
} from "@earendil-works/pi-ai";

export const STREAM_WITHOUT_ENDING = "Model provider stream ended without a terminal event";
export const STREAM_FAILED = "Model provider stream failed";

const CUT_ON_OUR_SIDE: ReadonlySet<string> = new Set([STREAM_WITHOUT_ENDING, STREAM_FAILED]);

const NO_ANSWER_AT_ALL: ReadonlySet<string> = new Set([
  "Connection error.",
  "Request timed out.",
  "fetch failed",
]);

const WORDS_WITHOUT_PRIVATE_TEXT: ReadonlySet<string> = new Set([
  ...CUT_ON_OUR_SIDE,
  ...NO_ANSWER_AT_ALL,
  "Stream ended without finish_reason",
  "Anthropic stream ended before message_stop",
  "Anthropic stream ended without a stop reason",
  "OpenAI Responses stream ended before a terminal response event",
  "OpenAI Responses stream ended without a stop reason",
  "terminated",
]);

export type LineFailure = "cut" | "unreachable";

export function lineFailureOf(
  errorMessage: string | undefined,
  responseStatus: number | undefined,
): LineFailure | null {
  if (errorMessage === undefined || errorMessage.length === 0) return null;
  if (CUT_ON_OUR_SIDE.has(errorMessage)) return "cut";
  if (isContextOverflow({ stopReason: "error", errorMessage } as AssistantMessage)) return null;
  if (responseStatus !== undefined && responseStatus >= 200 && responseStatus < 300) return "cut";
  return NO_ANSWER_AT_ALL.has(errorMessage) ? "unreachable" : null;
}

export function lineFailureWords(errorMessage: string): string | undefined {
  return WORDS_WITHOUT_PRIVATE_TEXT.has(errorMessage) ? errorMessage : undefined;
}

function openedAt(event: AssistantMessageEvent, timestamp: number): AssistantMessageEvent {
  if (event.type === "done") return { ...event, message: { ...event.message, timestamp } };
  if (event.type === "error") return { ...event, error: { ...event.error, timestamp } };
  return { ...event, partial: { ...event.partial, timestamp } };
}

export function resentOnceWhenCut(
  first: AssistantMessageEventStream,
  cut: (errorMessage: string | undefined) => boolean,
  resend: () => Promise<AssistantMessageEventStream>,
): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream();
  void (async () => {
    let started: number | undefined;
    try {
      for await (const event of first) {
        if (event.type === "start") started = event.partial.timestamp;
        if (event.type !== "error" || event.reason !== "error" || !cut(event.error.errorMessage)) {
          output.push(event);
          continue;
        }
        const again = await resend().catch(() => undefined);
        if (again === undefined) {
          output.push(event);
          return;
        }
        for await (const next of again) {
          if (started === undefined) output.push(next);
          else if (next.type !== "start") output.push(openedAt(next, started));
        }
        return;
      }
    } finally {
      output.end();
    }
  })().catch(() => undefined);
  return output;
}
