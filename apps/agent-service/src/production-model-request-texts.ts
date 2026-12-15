import type {
  ClockPort,
  ModelRequestTextIndexPort,
  ModelRequestTextKeeperPort,
  PayloadProtectorPort,
  PayloadStorePort,
} from "@himawari-agent/application";

const DAY_MS = 86_400_000;
const SWEEP_BATCH = 500;

export interface ProductionModelRequestTextsOptions {
  readonly ownerId: Parameters<ModelRequestTextKeeperPort["keep"]>[0]["ownerId"];
  readonly agentId: Parameters<ModelRequestTextKeeperPort["keep"]>[0]["agentId"];
  readonly index: ModelRequestTextIndexPort;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly retentionDays: number;
}

export class ProductionModelRequestTexts implements ModelRequestTextKeeperPort {
  readonly #options: ProductionModelRequestTextsOptions;
  #writing: Promise<void> = Promise.resolve();

  constructor(options: ProductionModelRequestTextsOptions) {
    this.#options = options;
  }

  keep(input: Parameters<ModelRequestTextKeeperPort["keep"]>[0]): Promise<void> {
    const next = this.#writing.then(() => this.#keep(input));
    this.#writing = next.catch(() => undefined);
    return next;
  }

  async #keep(input: Parameters<ModelRequestTextKeeperPort["keep"]>[0]): Promise<void> {
    const scope = { ownerId: input.ownerId, agentId: input.agentId };
    const known = new Set(
      await this.#options.index.touch({
        ...scope,
        seenAt: input.seenAt,
        digests: input.texts.map(({ digest }) => digest),
      }),
    );
    const entries = [];
    for (const { digest, text } of input.texts) {
      if (known.has(digest)) continue;
      const ref = `model-request-text:${input.agentId}:${digest}`;
      if ((await this.#options.payloads.get(ref)) === undefined)
        await this.#options.payloads.put(
          await this.#options.protector.protect({
            ...scope,
            ref,
            dataClassification: "private",
            contentType: "text/plain",
            plaintext: new TextEncoder().encode(text),
            createdAt: input.seenAt,
          }),
        );
      entries.push({ digest, payloadRef: ref });
    }
    if (entries.length > 0)
      await this.#options.index.record({ ...scope, seenAt: input.seenAt, entries });
  }

  read(digest: string): Promise<string | null> {
    return modelRequestTextReader(this.#options)(digest);
  }

  async sweep(): Promise<number> {
    const scope = { ownerId: this.#options.ownerId, agentId: this.#options.agentId };
    const before = new Date(
      Date.parse(this.#options.clock.now()) - this.#options.retentionDays * DAY_MS,
    ).toISOString();
    let removed = 0;
    for (;;) {
      const expired = await this.#options.index.expired({ ...scope, before, limit: SWEEP_BATCH });
      if (expired.length === 0) return removed;
      await this.#options.index.forget({ ...scope, digests: expired.map(({ digest }) => digest) });
      for (const { payloadRef } of expired) await this.#options.payloads.delete(payloadRef);
      removed += expired.length;
      if (expired.length < SWEEP_BATCH) return removed;
    }
  }
}

export function modelRequestTextReader(
  options: Pick<
    ProductionModelRequestTextsOptions,
    "ownerId" | "agentId" | "index" | "payloads" | "protector"
  >,
): (digest: string) => Promise<string | null> {
  const scope = { ownerId: options.ownerId, agentId: options.agentId };
  return async (digest) => {
    const ref = await options.index.locate({ ...scope, digest });
    if (ref === null) return null;
    const payload = await options.payloads.get(ref);
    if (payload === undefined) return null;
    return new TextDecoder().decode(await options.protector.unprotect({ ...scope, payload }));
  };
}
