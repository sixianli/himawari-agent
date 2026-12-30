import {
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
} from "@earendil-works/pi-ai";

export function heldUntil<T>(options: {
  readonly stream: AssistantMessageEventStream;
  readonly settled: Promise<T>;
  readonly stands: (found: T) => boolean;
  readonly failed: () => AssistantMessageEvent;
}): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream();
  const held: AssistantMessageEvent[] = [];
  let state = "holding" as "holding" | "open" | "dropped";
  let ended = false;
  void (async () => {
    try {
      for await (const event of options.stream) {
        if (state === "dropped") return;
        if (state === "open") output.push(event);
        else held.push(event);
      }
    } finally {
      ended = true;
      if (state === "open") output.end();
    }
  })().catch(() => undefined);
  void options.settled.then(
    (found) => {
      if (!options.stands(found)) {
        state = "dropped";
        output.end();
        return;
      }
      state = "open";
      for (const event of held.splice(0)) output.push(event);
      if (ended) output.end();
    },
    () => {
      state = "dropped";
      output.push(options.failed());
      output.end();
    },
  );
  return output;
}
