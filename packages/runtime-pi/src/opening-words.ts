import {
  joinedWords,
  type RunAccount,
  type RuntimeRequest,
  type SaidWords,
} from "@himawari-agent/application/runtime-port";

export interface OpeningWordsPort {
  readonly expired: (request: RuntimeRequest, text: string) => Promise<boolean>;
  readonly covered: (request: RuntimeRequest, text: string, answer: string) => Promise<boolean>;
  readonly withdrawn: (request: RuntimeRequest, opening: SaidWords) => void;
}

export class OpeningWords {
  readonly #port: OpeningWordsPort | undefined;
  readonly #request: RuntimeRequest;
  readonly #shown: { readonly account: RunAccount; readonly writing: SaidWords | undefined };
  readonly #verdicts = new Map<SaidWords, Promise<void>>();
  readonly #expired = new Set<SaidWords>();
  readonly #withdrawn = new Set<SaidWords>();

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
    const { writing } = this.#shown;
    if (!writing?.text.trim()) return;
    for (const words of this.#expired) {
      if (writing.timestamp === words.timestamp) continue;
      this.#expired.delete(words);
      this.#withdraw(words);
    }
  }

  async settled(): Promise<void> {
    await Promise.all(this.#verdicts.values());
    const port = this.#port;
    const { account } = this.#shown;
    const answer = joinedWords(account.answeredAfterSteps);
    if (!port || this.#request.threadId === null || !answer.trim()) return;
    await Promise.all(
      account.saidBeforeSteps
        .filter((words) => !this.#withdrawn.has(words))
        .map((words) =>
          port.covered(this.#request, words.text, answer).then(
            (covered) => {
              if (covered) this.#withdraw(words);
            },
            () => undefined,
          ),
        ),
    );
  }

  #withdraw(words: SaidWords): void {
    this.#withdrawn.add(words);
    this.#shown.account.withdraw(words);
    try {
      this.#port?.withdrawn(this.#request, words);
    } catch {}
  }
}
