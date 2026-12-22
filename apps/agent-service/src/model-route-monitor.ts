import type {
  ModelInvocationIdentityPort,
  ModelRouteAlert,
  ModelRouteAlertPort,
  ModelRouteOutage,
  ModelRouteReading,
  ModelRouteScope,
} from "@himawari-agent/application";
import type { ModelRouteHealth } from "./model-route-probe.js";

export const MODEL_ROUTE_ALERT_AFTER_MS = 5 * 60_000;

export type ModelRouteAnnouncement =
  | {
      readonly state: "down";
      readonly since: string;
      readonly httpStatus: number | null;
      readonly quotaExceeded: boolean;
    }
  | { readonly state: "up"; readonly since: string; readonly recoveredAt: string };

export interface ModelRouteMonitorOptions {
  readonly scope: ModelRouteScope;
  readonly store: ModelRouteAlertPort;
  readonly observe: (health: ModelRouteHealth) => void;
  readonly announce?: (announcement: ModelRouteAnnouncement) => Promise<void>;
  readonly now: () => string;
  readonly onFailure: (error: unknown) => void;
  readonly setTimer?: (callback: () => void, delayMs: number) => { unref?: () => void };
  readonly clearTimer?: (timer: unknown) => void;
}

const healthy: ModelRouteHealth = Object.freeze({
  name: "model-provider",
  required: false,
  status: "healthy",
  reasonCode: null,
});

function refusalReasonCode({ httpStatus, quotaExceeded }: ModelRouteOutage): string {
  if (quotaExceeded) return "MODEL_SERVICE_QUOTA_EXCEEDED";
  return httpStatus === null ? "MODEL_SERVICE_REFUSED" : `MODEL_SERVICE_REFUSED_${httpStatus}`;
}

function rejectedHealth(outage: ModelRouteOutage, alert: ModelRouteAlert | null): ModelRouteHealth {
  return Object.freeze({
    name: "model-provider",
    required: false,
    status: "unavailable",
    reasonCode: refusalReasonCode(outage),
    since: outage.since,
    alertedAt: sameOutage(alert, outage.since) ? (alert?.notifiedAt ?? null) : null,
  });
}

function sameOutage(alert: ModelRouteAlert | null, since: string): boolean {
  return alert?.state === "down" && alert.since === since;
}

export class ModelRouteMonitor {
  readonly #options: ModelRouteMonitorOptions;
  #reading: ModelRouteReading | null = null;
  #alert: ModelRouteAlert | null = null;
  #probe: ModelRouteHealth | null = null;
  #chain: Promise<void> = Promise.resolve();
  #timer: unknown = null;
  #timerDue: number | null = null;
  #closed = false;
  readonly #readers = new Set<(outage: ModelRouteOutage | null) => void>();

  constructor(options: ModelRouteMonitorOptions) {
    this.#options = options;
  }

  watch(port: ModelInvocationIdentityPort): ModelInvocationIdentityPort {
    return Object.freeze<ModelInvocationIdentityPort>({
      begin: (input) => port.begin(input),
      markStarted: (input) => port.markStarted(input),
      releaseReserved: (input) => port.releaseReserved(input),
      markUnknown: (input) => port.markUnknown(input),
      read: (input) => port.read(input),
      settle: async (input) => {
        const identity = await port.settle(input);
        void this.refresh();
        return identity;
      },
      settleRejected: async (input) => {
        const identity = await port.settleRejected(input);
        void this.refresh();
        return identity;
      },
    });
  }

  subscribe(reader: (outage: ModelRouteOutage | null) => void): () => void {
    this.#readers.add(reader);
    if (this.#reading) reader(this.#reading.outage);
    return () => this.#readers.delete(reader);
  }

  probe(health: ModelRouteHealth): void {
    this.#probe = health;
    this.#publish();
  }

  refresh(): Promise<void> {
    const next = this.#chain.then(() => this.#refresh());
    this.#chain = next.catch((error: unknown) => this.#options.onFailure(error));
    return this.#chain;
  }

  close(): void {
    this.#closed = true;
    this.#cancelTimer();
  }

  async #refresh(): Promise<void> {
    if (this.#closed) return;
    const { store, scope } = this.#options;
    const reading = await store.read(scope);
    const alert = await store.alert(scope);
    this.#reading = reading;
    this.#alert = alert;
    this.#publish();
    const outage = reading.outage;
    for (const reader of this.#readers) {
      try {
        reader(outage);
      } catch (error) {
        this.#options.onFailure(error);
      }
    }
    if (outage) {
      if (sameOutage(alert, outage.since)) return this.#cancelTimer();
      const due = Date.parse(outage.since) + MODEL_ROUTE_ALERT_AFTER_MS;
      const now = Date.parse(this.#options.now());
      if (now < due) return this.#schedule(due, now);
      this.#cancelTimer();
      await this.#announce({
        state: "down",
        since: outage.since,
        httpStatus: outage.httpStatus,
        quotaExceeded: outage.quotaExceeded,
      });
      this.#alert = await store.recordAlert({
        ...scope,
        state: "down",
        since: outage.since,
        httpStatus: outage.httpStatus,
        notifiedAt: this.#options.now(),
      });
      this.#publish();
      return;
    }
    this.#cancelTimer();
    if (alert?.state !== "down" || reading.lastSuccessAt === null) return;
    await this.#announce({ state: "up", since: alert.since, recoveredAt: reading.lastSuccessAt });
    this.#alert = await store.recordAlert({
      ...scope,
      state: "up",
      since: alert.since,
      httpStatus: alert.httpStatus,
      notifiedAt: this.#options.now(),
    });
  }

  async #announce(announcement: ModelRouteAnnouncement): Promise<void> {
    try {
      await this.#options.announce?.(announcement);
    } catch (error) {
      this.#options.onFailure(error);
    }
  }

  #publish(): void {
    const current = this.#current();
    if (current) this.#options.observe(current);
  }

  #current(): ModelRouteHealth | null {
    const outage = this.#reading?.outage;
    if (outage) return rejectedHealth(outage, this.#alert);
    if (this.#probe && this.#probe.status !== "healthy") return this.#probe;
    return this.#reading?.lastSuccessAt || this.#probe ? healthy : null;
  }

  #schedule(due: number, now: number): void {
    if (this.#timerDue === due) return;
    this.#cancelTimer();
    const setTimer = this.#options.setTimer ?? ((callback, delay) => setTimeout(callback, delay));
    const timer = setTimer(() => {
      this.#timer = null;
      this.#timerDue = null;
      void this.refresh();
    }, due - now);
    timer.unref?.();
    this.#timer = timer;
    this.#timerDue = due;
  }

  #cancelTimer(): void {
    if (this.#timer === null) return;
    (this.#options.clearTimer ?? ((timer) => clearTimeout(timer as NodeJS.Timeout)))(this.#timer);
    this.#timer = null;
    this.#timerDue = null;
  }
}
