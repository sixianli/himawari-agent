export interface ProductionServiceResource {
  readonly name: string;
  settle?(): void | Promise<void>;
  stopAccepting?(): void | Promise<void>;
  drain?(): void | Promise<void>;
  close(): void | Promise<void>;
}

const STOP_PHASES = ["settle", "stopAccepting", "drain", "close"] as const;
export const SERVICE_STOP_LIMIT_MS = 20_000;
const STEP_AFTER_LIMIT_MS = 200;

export interface StuckStopStep {
  readonly resource: string;
  readonly phase: (typeof STOP_PHASES)[number];
  readonly waitedMs: number;
}

export interface FailedStopStep {
  readonly resource: string;
  readonly phase: StuckStopStep["phase"];
  readonly error: unknown;
}

export interface ProductionServiceLifecycleOptions {
  readonly order?: readonly string[];
  readonly stopLimitMs?: number;
  readonly onStuck?: (step: StuckStopStep) => void;
  readonly onFailed?: (step: FailedStopStep) => void;
}

const STUCK = Symbol("stuck");

export class ProductionServiceLifecycle {
  readonly #options: ProductionServiceLifecycleOptions;
  readonly #resources: ProductionServiceResource[] = [];
  #shutdown: Promise<void> | undefined;
  #state: "starting" | "ready" | "settling" | "stopping" | "stopped" = "starting";

  constructor(options: ProductionServiceLifecycleOptions = {}) {
    this.#options = options;
  }

  get state() {
    return this.#state;
  }

  get serving() {
    return this.#state === "ready" || this.#state === "settling";
  }

  register(resource: ProductionServiceResource): void {
    if (this.#state !== "starting") throw new Error("SERVICE_LIFECYCLE_REGISTRATION_CLOSED");
    if (this.#resources.some(({ name }) => name === resource.name))
      throw new Error("SERVICE_LIFECYCLE_DUPLICATE_RESOURCE");
    if (this.#options.order && !this.#options.order.includes(resource.name))
      throw new Error(`SERVICE_LIFECYCLE_RESOURCE_NOT_ORDERED:${resource.name}`);
    this.#resources.push(resource);
  }

  ready(): void {
    if (this.#state !== "starting") throw new Error("SERVICE_LIFECYCLE_NOT_STARTING");
    this.#state = "ready";
  }

  shutdown(): Promise<void> {
    if (this.#shutdown) return this.#shutdown;
    this.#state = this.#state === "ready" ? "settling" : "stopping";
    this.#shutdown = Promise.resolve().then(() => this.#stop());
    return this.#shutdown;
  }

  async #stop(): Promise<void> {
    const failures: unknown[] = [];
    const order = this.#options.order ?? this.#resources.map(({ name }) => name);
    const resources = this.#resources.toSorted(
      (one, other) => order.indexOf(other.name) - order.indexOf(one.name),
    );
    let deadline = Number.POSITIVE_INFINITY;
    for (const phase of STOP_PHASES) {
      if (phase === "stopAccepting") {
        this.#state = "stopping";
        deadline = performance.now() + (this.#options.stopLimitMs ?? SERVICE_STOP_LIMIT_MS);
      }
      for (const resource of resources) {
        try {
          await this.#step(resource, phase, deadline);
        } catch (error) {
          this.#options.onFailed?.({ resource: resource.name, phase, error });
          failures.push(
            new Error(`SERVICE_RESOURCE_${phase.toUpperCase()}_FAILED:${resource.name}`, {
              cause: error,
            }),
          );
        }
      }
    }
    this.#state = "stopped";
    if (failures.length) throw new AggregateError(failures, "SERVICE_SHUTDOWN_FAILED");
  }

  async #step(
    resource: ProductionServiceResource,
    phase: StuckStopStep["phase"],
    deadline: number,
  ): Promise<void> {
    const step = resource[phase]?.();
    if (!step || deadline === Number.POSITIVE_INFINITY) return step;
    const startedAt = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      step,
      new Promise<typeof STUCK>((resolve) => {
        timer = setTimeout(
          () => resolve(STUCK),
          Math.max(deadline - startedAt, STEP_AFTER_LIMIT_MS),
        );
      }),
    ]).finally(() => clearTimeout(timer));
    if (outcome !== STUCK) return;
    this.#options.onStuck?.({
      resource: resource.name,
      phase,
      waitedMs: Math.round(performance.now() - startedAt),
    });
    throw new Error("SERVICE_STOP_STEP_STUCK");
  }
}
