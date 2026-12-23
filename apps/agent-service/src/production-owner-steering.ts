import {
  type AttachmentImage,
  type CallSpeechReader,
  classificationRank,
  type DataClassification,
  expandAttachmentTags,
  highestClassification,
  isModelVisible,
  ownerMessagesPrompt,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type RuntimeSteerNote,
  readOwnerMessageCallParts,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";

type FoldedOwnerMessage = Awaited<
  ReturnType<ThreadRepositoryPort["readFoldedOwnerMessages"]>
>[number];
type Scope = Parameters<ThreadRepositoryPort["readFoldedOwnerMessages"]>[0];

export interface ProductionOwnerSteeringOptions {
  readonly ownerId: Scope["ownerId"];
  readonly agentId: Scope["agentId"];
  readonly threads: CallSpeechReader;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: PayloadProtectorPort;
}

export class ProductionOwnerSteering {
  readonly #options: ProductionOwnerSteeringOptions;
  readonly #listeners = new Map<string, (note: RuntimeSteerNote) => boolean>();

  constructor(options: ProductionOwnerSteeringOptions) {
    this.#options = options;
  }

  subscribe(runId: string, listener: (note: RuntimeSteerNote) => boolean): () => void {
    this.#listeners.set(runId, listener);
    return () => {
      if (this.#listeners.get(runId) === listener) this.#listeners.delete(runId);
    };
  }

  listening(runId: string): boolean {
    return this.#listeners.has(runId);
  }

  steer(runId: string, note: RuntimeSteerNote): boolean {
    return this.#listeners.get(runId)?.(note) ?? false;
  }

  async deliver(runId: string, folded: readonly FoldedOwnerMessage[]): Promise<boolean> {
    const first = folded[0];
    const listener = this.#listeners.get(runId);
    if (!first || !listener) return false;
    const calls = await readOwnerMessageCallParts({
      reader: this.#options.threads,
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      messageIds: folded.map(({ messageId }) => messageId),
      readText: (ref) => this.#text(ref),
    });
    const parts = [];
    for (const message of folded)
      parts.push({
        id: message.messageId,
        text: await this.#text(message.contentRef),
        viaPhoneVoice: message.viaPhoneVoice === true,
        viaTalk: message.viaTalk === true,
        viaCall: message.viaCall === true,
        ...calls.get(message.messageId),
      });
    const images: AttachmentImage[] = [];
    const ceiling = highestClassification("private", [
      ...folded.map(({ dataClassification }) => dataClassification),
      ...[...calls.values()].flatMap(({ classifications }) => classifications),
    ]);
    const expanded = await expandAttachmentTags(
      ownerMessagesPrompt(parts),
      (ref, contentType) => this.#attachment(ref, contentType, ceiling),
      images,
    );
    return (
      this.#listeners.get(runId) === listener &&
      listener({
        ref: `owner-follow-up:${runId}:${first.position}`,
        modelContent: expanded.text,
        ...(images.length ? { images } : {}),
      })
    );
  }

  async #attachment(
    ref: string,
    contentType: string,
    ceiling: DataClassification,
  ): Promise<string | null> {
    const payload = await this.#options.payloads.get(ref as never);
    if (
      !payload ||
      payload.contentType !== contentType ||
      !isModelVisible(payload.dataClassification) ||
      classificationRank(payload.dataClassification) > classificationRank(ceiling)
    )
      return null;
    try {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(
        await this.#options.protector.unprotect({
          ownerId: this.#options.ownerId,
          agentId: this.#options.agentId,
          payload,
        }),
      );
      return text.trim().length === 0 ? null : text;
    } catch {
      return null;
    }
  }

  async #text(ref: string): Promise<string> {
    const payload = await this.#options.payloads.get(ref as never);
    if (!payload) throw new Error("OWNER_FOLLOW_UP_MESSAGE_MISSING");
    return new TextDecoder("utf-8", { fatal: false }).decode(
      await this.#options.protector.unprotect({
        ownerId: this.#options.ownerId,
        agentId: this.#options.agentId,
        payload,
      }),
    );
  }
}
