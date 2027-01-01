export type ThreadSignal = "actions.held" | "thread.notices_changed";

const QUEUE_LIMIT = 50;

const LOOK_CHANGED = "event: look.changed\ndata: {}\n\n";

function signalFrame(signal: ThreadSignal, threadId: string): string {
  return `event: ${signal}\ndata: ${JSON.stringify({ threadId })}\n\n`;
}

export class ThreadSignalHub {
  readonly #listeners = new Set<(frame: string) => void>();

  held(threadId: string): number {
    return this.#send("actions.held", threadId);
  }

  noticesChanged(threadId: string): number {
    return this.#send("thread.notices_changed", threadId);
  }

  lookChanged(): number {
    return this.#broadcast(LOOK_CHANGED);
  }

  #send(signal: ThreadSignal, threadId: string): number {
    return this.#broadcast(signalFrame(signal, threadId));
  }

  #broadcast(frame: string): number {
    const listeners = [...this.#listeners];
    for (const listener of listeners) listener(frame);
    return listeners.length;
  }

  listen(): { readonly next: () => Promise<string>; readonly close: () => void } {
    const queue: string[] = [];
    let wake: (() => void) | undefined;
    const listener = (frame: string) => {
      if (queue.includes(frame)) return;
      if (queue.length >= QUEUE_LIMIT) queue.shift();
      queue.push(frame);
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

export async function* withThreadSignals(
  source: AsyncGenerator<string>,
  hub: ThreadSignalHub,
): AsyncGenerator<string> {
  const listening = hub.listen();
  const iterator = source[Symbol.asyncIterator]();
  let frame: Promise<IteratorResult<string>> | undefined;
  let signal: Promise<{ readonly signal: string }> | undefined;
  try {
    while (true) {
      frame ??= iterator.next();
      signal ??= listening.next().then((sent) => ({ signal: sent }));
      const next = await Promise.race([frame, signal]);
      if ("signal" in next) {
        signal = undefined;
        yield next.signal;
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
