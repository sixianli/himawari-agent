import {
  ApplicationPortError,
  type ClockPort,
  type OwnerRuleScope,
  type PayloadProtectorPort,
  type PayloadRef,
  type PayloadStorePort,
  PORT_ERROR_CODES,
  type SoulStorePort,
  type SoulVersion,
  type SoulVersionSource,
} from "@himawari-agent/application";
import { maskForExport } from "./export-masking.js";
import { putPayloadOnce } from "./payload-once.js";
import { checkedSoulText, soulDigest } from "./soul-text.js";

export const soulProposalKey = (id: string) => `proposal:${id}`;

export interface SoulQuote {
  readonly text: string;
  readonly saidAt: string | null;
}

export interface SoulEvidence {
  readonly quotes: readonly SoulQuote[];
}

export interface CurrentSoul {
  readonly version: number;
  readonly text: string;
}

export class SoulContentError extends Error {
  constructor() {
    super("SOUL_CONTENT_UNAVAILABLE");
    this.name = "SoulContentError";
  }
}

export interface SoulSave {
  readonly expectedVersion: number;
  readonly text: string;
  readonly source: Exclude<SoulVersionSource, "factory">;
  readonly key: string;
  readonly runId?: string;
  readonly restoredFrom?: number;
  readonly evidence?: SoulEvidence;
}

export interface ProductionSoulBookOptions {
  readonly scope: OwnerRuleScope;
  readonly store: Pick<SoulStorePort, "versions" | "save">;
  readonly payloads: Pick<PayloadStorePort, "get" | "put">;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly factory: string;
}

function conflicted(error: unknown): boolean {
  return error instanceof ApplicationPortError && error.code === PORT_ERROR_CODES.CONFLICT;
}

export class ProductionSoulBook {
  readonly #options: ProductionSoulBookOptions;
  readonly #texts = new Map<string, string>();

  constructor(options: ProductionSoulBookOptions) {
    this.#options = options;
  }

  get scope(): OwnerRuleScope {
    return this.#options.scope;
  }

  async read(ref: string): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref as PayloadRef);
    if (!payload) return undefined;
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await this.#options.protector.unprotect({ ...this.scope, payload }),
    );
  }

  async write(ref: string, text: string): Promise<void> {
    await putPayloadOnce(this.#options.payloads, ref, () =>
      this.#options.protector.protect({
        ...this.scope,
        ref: ref as PayloadRef,
        contentType: "application/json",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(text),
        createdAt: this.#options.clock.now(),
      }),
    );
  }

  async versions(): Promise<readonly SoulVersion[]> {
    const stored = await this.#options.store.versions(this.scope);
    if (stored.length > 0) return stored;
    const factory = checkedSoulText(this.#options.factory);
    const contentRef = this.#ref("content", "factory", factory);
    await this.write(contentRef, factory);
    try {
      await this.#options.store.save({
        ...this.scope,
        expectedVersion: null,
        contentRef,
        digest: soulDigest(factory),
        source: "factory",
        evidenceRef: null,
        requestKey: "factory",
        runId: null,
        restoredFrom: null,
        now: this.#options.clock.now(),
      });
    } catch (error) {
      if (!conflicted(error)) throw error;
    }
    return this.#options.store.versions(this.scope);
  }

  #ref(kind: string, key: string, text: string): string {
    const { ownerId, agentId } = this.scope;
    return `soul-${kind}:${soulDigest(JSON.stringify([ownerId, agentId, key, text])).slice(0, 48)}`;
  }

  async text({ contentRef, digest }: Pick<SoulVersion, "contentRef" | "digest">): Promise<string> {
    const known = this.#texts.get(contentRef);
    if (known !== undefined) return known;
    const text = await this.read(contentRef);
    if (text === undefined || soulDigest(text) !== digest) throw new SoulContentError();
    this.#texts.set(contentRef, text);
    return text;
  }

  async evidence({ evidenceRef }: SoulVersion): Promise<SoulEvidence | undefined> {
    const stored = evidenceRef === null ? undefined : await this.read(evidenceRef);
    return stored === undefined ? undefined : (JSON.parse(stored) as SoulEvidence);
  }

  async current(): Promise<CurrentSoul> {
    const [latest] = await this.versions();
    if (!latest) throw new SoulContentError();
    return { version: latest.version, text: await this.text(latest) };
  }

  async version(wanted: number): Promise<SoulVersion | undefined> {
    return (await this.versions()).find(({ version }) => version === wanted);
  }

  async savedAs(key: string): Promise<SoulVersion | undefined> {
    return (await this.versions()).find(({ requestKey }) => requestKey === key);
  }

  async save(input: SoulSave): Promise<SoulVersion | undefined> {
    const text =
      input.source === "restored" ? input.text : checkedSoulText(maskForExport(input.text));
    const contentRef = this.#ref("content", input.key, text);
    await this.write(contentRef, text);
    const evidence = input.evidence ? JSON.stringify(input.evidence) : undefined;
    const evidenceRef = evidence === undefined ? null : this.#ref("evidence", input.key, evidence);
    if (evidenceRef !== null && evidence !== undefined) await this.write(evidenceRef, evidence);
    try {
      return await this.#options.store.save({
        ...this.scope,
        expectedVersion: input.expectedVersion,
        contentRef,
        digest: soulDigest(text),
        source: input.source,
        evidenceRef,
        requestKey: input.key,
        runId: input.runId ?? null,
        restoredFrom: input.restoredFrom ?? null,
        now: this.#options.clock.now(),
      });
    } catch (error) {
      if (conflicted(error)) return undefined;
      throw error;
    }
  }

  async restore(input: {
    readonly expectedVersion: number;
    readonly version: number;
    readonly key: string;
  }): Promise<SoulVersion | undefined> {
    const wanted = await this.version(input.version);
    if (!wanted) throw new SoulContentError();
    return this.save({
      expectedVersion: input.expectedVersion,
      text: await this.text(wanted),
      source: "restored",
      restoredFrom: input.version,
      key: input.key,
    });
  }
}
