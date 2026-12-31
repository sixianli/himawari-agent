import type { StoredChangesPort } from "../ports/stored-changes.js";

export function storedChangeAfter(input: {
  readonly changes: StoredChangesPort;
  readonly version: number;
  readonly atMostMilliseconds: number;
  readonly signal?: AbortSignal | undefined;
}): Promise<void> {
  const { changes, version, atMostMilliseconds, signal } = input;
  return new Promise<void>((resolve) => {
    if (signal?.aborted || changes.version() !== version) return resolve();
    const done = () => {
      clearTimeout(timer);
      unsubscribe();
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, atMostMilliseconds);
    const unsubscribe = changes.subscribe(done);
    signal?.addEventListener("abort", done, { once: true });
  });
}
