export const ACTION_HOLD_STREAM_EVENT = "actions.held";

const QUEUE_LIMIT = 50;

export function actionHoldFrame(threadId: string): string {
  return `event: ${ACTION_HOLD_STREAM_EVENT}\ndata: ${JSON.stringify({ threadId })}\n\n`;
}

export class ActionHoldHub {
  readonly #listeners = new Set<(threadId: string) => void>();

  held(threadId: string): number {
    const listeners = [...this.#listeners];
    for (const listener of listeners) listener(threadId);
    return listeners.length;
  }

  listen(): { readonly next: () => Promise<string>; readonly close: () => void } {
    const queue: string[] = [];
    let wake: (() => void) | undefined;
    const listener = (threadId: string) => {
      if (queue.includes(threadId)) return;
      if (queue.length >= QUEUE_LIMIT) queue.shift();
      queue.push(threadId);
      wake?.();
    };
    this.#listeners.add(listener);
    return {
      next: async () => {
        while (queue.length === 0)
          await new Promise<void>((resolve) => {
            wake = () => {
              wake = undefined;
              resolve();
            };
          });
        return queue.shift() as string;
      },
      close: () => {
        this.#listeners.delete(listener);
      },
    };
  }
}

export async function* withActionHolds(
  source: AsyncGenerator<string>,
  hub: ActionHoldHub,
): AsyncGenerator<string> {
  const listening = hub.listen();
  const iterator = source[Symbol.asyncIterator]();
  let frame: Promise<IteratorResult<string>> | undefined;
  let signal: Promise<{ readonly threadId: string }> | undefined;
  try {
    while (true) {
      frame ??= iterator.next();
      signal ??= listening.next().then((threadId) => ({ threadId }));
      const next = await Promise.race([frame, signal]);
      if ("threadId" in next) {
        signal = undefined;
        yield actionHoldFrame(next.threadId);
        continue;
      }
      frame = undefined;
      if (next.done) return;
      yield next.value;
    }
  } finally {
    listening.close();
    void iterator.return?.(undefined).catch(() => undefined);
  }
}
