import type {
  PhoneCallControls,
  PhoneCallSounds,
  PhoneOwnerOnLine,
  PhoneOwnerPort,
  PhoneOwnerQuestion,
  PhoneTurn,
} from "../ports/phone-call.js";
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
  readonly ownerOnLine: PhoneOwnerOnLine;
}

export interface PhoneLiveReporter {
  readonly onStage: (stage: PhoneCallStage) => void;
  readonly onSaid: (saidSoFar: readonly PhoneTurn[]) => void;
  readonly onControls: (controls: PhoneCallControls) => void;
  readonly onOwnerOnLine: (now: PhoneOwnerOnLine) => void;
  readonly sounds: PhoneCallSounds;
  readonly owner: PhoneOwnerPort;
  over(): void;
}

export interface PhoneCallWatcher extends PhoneCallSounds {
  changed(call: PhoneLiveCall | null): void;
}

export interface PhoneCallScreen {
  listen(on: boolean): void;
  write(note: string): void;
  takeOver(on: boolean): void;
  ownerSound(pcm: Uint8Array): void;
  close(): void;
}

interface Watching {
  readonly watcher: PhoneCallWatcher;
  listening: boolean;
}

interface OnAir {
  view: PhoneLiveCall;
  answer: ((yes: boolean) => void) | null;
  controls: PhoneCallControls | null;
  speaker: Watching | null;
}

export class PhoneCallsLive {
  readonly #clock: ClockPort;
  readonly #newId: () => string;
  readonly #onFailure: (error: unknown) => void;
  readonly #everyone: Set<(callId: string, call: PhoneLiveCall | null) => void> = new Set();
  readonly #onAir = new Map<string, OnAir>();
  readonly #watchers = new Map<string, Set<Watching>>();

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
        ownerOnLine: "no",
      },
      answer: null,
      controls: null,
      speaker: null,
    };
    this.#onAir.set(callId, onAir);
    const change = (changed: Partial<PhoneLiveCall>) => {
      if (this.#onAir.get(callId) !== onAir) return;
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
      onControls: (controls) => {
        onAir.controls = controls;
      },
      onOwnerOnLine: (ownerOnLine) => change({ ownerOnLine }),
      sounds: {
        sound: (from, pcm) =>
          this.#each(callId, (one) => one.listening && one.watcher.sound(from, pcm)),
        hush: () => this.#each(callId, (one) => one.listening && one.watcher.hush()),
      },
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

  follow(changed: (callId: string, call: PhoneLiveCall | null) => void): void {
    this.#everyone.add(changed);
  }

  calls(): readonly PhoneLiveCall[] {
    return [...this.#onAir.values()].map(({ view }) => view);
  }

  watch(callId: string, watcher: PhoneCallWatcher): PhoneCallScreen {
    const watching: Watching = { watcher, listening: false };
    const watchers = this.#watchers.get(callId) ?? new Set();
    this.#watchers.set(callId, watchers.add(watching));
    watcher.changed(this.#onAir.get(callId)?.view ?? null);
    const handBack = () => {
      const onAir = this.#onAir.get(callId);
      if (onAir?.speaker !== watching) return;
      onAir.speaker = null;
      onAir.controls?.handBack();
    };
    return {
      listen: (on) => {
        watching.listening = on;
      },
      write: (note) => this.#onAir.get(callId)?.controls?.write(note),
      takeOver: (on) => {
        if (!on) {
          handBack();
          return;
        }
        const onAir = this.#onAir.get(callId);
        if (!onAir?.controls || onAir.speaker) return;
        onAir.speaker = watching;
        onAir.controls.takeOver();
      },
      ownerSound: (pcm) => {
        const onAir = this.#onAir.get(callId);
        if (onAir?.speaker === watching) onAir.controls?.ownerSound(pcm);
      },
      close: () => {
        handBack();
        watchers.delete(watching);
        if (watchers.size === 0 && this.#watchers.get(callId) === watchers)
          this.#watchers.delete(callId);
      },
    };
  }

  answer(callId: string, questionId: string, yes: boolean): boolean {
    const onAir = this.#onAir.get(callId);
    if (!onAir?.answer || onAir.view.question?.id !== questionId) return false;
    onAir.answer(yes);
    return true;
  }

  #tell(callId: string, view: PhoneLiveCall | null): void {
    this.#each(callId, ({ watcher }) => watcher.changed(view));
    for (const changed of this.#everyone)
      try {
        changed(callId, view);
      } catch (error) {
        this.#onFailure(error);
      }
  }

  #each(callId: string, tell: (one: Watching) => unknown): void {
    for (const one of [...(this.#watchers.get(callId) ?? [])])
      try {
        tell(one);
      } catch (error) {
        this.#onFailure(error);
      }
  }
}
