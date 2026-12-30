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
  #verdict: Promise<void> | undefined;
  #expired = false;
  #withdrawn = false;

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
    const { opening } = this.#shown.account;
    if (!this.#port || !opening || this.#verdict || this.#request.threadId === null) return;
    this.#verdict = this.#port.expired(this.#request, opening.text).then(
      (expired) => {
        this.#expired = expired;
        this.withdrawOnceAnswering();
      },
      () => undefined,
    );
  }

  withdrawOnceAnswering(): void {
    const { account, writing } = this.#shown;
    const { opening } = account;
    if (!this.#expired || this.#withdrawn || !opening || !writing?.text.trim()) return;
    if (writing.timestamp === opening.timestamp) return;
    this.#withdrawn = true;
    account.withdrawOpening();
    try {
      this.#port?.withdrawn(this.#request, opening);
    } catch {}
  }

  async settled(): Promise<void> {
    await this.#verdict;
  }
}
