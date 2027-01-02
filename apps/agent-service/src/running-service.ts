import type { ServiceStart } from "@himawari-agent/application";

export class ServiceStoppingError extends Error {
  readonly code = "SERVICE_STOPPING";

  constructor() {
    super("SERVICE_STOPPING");
    this.name = "ServiceStoppingError";
  }
}

export class RunningService {
  readonly start: ServiceStart;
  #stopping = false;

  constructor(start: ServiceStart) {
    this.start = start;
  }

  isAccepting(): boolean {
    return !this.#stopping;
  }

  async assertActive(): Promise<void> {
    if (this.#stopping) throw new ServiceStoppingError();
  }

  stop(): void {
    this.#stopping = true;
  }
}
