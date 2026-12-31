import type {
  RunAccount,
  RuntimeRequest,
  SaidWords,
} from "@himawari-agent/application/runtime-port";

export interface OpeningWordsPort {
  readonly expired: (request: RuntimeRequest, text: string) => Promise<boolean>;
  readonly withdrawn: (request: RuntimeRequest, opening: SaidWords) => void;
}

export class OpeningWords {
  readonly #port: OpeningWordsPort | undefined;
  readonly #request: RuntimeRequest;
  readonly #shown: { readonly account: RunAccount; readonly writing: SaidWords | undefined };
  readonly #verdicts = new Map<SaidWords, Promise<void>>();
  readonly #expired = new Set<SaidWords>();

  constructor(
    port: OpeningWordsPort | undefined,
    request: RuntimeRequest,
    shown: { readonly account: RunAccount; readonly writing: SaidWords | undefined },
  ) {
    this.#port = port;
    this.#request = request;
    this.#shown = shown;
  }

  judge(): void {
    if (!this.#port || this.#request.threadId === null) return;
    for (const words of this.#shown.account.saidBeforeSteps) {
      if (this.#verdicts.has(words)) continue;
      this.#verdicts.set(
        words,
        this.#port.expired(this.#request, words.text).then(
          (expired) => {
            if (expired) this.#expired.add(words);
            this.withdrawOnceAnswering();
          },
          () => undefined,
        ),
      );
    }
  }

  withdrawOnceAnswering(): void {
    const { account, writing } = this.#shown;
    if (!writing?.text.trim()) return;
    for (const words of this.#expired) {
      if (writing.timestamp === words.timestamp) continue;
      this.#expired.delete(words);
      account.withdraw(words);
      try {
        this.#port?.withdrawn(this.#request, words);
      } catch {}
    }
  }

  async settled(): Promise<void> {
    await Promise.all(this.#verdicts.values());
  }
}
