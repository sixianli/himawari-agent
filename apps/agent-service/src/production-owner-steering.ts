import {
  type AttachmentImage,
  type CallSpeechReader,
  type CarriedOwnerWord,
  classificationRank,
  type DataClassification,
  expandOwnerMessages,
  highestClassification,
  isModelVisible,
  type NamedSkillPort,
  ownerMessagesPrompt,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type QuotedMessage,
  type RuntimeSteerNote,
  type RuntimeStepEnd,
  readOwnerMessageCallParts,
  readQuotableMessage,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import { OWNER_WORDS_PASSED_ON, renderPrompt } from "@himawari-agent/prompt-catalog";

type FoldedOwnerMessage = Awaited<
  ReturnType<ThreadRepositoryPort["readFoldedOwnerMessages"]>
>[number];
type Scope = Parameters<ThreadRepositoryPort["readFoldedOwnerMessages"]>[0];
type ThreadId = Parameters<ThreadRepositoryPort["readCommittedMessagesByIds"]>[0]["threadId"];

export interface ProductionOwnerSteeringOptions {
  readonly ownerId: Scope["ownerId"];
  readonly agentId: Scope["agentId"];
  readonly threads: CallSpeechReader & Pick<ThreadRepositoryPort, "readCommittedMessagesByIds">;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: PayloadProtectorPort;
  readonly readCarried?: ThreadRepositoryPort["readCarriedOwnerWords"];
  readonly skills: NamedSkillPort;
}

export type FollowUpState = "waiting" | "taking" | "taken" | "refused" | "gone";

export interface FollowUpOffer {
  readonly state: FollowUpState;
  withdraw(): boolean;
}

interface OwnerFollowUp {
  readonly threadId: ThreadId;
  readonly runId: string;
  readonly folded: readonly FoldedOwnerMessage[];
}

interface Offered {
  state: FollowUpState;
  readonly threadId: ThreadId;
  readonly fold: () => Promise<readonly FoldedOwnerMessage[]>;
}

interface Follower {
  readonly offers: Offered[];
  answering: boolean;
  abandonTidying: (() => void) | null;
}

export class ProductionOwnerSteering {
  readonly #options: ProductionOwnerSteeringOptions;
  readonly #followers = new Map<string, Follower>();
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

  follow(runId: string): RuntimeStepEnd {
    const follower: Follower = { offers: [], answering: false, abandonTidying: null };
    this.#followers.set(runId, follower);
    return {
      answering: (now) => {
        follower.answering = now;
      },
      tidying: (abandon) => {
        follower.abandonTidying = abandon;
        if (follower.offers.length > 0) abandon?.();
      },
      take: async () => {
        const notes: RuntimeSteerNote[] = [];
        for (const offer of follower.offers.splice(0)) {
          offer.state = "taking";
          try {
            const note = await this.#note({
              threadId: offer.threadId,
              runId,
              folded: await offer.fold(),
            });
            offer.state = note ? "taken" : "refused";
            if (note) notes.push(note);
          } catch {
            offer.state = "refused";
          }
        }
        return notes;
      },
      close: () => {
        if (this.#followers.get(runId) === follower) this.#followers.delete(runId);
        for (const offer of follower.offers.splice(0)) offer.state = "gone";
      },
    };
  }

  finishingAnswer(runId: string): boolean {
    const follower = this.#followers.get(runId);
    return follower !== undefined && (follower.answering || follower.abandonTidying !== null);
  }

  offer(input: {
    readonly threadId: ThreadId;
    readonly runId: string;
    readonly fold: () => Promise<readonly FoldedOwnerMessage[]>;
  }): FollowUpOffer | undefined {
    const { threadId, runId, fold } = input;
    const follower = this.#followers.get(runId);
    if (!follower) return undefined;
    const offered: Offered = { state: "waiting", threadId, fold };
    follower.offers.push(offered);
    follower.abandonTidying?.();
    return {
      get state() {
        return offered.state;
      },
      withdraw: () => {
        const at = follower.offers.indexOf(offered);
        if (at < 0) return offered.state === "gone";
        follower.offers.splice(at, 1);
        return true;
      },
    };
  }

  listening(runId: string): boolean {
    return this.#listeners.has(runId);
  }

  steer(runId: string, note: RuntimeSteerNote): boolean {
    return this.#listeners.get(runId)?.(note) ?? false;
  }

  async carriedNotes(runId: string): Promise<readonly RuntimeSteerNote[]> {
    const { ownerId, agentId, readCarried } = this.#options;
    const words = (await readCarried?.({ ownerId, agentId, runId: runId as Scope["runId"] })) ?? [];
    return Promise.all(words.map((word) => this.#carriedNote(runId, word)));
  }

  async passOn(runId: string, words: readonly CarriedOwnerWord[]): Promise<boolean> {
    if (!this.listening(runId)) return false;
    const notes = await Promise.all(words.map((word) => this.#carriedNote(runId, word)));
    return notes.length > 0 && notes.every((note) => this.steer(runId, note));
  }

  async #carriedNote(runId: string, word: CarriedOwnerWord): Promise<RuntimeSteerNote> {
    const note = await this.#note({ threadId: word.threadId, runId, folded: [word] });
    return {
      ...note,
      ref: `owner-words-passed-on:${runId}:${word.messageId}`,
      modelContent: renderPrompt(OWNER_WORDS_PASSED_ON, { words: note?.modelContent ?? "" }),
    };
  }

  async deliver(input: OwnerFollowUp): Promise<boolean> {
    const listener = this.#listeners.get(input.runId);
    if (!listener) return false;
    const note = await this.#note(input);
    return note !== undefined && this.#listeners.get(input.runId) === listener && listener(note);
  }

  async #note({ threadId, runId, folded }: OwnerFollowUp): Promise<RuntimeSteerNote | undefined> {
    const first = folded[0];
    if (!first) return undefined;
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
        ...(message.chatApp ? { chatApp: message.chatApp } : {}),
        viaTalk: message.viaTalk === true,
        viaCall: message.viaCall === true,
        ...calls.get(message.messageId),
      });
    const images: AttachmentImage[] = [];
    const ceiling = highestClassification("private", [
      ...folded.map(({ dataClassification }) => dataClassification),
      ...[...calls.values()].flatMap(({ classifications }) => classifications),
    ]);
    const { text: modelContent } = await expandOwnerMessages(
      ownerMessagesPrompt(parts),
      {
        attachment: (ref, contentType) =>
          this.#visible(ref, (stored) => stored === contentType, ceiling),
        quoted: (messageId) => this.#quoted(threadId, messageId, ceiling),
        skill: (name) => this.#options.skills.readNamedSkill({ name, runId }),
      },
      images,
    );
    return {
      ref: `owner-follow-up:${runId}:${first.position}`,
      modelContent,
      ...(images.length ? { images } : {}),
    };
  }

  async #quoted(
    threadId: ThreadId,
    messageId: string,
    ceiling: DataClassification,
  ): Promise<QuotedMessage | undefined> {
    const { ownerId, agentId, threads } = this.#options;
    const original = await readQuotableMessage(threads, { ownerId, agentId, threadId, messageId });
    if (!original) return undefined;
    const text = await this.#visible(
      original.contentRef,
      (stored) => stored.startsWith("text/"),
      ceiling,
    );
    return text === null ? undefined : { role: original.role, text };
  }

  async #visible(
    ref: string,
    readable: (contentType: string) => boolean,
    ceiling: DataClassification,
  ): Promise<string | null> {
    const payload = await this.#options.payloads.get(ref as never);
    if (
      !payload ||
      !readable(payload.contentType) ||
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
