import {
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
} from "@earendil-works/pi-ai";

export interface ModelRoute {
  readonly answer: Promise<AssistantMessageEventStream>;
  reacted?(): void;
  won(): void;
  lost(): void;
}

export function reacts(event: AssistantMessageEvent): boolean {
  if (event.type === "start" || event.type === "text_start" || event.type === "error") return false;
  return event.type === "text_delta" ? event.delta !== "" : event.type !== "text_end";
}

export function whenItReacts(
  stream: AssistantMessageEventStream,
  reacted: () => void,
): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream();
  void (async () => {
    let silent = true;
    try {
      for await (const event of stream) {
        if (silent && reacts(event)) {
          silent = false;
          reacted();
        }
        output.push(event);
      }
    } finally {
      output.end();
    }
  })().catch(() => undefined);
  return output;
}

export function quickerRoute(options: {
  readonly first: ModelRoute;
  readonly other: () => ModelRoute | undefined;
  readonly otherAfterMs: number;
  readonly otherOnceFirstFails?: boolean;
  readonly failed: () => AssistantMessageEvent;
}): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream();
  const asked = new Set<ModelRoute>();
  let answering: ModelRoute | undefined;
  let firstFailure: { route: ModelRoute; events: AssistantMessageEvent[] } | undefined;
  let waiting = 0;
  let otherAsked = false;

  const settleOn = (route: ModelRoute, events: readonly AssistantMessageEvent[]) => {
    clearTimeout(timer);
    answering = route;
    for (const another of asked) if (another !== route) another.lost();
    route.won();
    for (const event of events) output.push(event);
  };
  const follow = async (route: ModelRoute): Promise<void> => {
    asked.add(route);
    waiting += 1;
    let held: AssistantMessageEvent[] = [];
    let last: AssistantMessageEvent | undefined;
    try {
      for await (const event of await route.answer) {
        if (answering !== undefined && answering !== route) return;
        last = event;
        if (answering === route) {
          output.push(event);
          continue;
        }
        held.push(event);
        if (!reacts(event)) continue;
        route.reacted?.();
        settleOn(route, held);
        held = [];
      }
    } catch {
      last = undefined;
    }
    waiting -= 1;
    if (answering === route) {
      if (last?.type !== "done" && last?.type !== "error") output.push(options.failed());
      output.end();
      return;
    }
    if (answering !== undefined) return;
    if (last?.type !== "error") held = [...held, options.failed()];
    firstFailure ??= { route, events: held };
    if (waiting > 0 || (options.otherOnceFirstFails === true && askOther())) return;
    settleOn(firstFailure.route, firstFailure.events);
    output.end();
  };
  const askOther = (): boolean => {
    if (otherAsked) return false;
    otherAsked = true;
    const route = options.other();
    if (route === undefined) return false;
    void follow(route);
    return true;
  };
  const timer = setTimeout(() => {
    if (answering === undefined && firstFailure === undefined) askOther();
  }, options.otherAfterMs);
  void follow(options.first);
  return output;
}
