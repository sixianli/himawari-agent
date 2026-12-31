import {
  type ClockPort,
  MEMORY_CHANGE_BATCH_MAX_ATTEMPTS,
  type MemoryChangeBatchStorePort,
} from "@himawari-agent/application";
import type {
  MemoryBackgroundRetry,
  MemoryBackgroundSettings,
  MemoryBackgroundState,
  MemoryBackgroundWork,
  MemoryWorkName,
  MemoryWorkScope,
} from "./production-memory-background.js";

export const MEMORY_BACKGROUND_DEPENDENCY = "memory-background" as const;

const DAY_MS = 24 * 3_600_000;

export type MemoryBackgroundHealthState =
  | "normal"
  | "paused"
  | "backlog"
  | "retrying"
  | "gave_up"
  | "not_running";

export const MEMORY_BACKGROUND_REASONS = Object.freeze({
  backlog: "MEMORY_BACKGROUND_BACKLOG",
  retrying: "MEMORY_BACKGROUND_RETRYING",
  gave_up: "MEMORY_BACKGROUND_GAVE_UP",
  not_running: "MEMORY_BACKGROUND_NOT_RUNNING",
} as const);

export interface MemoryBackgroundQueueLine {
  readonly name: Exclude<MemoryWorkName, "memory-dream">;
  readonly count: number;
  readonly oldestAt: string | null;
  readonly more: boolean;
  readonly late: boolean;
}

export interface MemoryBackgroundDreamLine {
  readonly state: "off" | "waiting" | "due";
  readonly dueSince: string | null;
  readonly lastCompletedAt: string | null;
  readonly ownerMessagesSince: number;
  readonly ownerMessagesNeeded: number;
  readonly late: boolean;
}

export interface MemoryBackgroundDetail {
  readonly state: MemoryBackgroundHealthState;
  readonly since: string | null;
  readonly alertedAt: string | null;
  readonly checkEveryMs: number;
  readonly lateAfterMs: number;
  readonly lastPassAt: string | null;
  readonly nextPassAt: string | null;
  readonly working: MemoryWorkName | null;
  readonly workingSince: string | null;
  readonly queue: readonly MemoryBackgroundQueueLine[];
  readonly dream: MemoryBackgroundDreamLine | null;
  readonly retries: readonly MemoryBackgroundRetry[];
  readonly completedLastDay: number;
  readonly gaveUpLastDay: number;
  readonly gaveUpAfterAttempts: number;
  readonly checkedAt: string;
}

export interface MemoryBackgroundHealth {
  readonly name: typeof MEMORY_BACKGROUND_DEPENDENCY;
  readonly required: false;
  readonly status: "healthy" | "degraded" | "unavailable";
  readonly reasonCode: string | null;
  readonly since?: string | null;
  readonly alertedAt?: string | null;
}

export type MemoryBackgroundAnnouncement =
  | { readonly state: "down"; readonly since: string }
  | { readonly state: "up"; readonly since: string; readonly recoveredAt: string };

export interface MemoryBackgroundMonitorOptions {
  readonly background: {
    state(): MemoryBackgroundState;
    readonly work: readonly MemoryBackgroundWork[];
  };
  readonly scope: MemoryWorkScope;
  readonly store: Pick<MemoryChangeBatchStorePort, "outcomesSince">;
  readonly settings: () => MemoryBackgroundSettings;
  readonly clock: ClockPort;
  readonly paused: () => Promise<boolean>;
  readonly bootedAt: string;
  readonly observe: (health: MemoryBackgroundHealth) => void;
  readonly announce?: (announcement: MemoryBackgroundAnnouncement) => Promise<void>;
  readonly onFailure: (error: unknown) => void;
  readonly setTimer?: (run: () => void, ms: number) => { cancel(): void };
}

function systemTimer(run: () => void, ms: number): { cancel(): void } {
  const handle = setTimeout(run, ms);
  handle.unref?.();
  return { cancel: () => clearTimeout(handle) };
}

function at(ms: number): string {
  return new Date(ms).toISOString();
}

function lateSince(oldestAt: string | null, now: number, lateAfterMs: number): boolean {
  return oldestAt !== null && now - Date.parse(oldestAt) > lateAfterMs;
}

export function memoryBackgroundRunning(
  state: MemoryBackgroundState,
  bootedAt: string,
  now: number,
  lateAfterMs: number,
): { readonly running: boolean; readonly lastActivity: string } {
  if (state.passStartedAt) return { running: true, lastActivity: state.passStartedAt };
  const lastActivity = state.lastPassAt ?? state.startedAt ?? bootedAt;
  return {
    running: !state.stopping && now - Date.parse(lastActivity) <= lateAfterMs,
    lastActivity,
  };
}

export class MemoryBackgroundMonitor {
  readonly #options: MemoryBackgroundMonitorOptions;
  #latest: MemoryBackgroundDetail | null = null;
  #inFlight: Promise<MemoryBackgroundDetail | null> | undefined;
  #outage: { since: string; alertedAt: string | null } | null = null;
  #closed = false;
  #timer: { cancel(): void } | undefined;
  #started = false;

  constructor(options: MemoryBackgroundMonitorOptions) {
    this.#options = options;
  }

  latest(): MemoryBackgroundDetail | null {
    return this.#latest;
  }

