import type { StoredChangesPort } from "../src/index.js";

export class ManualStoredChanges implements StoredChangesPort {
  #version = 0;
  readonly #listeners = new Set<() => void>();

  version(): number {
    return this.#version;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  get listenerCount(): number {
    return this.#listeners.size;
  }

  note(): void {
    this.#version += 1;
    for (const listener of [...this.#listeners]) listener();
  }
}
