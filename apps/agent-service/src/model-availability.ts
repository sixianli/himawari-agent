import {
  MODEL_UNAVAILABLE_DETAIL_LIMIT,
  type ModelAvailabilityScope,
  type ModelAvailabilityStorePort,
  type ModelRefusalReason,
  type ModelUnavailability,
} from "@himawari-agent/application";
import { refusedWithoutReason } from "@himawari-agent/runtime-pi";

export interface ModelAvailabilityCatalogEntry {
  readonly ref: string;
  readonly provider: string | null;
}

export interface ModelAnswer {
  readonly modelRef: string;
  readonly status: number;
  readonly provider: string | null;
  readonly refusal: {
    readonly reason: ModelRefusalReason | null;
    readonly words: string;
  } | null;
  readonly smallestRequest?: true;
}

export type ModelProbe = (modelRef: string) => Promise<void>;

export interface ModelAvailabilityOptions {
  readonly scope: ModelAvailabilityScope;
  readonly store: ModelAvailabilityStorePort;
  readonly connection: string;
  readonly catalog: () => readonly ModelAvailabilityCatalogEntry[];
  readonly coveredByPlan: (provider: string) => boolean;
  readonly probe: ModelProbe;
  readonly now: () => string;
  readonly redact: (text: string) => string;
  readonly onChanged: () => void;
  readonly onFailure: (error: unknown) => void;
  readonly probeConcurrency?: number;
}

const ACCOUNT_REASONS: ReadonlySet<ModelRefusalReason> = new Set([
  "key_rejected",
  "quota_exceeded",
  "refused",
]);

function shortened(words: string): string {
  if (words.length <= MODEL_UNAVAILABLE_DETAIL_LIMIT) return words;
  const kept = words.slice(0, MODEL_UNAVAILABLE_DETAIL_LIMIT - 1);
  const lastSpace = kept.search(/\s\S*$/u);
  return `${(lastSpace > 0 ? kept.slice(0, lastSpace) : kept).trimEnd()}…`;
}

export class ModelAvailability {
  readonly #options: ModelAvailabilityOptions;
  readonly #known = new Map<string, ModelUnavailability>();
  readonly #providerRounds = new Map<string, Promise<void>>();
  readonly #probing = new Map<string, Promise<void>>();
  readonly #confirming = new Map<string, Promise<void>>();
  readonly #seen = new Set<string>();
  #chain: Promise<void> = Promise.resolve();
  #loaded: Promise<void> | undefined;
  #recheck: Promise<void> | undefined;

  constructor(options: ModelAvailabilityOptions) {
    this.#options = options;
  }