  start(): void {
    if (this.#closed || this.#started) return;
    this.#started = true;
    const tick = () => {
      if (this.#closed) return;
      void this.refresh().finally(() => {
        if (this.#closed) return;
        this.#timer = (this.#options.setTimer ?? systemTimer)(
          tick,
          this.#options.settings().checkEveryMs,
        );
      });
    };
    tick();
  }

  close(): void {
    this.#closed = true;
    this.#timer?.cancel();
    this.#timer = undefined;
  }

  refresh(): Promise<MemoryBackgroundDetail | null> {
    this.#inFlight ??= this.#refresh()
      .catch((error: unknown) => {
        this.#options.onFailure(error);
        return this.#latest;
      })
      .finally(() => {
        this.#inFlight = undefined;
      });
    return this.#inFlight;
  }

  async #refresh(): Promise<MemoryBackgroundDetail | null> {
    if (this.#closed) return this.#latest;
    const { background, scope, store, clock } = this.#options;
    const settings = this.#options.settings();
    const lateAfterMs = settings.checkEveryMs * settings.lateAfterChecks;
    const state = background.state();
    const [paused, outcomes, backlogs] = await Promise.all([
      this.#options.paused(),
      store.outcomesSince({ ...scope, since: at(Date.parse(clock.now()) - DAY_MS) }),
      Promise.all(
        background.work.map(async (work) => ({
          name: work.name,
          backlog: await work.backlog(scope),
        })),
      ),
    ]);
    const now = Date.parse(clock.now());
    const queue: MemoryBackgroundQueueLine[] = [];
    let dream: MemoryBackgroundDreamLine | null = null;
    for (const { name, backlog } of backlogs) {
      if (backlog.kind === "dream") {
        dream = Object.freeze({
          state: backlog.state,
          dueSince: backlog.dueSince,
          lastCompletedAt: outcomes.lastCompletedAt.dream ?? null,
          ownerMessagesSince: backlog.ownerMessagesSince,
          ownerMessagesNeeded: backlog.ownerMessagesNeeded,
          late:
            !paused &&
            !state.held.includes(name) &&
            backlog.state === "due" &&
            lateSince(backlog.dueSince, now, lateAfterMs),
        });
      } else if (name !== "memory-dream") {
        queue.push(
          Object.freeze({
            name,
            count: backlog.count,
            oldestAt: backlog.oldestAt,
            more: backlog.more,
            late:
              !paused &&
              !state.held.includes(name) &&
              backlog.count > 0 &&
              lateSince(backlog.oldestAt, now, lateAfterMs),
          }),
        );
      }
    }
    const { running, lastActivity } = memoryBackgroundRunning(
      state,
      this.#options.bootedAt,
      now,
      lateAfterMs,
    );
    const retries = state.retries;
    const healthState: MemoryBackgroundHealthState = !running
      ? "not_running"
      : paused
        ? "paused"
        : retries.length > 0
          ? "retrying"
          : queue.some(({ late }) => late) || dream?.late
            ? "backlog"
            : outcomes.gaveUp > 0
              ? "gave_up"
              : "normal";
    const since = this.#since(healthState, { lastActivity, retries, queue, dream });
    if (!state.stopping && !this.#closed) await this.#alert(healthState, since, at(now));
    const detail: MemoryBackgroundDetail = Object.freeze({
      state: healthState,
      since,
      alertedAt: healthState === "not_running" ? (this.#outage?.alertedAt ?? null) : null,
      checkEveryMs: settings.checkEveryMs,
      lateAfterMs,
      lastPassAt: state.lastPassAt,
      nextPassAt: running ? state.nextPassAt : null,
      working: state.working,
      workingSince: state.passStartedAt,
      queue: Object.freeze(queue),
      dream,
      retries,
      completedLastDay: outcomes.completed,
      gaveUpLastDay: outcomes.gaveUp,
      gaveUpAfterAttempts: MEMORY_CHANGE_BATCH_MAX_ATTEMPTS,
      checkedAt: at(now),
    });
    this.#latest = detail;
    this.#options.observe(
      Object.freeze({
        name: MEMORY_BACKGROUND_DEPENDENCY,
        required: false,
        status:
          healthState === "not_running"
            ? "unavailable"
            : healthState === "normal" || healthState === "paused"
              ? "healthy"
              : "degraded",
        reasonCode:
          healthState === "normal" || healthState === "paused"
            ? null
            : MEMORY_BACKGROUND_REASONS[healthState],
        since,
        alertedAt: detail.alertedAt,
      }),
    );
    return detail;
  }

  #since(
    state: MemoryBackgroundHealthState,
    input: {
      readonly lastActivity: string;
      readonly retries: readonly MemoryBackgroundRetry[];
      readonly queue: readonly MemoryBackgroundQueueLine[];
      readonly dream: MemoryBackgroundDreamLine | null;
    },
  ): string | null {
    const earliest = (values: readonly (string | null)[]) =>
      values.filter((value): value is string => value !== null).sort()[0] ?? null;
    switch (state) {
      case "not_running":
        return input.lastActivity;
      case "retrying":
        return earliest(input.retries.map(({ failedAt }) => failedAt));
      case "backlog":
        return earliest([
          ...input.queue.filter(({ late }) => late).map(({ oldestAt }) => oldestAt),
          input.dream?.late ? input.dream.dueSince : null,
        ]);
      default:
        return null;
    }
  }

  async #alert(state: MemoryBackgroundHealthState, since: string | null, now: string) {
    const announce = this.#options.announce;
    if (state === "not_running" && since !== null) {
      if (this.#outage?.since !== since) this.#outage = { since, alertedAt: null };
      if (this.#outage.alertedAt === null && announce) {
        await announce({ state: "down", since });
        this.#outage.alertedAt = now;
      }
      return;
    }
    const outage = this.#outage;
    this.#outage = null;
    if (outage?.alertedAt && announce)
      await announce({ state: "up", since: outage.since, recoveredAt: now });
  }
}
