const LONGEST_NAP_MS = 24 * 60 * 60_000;

export class LookAgain {
  readonly #options: { readonly now: () => string; readonly look: () => void };
  readonly #awaited = new Set<string>();

  constructor(options: { readonly now: () => string; readonly look: () => void }) {
    this.#options = options;
  }

  at(moment: string): void {
    if (this.#awaited.has(moment)) return;
    this.#awaited.add(moment);
    this.#nap(moment);
  }

  #nap(moment: string): void {
    const left = Date.parse(moment) - Date.parse(this.#options.now());
    setTimeout(
      () => {
        if (Date.parse(this.#options.now()) < Date.parse(moment)) return this.#nap(moment);
        this.#awaited.delete(moment);
        this.#options.look();
      },
      Math.min(LONGEST_NAP_MS, Math.max(0, left)),
    ).unref();
  }
}
