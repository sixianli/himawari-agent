import type { PayloadProtectorPort, PayloadStorePort } from "../ports/observability.js";
import type { OwnerRuleScope } from "../ports/owner-rules.js";

export interface PhoneCallPaperStoreOptions {
  readonly scope: OwnerRuleScope;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly newId: () => string;
}

export class PhoneCallPaperStore {
  readonly #options: PhoneCallPaperStoreOptions;

  constructor(options: PhoneCallPaperStoreOptions) {
    this.#options = options;
  }

  async write(papers: object, now: string): Promise<string> {
    const { payloads, protector, scope, newId } = this.#options;
    const ref = `phone-call:${newId()}`;
    await payloads.put(
      await protector.protect({
        ...scope,
        ref,
        contentType: "application/json",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(JSON.stringify(papers)),
        createdAt: now,
      }),
    );
    return ref;
  }

  async read<Papers>(contentRef: string): Promise<Papers> {
    const { payloads, protector, scope } = this.#options;
    const payload = await payloads.get(contentRef as never);
    if (!payload) throw new Error("PHONE_CALL_PAPERS_MISSING");
    return JSON.parse(
      new TextDecoder().decode(await protector.unprotect({ ...scope, payload })),
    ) as Papers;
  }

  async forget(contentRef: string): Promise<void> {
    await this.#options.payloads.delete(contentRef as never);
  }
}
