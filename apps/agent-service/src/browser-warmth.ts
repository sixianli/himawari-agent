export interface BrowserWarmthOptions {
  readonly warm: () => Promise<void>;
  readonly onFailure: (error: unknown) => void;
}

export class BrowserWarmth {
  readonly #options: BrowserWarmthOptions;
  #started = false;
  #warming: Promise<void> | null = null;
  #again = false;

  constructor(options: BrowserWarmthOptions) {
    this.#options = options;
  }

  serviceStarted(): void {
    this.#started = true;
    this.#warmUp();
  }

  computersConnected(): void {
    if (this.#started) this.#warmUp();
  }

  #warmUp(): void {
    if (this.#warming) {
      this.#again = true;
      return;
    }
    this.#warming = this.#options
      .warm()
      .catch(this.#options.onFailure)
      .finally(() => {
        this.#warming = null;
        if (!this.#again) return;
        this.#again = false;
        this.#warmUp();
      });
  }
}
