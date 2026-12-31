import type { ProductConfiguration } from "@himawari-agent/application";
import type { ConnectedModelExpansion } from "./production-model-connections.js";

export interface ProductionModelCatalogOptions {
  readonly initial: ConnectedModelExpansion;
  readonly apply: (next: ConnectedModelExpansion) => Promise<void>;
  readonly onFailure: (error: unknown) => void;
}

const fingerprint = (expansion: ConnectedModelExpansion): string =>
  JSON.stringify([
    expansion.configuration.modelDescriptors,
    [...expansion.prices],
    [...expansion.automaticRefs],
    [...expansion.owners],
  ]);

export class ProductionModelCatalog {
  readonly configuration: ProductConfiguration;
  readonly #options: ProductionModelCatalogOptions;
  #current: ConnectedModelExpansion;
  #refresh: Promise<void> | undefined;

  constructor(options: ProductionModelCatalogOptions) {
    this.#options = options;
    this.#current = options.initial;
    const live = { ...options.initial.configuration };
    Object.defineProperty(live, "modelDescriptors", {
      enumerable: true,
      get: () => this.#current.configuration.modelDescriptors,
    });
    this.configuration = Object.freeze(live);
  }

  get current(): ConnectedModelExpansion {
    return this.#current;
  }

  refresh(): Promise<void> {
    this.#refresh ??= this.#rediscover().finally(() => {
      this.#refresh = undefined;
    });
    return this.#refresh;
  }

  async #rediscover(): Promise<void> {
    try {
      const next = await this.#current.rediscover();
      if (!next.listed || fingerprint(next) === fingerprint(this.#current)) return;
      await this.#options.apply(next);
      this.#current = next;
    } catch (error) {
      this.#options.onFailure(error);
    }
  }
}
