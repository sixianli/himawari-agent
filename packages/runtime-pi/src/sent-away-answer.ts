import {
  type AssistantMessage,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
} from "@earendil-works/pi-ai";
import { reacts } from "./quicker-route.js";

export function unlessSentAway(options: {
  readonly sentAway: Promise<boolean>;
  readonly ask: (signal: AbortSignal) => Promise<AssistantMessageEventStream>;
  readonly hangsUp: () => AssistantMessage;
}): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream();
  const left = new AbortController();
  let settled = false;
  const follow = async () => {
    try {
      for await (const event of await options.ask(left.signal)) {
        if (left.signal.aborted) return;
        settled ||= reacts(event) || event.type === "done";
        output.push(event);
      }
    } finally {
      if (!left.signal.aborted) output.end();
    }
  };
  void options.sentAway
    .then((isSentAway) => {
      if (!isSentAway || settled) return;
      left.abort();
      output.push({ type: "done", reason: "toolUse", message: options.hangsUp() });
      output.end();
    })
    .catch(() => undefined);
  void follow().catch(() => undefined);
  return output;
}
