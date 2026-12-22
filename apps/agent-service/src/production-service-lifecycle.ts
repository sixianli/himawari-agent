export interface ProductionServiceResource {
  readonly name: string;
  settle?(): void | Promise<void>;
  stopAccepting?(): void | Promise<void>;
  drain?(): void | Promise<void>;
  close(): void | Promise<void>;
}

export class ProductionServiceLifecycle {
  readonly #resources: ProductionServiceResource[] = [];
  #shutdown: Promise<void> | undefined;
  #state: "starting" | "ready" | "settling" | "stopping" | "stopped" = "starting";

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
    const resources = [...this.#resources].reverse();
    for (const phase of ["settle", "stopAccepting", "drain", "close"] as const) {
      if (phase !== "settle") this.#state = "stopping";
      for (const resource of resources) {
        try {
          await resource[phase]?.();
        } catch (error) {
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
}
