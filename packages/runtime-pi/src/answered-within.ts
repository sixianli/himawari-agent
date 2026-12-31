import {
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
} from "@earendil-works/pi-ai";
import { reacts } from "./quicker-route.js";

export function answeredWithin(options: {
  readonly stream: AssistantMessageEventStream;
  readonly withinMs: number;
  readonly leave: () => void;
  readonly failed: () => AssistantMessageEvent;
}): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream();
  let gaveUp = false;
  const timer = setTimeout(() => {
    gaveUp = true;
    options.leave();
    output.push(options.failed());
    output.end();
  }, options.withinMs);
  void (async () => {
    try {
      for await (const event of options.stream) {
        if (gaveUp) return;
        if (reacts(event) || event.type === "error") clearTimeout(timer);
        output.push(event);
      }
    } finally {
      clearTimeout(timer);
      if (!gaveUp) output.end();
    }
  })().catch(() => undefined);
  return output;
}
