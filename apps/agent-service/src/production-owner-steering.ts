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
import {
  OWNER_WORDS_CUT_IN,
  OWNER_WORDS_PASSED_ON,
  OWNER_WORDS_TAKEN_BACK,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";

type FoldedOwnerMessage = Awaited<
  ReturnType<ThreadRepositoryPort["readFoldedOwnerMessages"]>
>[number];
type Scope = Parameters<ThreadRepositoryPort["readFoldedOwnerMessages"]>[0];
type MessageId = FoldedOwnerMessage["messageId"];
type ThreadId = Parameters<ThreadRepositoryPort["readCommittedMessagesByIds"]>[0]["threadId"];

export interface ProductionOwnerSteeringOptions {
  readonly ownerId: Scope["ownerId"];
  readonly agentId: Scope["agentId"];
  readonly threads: CallSpeechReader & Pick<ThreadRepositoryPort, "readCommittedMessagesByIds">;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: PayloadProtectorPort;
  readonly readCarried?: ThreadRepositoryPort["readCarriedOwnerWords"];
  readonly hearing?: OwnerWordsHearing;
  readonly skills: NamedSkillPort;
}

export interface OwnerWordsHearing {
  readonly receipts: Pick<
    ThreadRepositoryPort,
    "markOwnerWords" | "unheardOwnerWords" | "readTakenBackOwnerWords"
  >;
  readonly withinMs: number;
  readonly now: () => string;
  readonly onLate: (late: { readonly runId: string; readonly waitedMs: number }) => void;
  readonly onFailure: (error: unknown) => void;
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
  readonly cutsIn?: boolean;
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
  readonly #saying = new Map<string, Map<string, readonly MessageId[]>>();

  constructor(options: ProductionOwnerSteeringOptions) {
    this.#options = options;
  }

  subscribe(runId: string, listener: (note: RuntimeSteerNote) => boolean): () => void {
    this.#listeners.set(runId, listener);
    return () => {
      if (this.#listeners.get(runId) !== listener) return;
      this.#listeners.delete(runId);
      this.#saying.delete(runId);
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
    const { ownerId, agentId, readCarried, hearing } = this.#options;
    const scope = { ownerId, agentId, runId: runId as Scope["runId"] };
    const [words, takenBack] = await Promise.all([
      readCarried?.(scope) ?? [],
      hearing?.receipts.readTakenBackOwnerWords(scope) ?? [],
    ]);
    return Promise.all([
      ...words.map((word) => this.#carriedNote(runId, word)),
      ...takenBack.map((word) => this.#takenBackNote(runId, word)),
    ]);
  }

  async takeBack(runId: string, messageId: string): Promise<void> {
    const { ownerId, agentId, hearing } = this.#options;
    if (!hearing || !this.listening(runId)) return;
    const word = (
      await hearing.receipts.readTakenBackOwnerWords({
        ownerId,
        agentId,
        runId: runId as Scope["runId"],
      })
    ).find((taken) => taken.messageId === messageId);
    if (word) this.steer(runId, { ...(await this.#takenBackNote(runId, word)), cutsIn: true });
  }

  async #takenBackNote(runId: string, word: CarriedOwnerWord): Promise<RuntimeSteerNote> {
    const note = await this.#note({ threadId: word.threadId, runId, folded: [word] });
    return {
      ref: `owner-words-taken-back:${runId}:${word.messageId}`,
      modelContent: renderPrompt(OWNER_WORDS_TAKEN_BACK, { words: note?.modelContent ?? "" }),
    };
  }

  heard(runId: string, refs: readonly string[], at: string): void {
    void this.#markHeard(runId, refs, at).catch((error: unknown) =>
      this.#options.hearing?.onFailure(error),
    );
  }

  held(runId: string, ref: string): void {
    const { ownerId, agentId, hearing } = this.#options;
    const messageIds = this.#saying.get(runId)?.get(ref) ?? [];
    if (!hearing || messageIds.length === 0) return;
    void hearing.receipts
      .markOwnerWords({ ownerId, agentId, messageIds, now: hearing.now(), as: "held" })
      .catch((error: unknown) => hearing.onFailure(error));
  }

  async #markHeard(runId: string, refs: readonly string[], at: string): Promise<void> {
    const { ownerId, agentId, hearing } = this.#options;
    if (!hearing) return;
    const saying = this.#saying.get(runId) ?? new Map<string, readonly MessageId[]>();
    const said = refs.flatMap((ref) => saying.get(ref) ?? []);
    for (const ref of refs) saying.delete(ref);
    const notYet = new Set([...saying.values()].flat());
    const inThePrompt =
      refs.length > 0
        ? []
        : (
            await hearing.receipts.unheardOwnerWords({
              ownerId,
              agentId,
              runId: runId as Scope["runId"],
            })
          )
            .map(({ messageId }) => messageId)
            .filter((messageId) => !notYet.has(messageId));
    const messageIds = [...said, ...inThePrompt];
    if (messageIds.length === 0) return;
    const marked = await hearing.receipts.markOwnerWords({
      ownerId,
      agentId,
      messageIds,
      now: at,
      as: "heard",
    });
    for (const { meant, saidAt, heldAt } of marked) {
      const waitedMs = Date.parse(at) - Date.parse(saidAt);
      if (meant === "this_job" && heldAt === null && waitedMs > hearing.withinMs)
        hearing.onLate({ runId, waitedMs });
    }
  }

  #saySoon(runId: string, ref: string, messageIds: readonly MessageId[]): void {
    const saying = this.#saying.get(runId) ?? new Map<string, readonly MessageId[]>();
    saying.set(ref, messageIds);
    this.#saying.set(runId, saying);
  }

  async passOn(runId: string, words: readonly CarriedOwnerWord[]): Promise<boolean> {
    if (!this.listening(runId)) return false;
    const notes = await Promise.all(words.map((word) => this.#carriedNote(runId, word)));
    return notes.length > 0 && notes.every((note) => this.steer(runId, note));
  }

  async #carriedNote(runId: string, word: CarriedOwnerWord): Promise<RuntimeSteerNote> {
    const note = await this.#note({ threadId: word.threadId, runId, folded: [word] });
    const ref = `owner-words-passed-on:${runId}:${word.messageId}`;
    this.#saySoon(runId, ref, [word.messageId]);
    return {
      ...note,
      ref,
      modelContent: renderPrompt(OWNER_WORDS_PASSED_ON, { words: note?.modelContent ?? "" }),
      ...(this.#options.hearing ? { cutsIn: true as const } : {}),
    };
  }

  async deliver(input: OwnerFollowUp): Promise<boolean> {
    const listener = this.#listeners.get(input.runId);
    if (!listener) return false;
    const plain = await this.#note(input);
    if (plain === undefined || this.#listeners.get(input.runId) !== listener) return false;
    if (!input.cutsIn) return listener(plain);
    this.#saySoon(
      input.runId,
      plain.ref,
      input.folded.map(({ messageId }) => messageId),
    );
    return listener({
      ...plain,
      modelContent: renderPrompt(OWNER_WORDS_CUT_IN, { words: plain.modelContent }),
      cutsIn: true,
    });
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
