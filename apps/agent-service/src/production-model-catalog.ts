import type { ProductConfiguration } from "@himawari-agent/application";
import type { MagpieModelExpansion } from "./production-magpie-models.js";

export interface ProductionModelCatalogOptions {
  readonly initial: MagpieModelExpansion;
  readonly apply: (next: MagpieModelExpansion) => Promise<void>;
  readonly onFailure: (error: unknown) => void;
}

const fingerprint = (expansion: MagpieModelExpansion): string =>
  JSON.stringify([
    expansion.configuration.modelDescriptors,
    [...expansion.prices],
    [...expansion.automaticRefs],
    [...expansion.owners],
  ]);

export class ProductionModelCatalog {
  readonly configuration: ProductConfiguration;
  readonly #options: ProductionModelCatalogOptions;
  #current: MagpieModelExpansion;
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

  get current(): MagpieModelExpansion {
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
