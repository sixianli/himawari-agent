import type { RuntimeEvent } from "@himawari-agent/application/runtime-port";

export class RuntimeEventQueue implements AsyncIterable<RuntimeEvent> {
  readonly #values: { value: RuntimeEvent; accepted: () => void }[] = [];
  readonly #waiters: Array<(result: IteratorResult<RuntimeEvent>) => void> = [];
  #closed = false;

  push(value: RuntimeEvent): Promise<void> {
    if (this.#closed) return Promise.resolve();
    const waiter = this.#waiters.shift();
    if (waiter) {
      waiter({ done: false, value });
      return Promise.resolve();
    }
    return new Promise((accepted) => this.#values.push({ value, accepted }));
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#values) pending.accepted();
    for (const waiter of this.#waiters.splice(0)) waiter({ done: true, value: undefined });
  }

  [Symbol.asyncIterator](): AsyncIterator<RuntimeEvent> {
    return {
      next: async () => {
        const pending = this.#values.shift();
        if (pending !== undefined) {
          pending.accepted();
          return { done: false as const, value: pending.value };
        }
        if (this.#closed) return { done: true as const, value: undefined };
        return new Promise<IteratorResult<RuntimeEvent>>((resolve) => this.#waiters.push(resolve));
      },
    };
  }
}
