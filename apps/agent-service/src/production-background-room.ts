export interface RunAtWork {
  readonly ownerId: string;
  readonly runId: string;
  readonly threadId: string | null;
}

export type BackgroundRoomShortage = "memory" | "model" | "computers_unavailable";

export interface BackgroundRoomNotice {
  readonly reason: BackgroundRoomShortage | null;
  readonly waiting: number;
  readonly background: number;
  readonly atWork: number;
  readonly starting: number;
}

export interface RunRoom {
  entered(run: RunAtWork): void;
  left(run: RunAtWork): void;
  more(input: { readonly background: number; readonly waiting: number }): number;
  shortage(): BackgroundRoomShortage | null;
}

export interface ModelAnswer {
  readonly status: number;
  readonly retryAfter: string | null;
  readonly refusal: { readonly reason: string | null } | null;
}

export interface BackgroundRoomOptions {
  readonly nowMs: () => number;
  readonly peakWindowMs: number;
  readonly roomForMore?: (runs: readonly RunAtWork[]) => Promise<number>;
  readonly onChanged?: () => void;
  readonly onNotice?: (notice: BackgroundRoomNotice) => void;
  readonly onFailure?: (error: unknown) => void;
}

interface MachineReading {
  readonly more: number | null;
  readonly atWork: number;
  readonly validUntilMs: number;
}

const READING_VALID_MS = 5_000;
const KEPT_FOR_MAIN_CONVERSATION = 1;
const TOO_MANY_REQUESTS = 429;
const PROVIDER_OVERLOADED = 529;

export function retryAfterMs(value: string | null, nowMs: number): number {
  if (value === null) return 0;
  const milliseconds = /^(\d+(?:\.\d+)?)ms$/.exec(value)?.[1];
  if (milliseconds !== undefined) return Number(milliseconds);
  if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - nowMs) : 0;
}

export class BackgroundRoom implements RunRoom {
  readonly #options: BackgroundRoomOptions;
  readonly #atWork = new Map<string, RunAtWork>();
  #levels: { readonly atMs: number; readonly count: number }[] = [];
  #reading: MachineReading | undefined;
  #asking = false;
  #modelLimit = Number.POSITIVE_INFINITY;
  #modelClosedUntilMs = 0;
  #reported: BackgroundRoomShortage | null = null;

  constructor(options: BackgroundRoomOptions) {
    this.#options = options;
  }

  entered(run: RunAtWork): void {
    this.#atWork.set(run.runId, run);
    this.#recordLevel();
  }

  left(run: RunAtWork): void {
    this.#atWork.delete(run.runId);
    this.#recordLevel();
  }

  mostAtOnce(): number {
    this.#forgetOldLevels();
    return this.#levels.reduce((most, { count }) => Math.max(most, count), this.#atWork.size);
  }

  modelAnswered(answer: ModelAnswer): void {
    if (answer.status >= 200 && answer.status < 300) this.#modelAccepted();
    else if (!answer.refusal?.reason) this.#modelRejected(answer);
  }

  #modelAccepted(): void {
    if (Number.isFinite(this.#modelLimit) && this.#atWork.size * 2 >= this.#modelLimit)
      this.#modelLimit += 1 / this.#modelLimit;
  }

  #modelRejected(rejection: ModelAnswer): void {
    if (rejection.status !== TOO_MANY_REQUESTS && rejection.status !== PROVIDER_OVERLOADED) return;
    const nowMs = this.#options.nowMs();
    this.#modelLimit = Math.max(1, Math.min(this.#modelLimit, Math.floor(this.#atWork.size / 2)));
    this.#modelClosedUntilMs = Math.max(
      this.#modelClosedUntilMs,
      nowMs + retryAfterMs(rejection.retryAfter, nowMs),
    );
  }

  more(input: { readonly background: number; readonly waiting: number }): number {
    if (input.waiting === 0) {
      this.#report(null, input, 0);
      return 0;
    }
    const first = input.background === 0 ? 1 : 0;
    const model = this.#modelRoom();
    if (first >= input.waiting) {
      this.#report(null, input, first);
      return first;
    }
    const machine = this.#machineRoom();
    if (machine === "asking") return first;
    const more = Math.max(first, Math.min(model, machine ?? 0));
    this.#report(
      more >= input.waiting
        ? null
        : machine === null
          ? "computers_unavailable"
          : model < machine
            ? "model"
            : "memory",
      input,
      more,
    );
    return more;
  }

  shortage(): BackgroundRoomShortage | null {
    return this.#reported;
  }

  #modelRoom(): number {
    if (this.#options.nowMs() < this.#modelClosedUntilMs) return 0;
    return Math.max(
      0,
      Math.floor(this.#modelLimit) - this.#atWork.size - KEPT_FOR_MAIN_CONVERSATION,
    );
  }

  #machineRoom(): number | null | "asking" {
    if (!this.#options.roomForMore) return Number.POSITIVE_INFINITY;
    const reading = this.#reading;
    const atWork = this.#atWork.size;
    if (
      reading === undefined ||
      this.#options.nowMs() >= reading.validUntilMs ||
      atWork < reading.atWork
    ) {
      this.#ask(this.#options.roomForMore);
      return "asking";
    }
    if (reading.more === null) return null;
    return Math.max(0, reading.more - (atWork - reading.atWork) - KEPT_FOR_MAIN_CONVERSATION);
  }

  #ask(roomForMore: (runs: readonly RunAtWork[]) => Promise<number>): void {
    if (this.#asking) return;
    this.#asking = true;
    const runs = [...this.#atWork.values()];
    const settle = (more: number | null) => {
      this.#asking = false;
      this.#reading = {
        more,
        atWork: runs.length,
        validUntilMs: this.#options.nowMs() + READING_VALID_MS,
      };
      this.#options.onChanged?.();
    };
    roomForMore(runs).then(settle, (error: unknown) => {
      if (this.#reading?.more !== null) this.#options.onFailure?.(error);
      settle(null);
    });
  }

  #report(
    reason: BackgroundRoomShortage | null,
    { waiting, background }: { readonly waiting: number; readonly background: number },
    starting: number,
  ): void {
    if (reason === this.#reported) return;
    this.#reported = reason;
    this.#options.onNotice?.({ reason, waiting, background, atWork: this.#atWork.size, starting });
  }

  #recordLevel(): void {
    this.#levels.push({ atMs: this.#options.nowMs(), count: this.#atWork.size });
    this.#forgetOldLevels();
  }

  #forgetOldLevels(): void {
    const oldest = this.#options.nowMs() - this.#options.peakWindowMs;
    const kept = this.#levels.findLastIndex(({ atMs }) => atMs <= oldest);
    if (kept > 0) this.#levels = this.#levels.slice(kept);
  }
}