  load(): Promise<void> {
    this.#loaded ??= this.#options.store.list(this.#options.scope).then((rows) => {
      for (const row of rows) this.#known.set(row.modelRef, row);
    });
    return this.#loaded;
  }

  list(): readonly ModelUnavailability[] {
    return [...this.#known.values()].sort((left, right) =>
      left.modelRef.localeCompare(right.modelRef),
    );
  }

  unavailable(modelRef: string): ModelUnavailability | undefined {
    return this.#known.get(modelRef);
  }

  observe(answer: ModelAnswer): Promise<void> {
    const mayCheckProvider = !this.#probing.has(answer.modelRef);
    return this.#serialize(() => this.#apply(answer, mayCheckProvider));
  }

  async settled(modelRef: string): Promise<ModelUnavailability | undefined> {
    await this.#chain;
    await this.#confirming.get(modelRef);
    return this.#known.get(modelRef);
  }

  idle(): Promise<void> {
    return Promise.all([
      this.#chain,
      ...this.#providerRounds.values(),
      ...this.#probing.values(),
      ...this.#confirming.values(),
      this.#recheck,
    ]).then(() => undefined);
  }

  recheck(modelRefs?: readonly string[]): Promise<void> {
    if (modelRefs !== undefined) return this.#probeAll(modelRefs);
    this.#recheck ??= this.load()
      .then(() => this.#probeAll([...this.#known.keys()]))
      .finally(() => {
        this.#recheck = undefined;
      });
    return this.#recheck;
  }

  checkUnseen(): Promise<void> {
    const listed = this.#options
      .catalog()
      .flatMap(({ ref, provider }) =>
        provider === null || !this.#options.coveredByPlan(provider) ? [] : [ref],
      );
    const unseen = listed.filter((ref) => !this.#seen.has(ref));
    this.#seen.clear();
    for (const ref of listed) this.#seen.add(ref);
    return this.#probeAll(unseen);
  }

  #serialize(work: () => Promise<void>): Promise<void> {
    const next = this.#chain.then(() => this.load()).then(work);
    this.#chain = next.catch((error: unknown) => this.#options.onFailure(error));
    return this.#chain;
  }

  async #apply(answer: ModelAnswer, mayCheckProvider: boolean): Promise<void> {
    const { store, scope } = this.#options;
    if (answer.status >= 200 && answer.status < 300) {
      if (!this.#known.has(answer.modelRef)) return;
      await store.clear({ ...scope, modelRef: answer.modelRef });
      this.#known.delete(answer.modelRef);
      this.#options.onChanged();
      return;
    }
    if (answer.refusal === null) return;
    const unexplained = refusedWithoutReason(answer.status, answer.refusal);
    if (unexplained && answer.smallestRequest !== true) return this.#confirm(answer);
    const reason = unexplained ? "refused" : answer.refusal.reason;
    if (reason === null) return;
    const wasKnown = this.#known.has(answer.modelRef);
    const provider = this.#providerOf(answer);
    const recorded = await store.record({
      ...scope,
      modelRef: answer.modelRef,
      provider,
      reason,
      httpStatus: answer.status,
      detail: shortened(this.#options.redact(answer.refusal.words)),
      at: this.#options.now(),
    });
    this.#known.set(answer.modelRef, recorded);
    this.#options.onChanged();
    if (mayCheckProvider && !wasKnown && ACCOUNT_REASONS.has(reason))
      this.#checkProvider(provider, answer.modelRef);
  }

  #confirm({ modelRef, provider }: ModelAnswer): void {
    if (
      this.#known.has(modelRef) ||
      this.#confirming.has(modelRef) ||
      !this.#options.catalog().some(({ ref }) => ref === modelRef)
    )
      return;
    const confirmation = this.#probeOne(modelRef)
      .then(() => {
        const refused = this.#known.get(modelRef);
        if (refused !== undefined && ACCOUNT_REASONS.has(refused.reason))
          this.#checkProvider(provider?.trim() || refused.provider, modelRef);
      })
      .finally(() => this.#confirming.delete(modelRef));
    this.#confirming.set(modelRef, confirmation);
  }

  #providerOf(answer: ModelAnswer): string {
    const fromCatalog = this.#options
      .catalog()
      .find((entry) => entry.ref === answer.modelRef)?.provider;
    return answer.provider?.trim() || fromCatalog || this.#options.connection;
  }

  #checkProvider(provider: string, refusedRef: string): void {
    if (this.#providerRounds.has(provider) || !this.#options.coveredByPlan(provider)) return;
    const siblings = this.#options
      .catalog()
      .filter(
        (entry) =>
          entry.provider === provider && entry.ref !== refusedRef && !this.#known.has(entry.ref),
      )
      .map(({ ref }) => ref);
    if (siblings.length === 0) return;
    const round = this.#probeAll(siblings).finally(() => this.#providerRounds.delete(provider));
    this.#providerRounds.set(provider, round);
  }

  async #probeAll(modelRefs: readonly string[]): Promise<void> {
    const queue = [...new Set(modelRefs)];
    const workers = Array.from(
      { length: Math.min(queue.length, this.#options.probeConcurrency ?? 4) },
      async () => {
        for (let ref = queue.shift(); ref !== undefined; ref = queue.shift())
          await this.#probeOne(ref);
      },
    );
    await Promise.all(workers);
  }

  #probeOne(modelRef: string): Promise<void> {
    const running = this.#probing.get(modelRef);
    if (running) return running;
    const probe = (async () => {
      try {
        await this.#options.probe(modelRef);
        await this.#chain;
      } catch (error) {
        this.#options.onFailure(error);
      }
    })().finally(() => this.#probing.delete(modelRef));
    this.#probing.set(modelRef, probe);
    return probe;
  }
}
