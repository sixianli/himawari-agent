import type { DeviceActionDeliveryPort } from "@himawari-agent/application";

export const DEVICE_ACTIONS_STREAM_EVENT = "device.actions";

export function deviceActionsFrame(): string {
  return `event: ${DEVICE_ACTIONS_STREAM_EVENT}\ndata: {}\n\n`;
}

export class DeviceActionHub implements DeviceActionDeliveryPort {
  readonly #listeners = new Map<string, Set<() => void>>();
  readonly #waiters = new Map<string, Set<() => void>>();
  readonly #arrivals = new Map<string, Set<() => void>>();
  readonly #leftAt = new Map<string, number>();

  connected(deviceId: string): boolean {
    return (this.#listeners.get(deviceId)?.size ?? 0) > 0;
  }

  leftWithin(deviceId: string, milliseconds: number): boolean {
    const leftAt = this.#leftAt.get(deviceId);
    return leftAt !== undefined && performance.now() - leftAt <= milliseconds;
  }

  async waitConnected(deviceId: string, milliseconds: number): Promise<boolean> {
    if (!this.connected(deviceId)) await this.#wait(this.#arrivals, deviceId, milliseconds);
    return this.connected(deviceId);
  }

  announce(deviceId: string): void {
    for (const listener of [...(this.#listeners.get(deviceId) ?? [])]) listener();
  }

  settled(actionId: string): void {
    this.#release(this.#waiters, actionId);
  }

  #release(waiting: Map<string, Set<() => void>>, key: string): void {
    const waiters = waiting.get(key);
    waiting.delete(key);
    for (const waiter of waiters ?? []) waiter();
  }

  waitFor(actionId: string, milliseconds: number, signal?: AbortSignal): Promise<void> {
    return this.#wait(this.#waiters, actionId, milliseconds, signal);
  }

  #wait(
    waiting: Map<string, Set<() => void>>,
    key: string,
    milliseconds: number,
    signal?: AbortSignal,
  ): Promise<void> {
    if (milliseconds <= 0 || signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const waiters = waiting.get(key) ?? new Set();
      waiting.set(key, waiters);
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        waiters.delete(done);
        if (waiters.size === 0 && waiting.get(key) === waiters) waiting.delete(key);
        resolve();
      };
      const timer = setTimeout(done, milliseconds);
      signal?.addEventListener("abort", done);
      waiters.add(done);
    });
  }

  listen(deviceId: string): { readonly next: () => Promise<void>; readonly close: () => void } {
    const listeners = this.#listeners.get(deviceId) ?? new Set();
    this.#listeners.set(deviceId, listeners);
    let pending = true;
    let wake: (() => void) | undefined;
    const listener = () => {
      pending = true;
      wake?.();
    };
    listeners.add(listener);
    this.#leftAt.delete(deviceId);
    this.#release(this.#arrivals, deviceId);
    return {
      next: () =>
        new Promise((resolve) => {
          const deliver = () => {
            pending = false;
            wake = undefined;
            resolve();
          };
          if (pending) deliver();
          else wake = deliver;
        }),
      close: () => {
        listeners.delete(listener);
        if (listeners.size === 0 && this.#listeners.get(deviceId) === listeners) {
          this.#listeners.delete(deviceId);
          this.#leftAt.set(deviceId, performance.now());
        }
      },
    };
  }
}

export async function* withDeviceActionSignals(
  source: AsyncGenerator<string>,
  hub: DeviceActionHub,
  deviceId: string,
): AsyncGenerator<string> {
  const listening = hub.listen(deviceId);
  const iterator = source[Symbol.asyncIterator]();
  let frame: Promise<IteratorResult<string>> | undefined;
  let signal: Promise<"signal"> | undefined;
  try {
    while (true) {
      frame ??= iterator.next();
      signal ??= listening.next().then(() => "signal" as const);
      const next = await Promise.race([frame, signal]);
      if (next === "signal") {
        signal = undefined;
        yield deviceActionsFrame();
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
