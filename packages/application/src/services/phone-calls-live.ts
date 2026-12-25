import type { PhoneOwnerPort, PhoneOwnerQuestion, PhoneTurn } from "../ports/phone-call.js";
import type { ClockPort } from "../ports/system.js";
import type { PhoneCallStage } from "./phone-call-run.js";

export interface PhoneLiveQuestion extends PhoneOwnerQuestion {
  readonly id: string;
  readonly answerBy: string;
}

export interface PhoneLiveCall {
  readonly callId: string;
  readonly shop: string;
  readonly stage: PhoneCallStage;
  readonly talkingSince: string | null;
  readonly said: readonly PhoneTurn[];
  readonly question: PhoneLiveQuestion | null;
}

export interface PhoneLiveReporter {
  readonly onStage: (stage: PhoneCallStage) => void;
  readonly onSaid: (saidSoFar: readonly PhoneTurn[]) => void;
  readonly owner: PhoneOwnerPort;
  over(): void;
}

type Watcher = (call: PhoneLiveCall | null) => void;

interface OnAir {
  view: PhoneLiveCall;
  answer: ((yes: boolean) => void) | null;
}

export class PhoneCallsLive {
  readonly #clock: ClockPort;
  readonly #newId: () => string;
  readonly #onFailure: (error: unknown) => void;
  readonly #onAir = new Map<string, OnAir>();
  readonly #watchers = new Map<string, Set<Watcher>>();

  constructor(options: {
    readonly clock: ClockPort;
    readonly newId: () => string;
    readonly onFailure: (error: unknown) => void;
  }) {
    this.#onFailure = options.onFailure;
    this.#clock = options.clock;
    this.#newId = options.newId;
  }

  begin(callId: string, shop: string): PhoneLiveReporter {
    const onAir: OnAir = {
      view: {
        callId,
        shop,
        stage: "getting_ready",
        talkingSince: null,
        said: [],
        question: null,
      },
      answer: null,
    };
    this.#onAir.set(callId, onAir);
    const change = (changed: Partial<PhoneLiveCall>) => {
      onAir.view = Object.freeze({ ...onAir.view, ...changed });
      this.#tell(callId, onAir.view);
    };
    change({});
    return {
      onStage: (stage) =>
        change({
          stage,
          talkingSince: stage === "talking" ? this.#clock.now() : onAir.view.talkingSince,
        }),
      onSaid: (said) => change({ said }),
      owner: {
        watching: () => (this.#watchers.get(callId)?.size ?? 0) > 0,
        ask: (question, { mostMs, signal }) => {
          const answerBy = new Date(Date.parse(this.#clock.now()) + mostMs).toISOString();
          return new Promise((resolve, reject) => {
            const close = () => {
              onAir.answer = null;
              change({ question: null });
            };
            const tooLate = () => {
              close();
              reject(signal.reason);
            };
            signal.addEventListener("abort", tooLate, { once: true });
            onAir.answer = (yes) => {
              signal.removeEventListener("abort", tooLate);
              close();
              resolve(yes);
            };
            change({ question: { ...question, id: this.#newId(), answerBy } });
          });
        },
      },
      over: () => {
        this.#onAir.delete(callId);
        this.#tell(callId, null);
      },
    };
  }

  calls(): readonly PhoneLiveCall[] {
    return [...this.#onAir.values()].map(({ view }) => view);
  }

  watch(callId: string, watcher: Watcher): () => void {
    const watchers = this.#watchers.get(callId) ?? new Set();
    this.#watchers.set(callId, watchers.add(watcher));
    watcher(this.#onAir.get(callId)?.view ?? null);
    return () => {
      watchers.delete(watcher);
      if (watchers.size === 0 && this.#watchers.get(callId) === watchers)
        this.#watchers.delete(callId);
    };
  }

  answer(callId: string, questionId: string, yes: boolean): boolean {
    const onAir = this.#onAir.get(callId);
    if (!onAir?.answer || onAir.view.question?.id !== questionId) return false;
    onAir.answer(yes);
    return true;
  }

  #tell(callId: string, view: PhoneLiveCall | null): void {
    for (const watcher of [...(this.#watchers.get(callId) ?? [])])
      try {
        watcher(view);
      } catch (error) {
        this.#onFailure(error);
      }
  }
}
