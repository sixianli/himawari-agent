import type {
  ModelJobEvent,
  ModelJobEventScope,
  ModelJobEventStorePort,
} from "@himawari-agent/application";

export interface ModelJobLogOptions {
  readonly scope: ModelJobEventScope;
  readonly events: ModelJobEventStorePort;
  readonly now: () => string;
  readonly onFailure: (error: unknown) => void;
}

export class ModelJobLog {
  readonly #options: ModelJobLogOptions;
  readonly #events: ModelJobEvent[] = [];
  #loaded: Promise<void> | undefined;

  constructor(options: ModelJobLogOptions) {
    this.#options = options;
  }

  async lastAssignment(job: string): Promise<ModelJobEvent | undefined> {
    await this.#load();
    return this.#events.findLast((entry) => entry.job === job && entry.event === "assigned");
  }

  async rejectedAt(job: string): Promise<readonly string[]> {
    await this.#load();
    return this.#events
      .filter((entry) => entry.job === job && entry.event === "rejected")
      .map(({ occurredAt }) => occurredAt);
  }

  async append(entry: Omit<ModelJobEvent, "occurredAt">): Promise<void> {
    const event = Object.freeze({ ...entry, occurredAt: this.#options.now() });
    this.#events.push(event);
    try {
      await this.#options.events.append({ ...this.#options.scope, ...event });
    } catch (error) {
      this.#options.onFailure(error);
    }
  }

  #load(): Promise<void> {
    this.#loaded ??= this.#options.events
      .list(this.#options.scope)
      .then((events) => {
        this.#events.unshift(...events);
      })
      .catch((error: unknown) => {
        this.#loaded = undefined;
        throw error;
      });
    return this.#loaded;
  }
}
