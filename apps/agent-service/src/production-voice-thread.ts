import { createHash } from "node:crypto";
import {
  ApplicationPortError,
  CALL_PROOF_PREFIX,
  type ClockPort,
  encodeCallOwnerNotes,
  type PayloadProtectorPort,
  type PayloadStorePort,
  PORT_ERROR_CODES,
  type RunModelSelection,
  type ThreadCommandService,
  type ThreadRepositoryPort,
  type VoiceExchange,
  type VoiceOwnerWords,
  type VoiceTranscriptPort,
} from "@himawari-agent/application";
import { isConflict } from "./context-external-content.js";

type Admission = Parameters<ThreadCommandService["admitOwnerMessage"]>[0];
type CallLine = Parameters<ThreadCommandService["keepCallLines"]>[0]["lines"][number];
type Ref = Admission["contentRef"];

const ADMIT_ATTEMPTS = 5;

export interface ProductionVoiceThreadOptions {
  readonly ownerId: Admission["ownerId"];
  readonly agentId: Admission["agentId"];
  readonly threadId: Admission["threadId"];
  readonly sessionId: Admission["sessionId"];
  readonly deviceId: string;
  readonly callId: string;
  readonly threads: Pick<ThreadRepositoryPort, "read">;
  readonly commands: Pick<
    ThreadCommandService,
    "admitOwnerMessage" | "keepCallLines" | "stopCallReading"
  >;
  readonly modelSelection: () => Promise<RunModelSelection | null>;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
}

export class ProductionVoiceThread implements VoiceTranscriptPort {
  readonly #options: ProductionVoiceThreadOptions;

  constructor(options: ProductionVoiceThreadOptions) {
    this.#options = options;
  }

  async ask(input: {
    readonly turnId: string;
    readonly owner: VoiceOwnerWords;
    readonly frontClaimed: string | null;
    readonly seen: string | null;
  }): Promise<{ readonly messageId: string; readonly runId: string }> {
    const { ownerId, agentId, threadId, sessionId, deviceId, callId, clock } = this.#options;
    const key = this.#key("ask", input.turnId);
    const contentRef = await this.#write(`call-words:${key}`, input.owner.text);
    const notesRef = await this.#notes(key, input.owner, input.frontClaimed, input.seen);
    const resultRef = await this.#write(`call-result:${key}`, "thread-action:submit");
    const modelSelection = await this.#options.modelSelection();
    const occurredAt = clock.now();
    for (let attempt = 1; ; attempt += 1) {
      const thread = await this.#options.threads.read(ownerId, agentId, threadId);
      if (!thread) throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "THREAD_NOT_FOUND");
      try {
        const admitted = await this.#options.commands.admitOwnerMessage({
          ownerId,
          agentId,
          threadId,
          expectedThreadRevision: thread.revision,
          sessionId,
          idempotencyKey: `call-message:${key}`,
          contentRef,
          sourceProofRef: `${CALL_PROOF_PREFIX}${deviceId}`,
          dataClassification: "private",
          resultRef,
          messageId: `message:call:${key}` as NonNullable<Admission["messageId"]>,
          turnId: `turn:call:${key}` as NonNullable<Admission["turnId"]>,
          runId: `run:call:${key}` as NonNullable<Admission["runId"]>,
          occurredAt,
          call: { callId, notesRef },
          ...(modelSelection ? { modelSelection } : {}),
        });
        return { messageId: admitted.message.id, runId: `run:call:${key}` };
      } catch (error) {
        if (!isConflict(error) || attempt >= ADMIT_ATTEMPTS) throw error;
      }
    }
  }

  async keepExchange(
    exchange: VoiceExchange,
  ): Promise<{ readonly ownerMessageId: string; readonly replyMessageId: string | null }> {
    const owner = await this.#line("owner", exchange.turnId, exchange.owner.text, {
      notesRef: await this.#notes(this.#key("owner", exchange.turnId), exchange.owner, null, null),
      cut: false,
    });
    const reply = exchange.reply
      ? await this.#line("agent", exchange.turnId, exchange.reply.text, {
          notesRef: null,
          cut: exchange.reply.cut,
        })
      : null;
    await this.#keep(this.#key("exchange", exchange.turnId), reply ? [owner, reply] : [owner]);
    return { ownerMessageId: owner.messageId, replyMessageId: reply?.messageId ?? null };
  }

  async keepReply(input: {
    readonly turnId: string;
    readonly text: string;
    readonly cut: boolean;
  }): Promise<{ readonly messageId: string }> {
    const line = await this.#line("agent", input.turnId, input.text, {
      notesRef: null,
      cut: input.cut,
    });
    await this.#keep(this.#key("reply", input.turnId), [line]);
    return { messageId: line.messageId };
  }

  async stoppedReading(input: {
    readonly messageId: string;
    readonly lastWords: string;
  }): Promise<void> {
    const { ownerId, agentId, threadId, callId } = this.#options;
    const key = this.#key("stopped", `${input.messageId}\0${input.lastWords}`);
    await this.#options.commands.stopCallReading({
      ownerId,
      agentId,
      threadId,
      callId,
      messageId: input.messageId as CallLine["messageId"],
      lastWordsRef: await this.#write(`call-stopped:${key}`, input.lastWords),
      idempotencyKey: `call-stopped:${key}`,
    });
  }

  async #keep(key: string, lines: readonly CallLine[]): Promise<void> {
    const { ownerId, agentId, threadId, callId } = this.#options;
    await this.#options.commands.keepCallLines({
      ownerId,
      agentId,
      threadId,
      callId,
      lines,
      idempotencyKey: `call-lines:${key}`,
    });
  }

  async #line(
    role: CallLine["role"],
    turnId: string,
    text: string,
    speech: Pick<CallLine, "notesRef" | "cut">,
  ): Promise<CallLine> {
    const key = this.#key(role, turnId);
    return {
      messageId: `message:call:${key}` as CallLine["messageId"],
      role,
      contentRef: await this.#write(`call-words:${key}`, text),
      dataClassification: "private",
      ...speech,
    };
  }

  async #notes(
    key: string,
    owner: VoiceOwnerWords,
    frontClaimed: string | null,
    seen: string | null,
  ): Promise<Ref | null> {
    const notes = encodeCallOwnerNotes({ alsoHeard: owner.alsoHeard, frontClaimed, seen });
    return notes === null ? null : this.#write(`call-notes:${key}`, notes);
  }

  #key(kind: string, detail: string): string {
    return createHash("sha256")
      .update(`${this.#options.callId}\0${kind}\0${detail}`)
      .digest("hex")
      .slice(0, 40);
  }

  async #write(ref: string, text: string): Promise<Ref> {
    const { ownerId, agentId, payloads, protector, clock } = this.#options;
    if (!(await payloads.get(ref as Ref)))
      await payloads.put(
        await protector.protect({
          ownerId,
          agentId,
          ref,
          contentType: "text/plain",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(text),
          createdAt: clock.now(),
        }),
      );
    return ref as Ref;
  }
}
