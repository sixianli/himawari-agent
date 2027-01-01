import { createHash } from "node:crypto";
import {
  ApplicationPortError,
  type ClockPort,
  callProof,
  type PayloadProtectorPort,
  type PayloadStorePort,
  PORT_ERROR_CODES,
  type RunModelSelection,
  type ThreadCommandService,
  type ThreadRepositoryPort,
  type VoiceHeardAloud,
  type VoiceReadingPort,
} from "@himawari-agent/application";
import { isConflict } from "./context-external-content.js";

type Admission = Parameters<ThreadCommandService["admitOwnerMessage"]>[0];
type Reading = Parameters<ThreadCommandService["stopCallReading"]>[0];
type Ref = Admission["contentRef"];

const ADMIT_ATTEMPTS = 5;

export interface CallSentenceIds {
  readonly key: string;
  readonly messageId: NonNullable<Admission["messageId"]>;
  readonly turnId: NonNullable<Admission["turnId"]>;
  readonly runId: NonNullable<Admission["runId"]>;
}

export interface ProductionVoiceThreadOptions {
  readonly ownerId: Admission["ownerId"];
  readonly agentId: Admission["agentId"];
  readonly threadId: Admission["threadId"];
  readonly sessionId: Admission["sessionId"];
  readonly deviceId: string;
  readonly callId: string;
  readonly threads: Pick<ThreadRepositoryPort, "read">;
  readonly commands: Pick<ThreadCommandService, "admitOwnerMessage" | "stopCallReading">;
  readonly modelSelection: () => Promise<RunModelSelection | null>;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
}

export class ProductionVoiceThread implements VoiceReadingPort {
  readonly #options: ProductionVoiceThreadOptions;

  constructor(options: ProductionVoiceThreadOptions) {
    this.#options = options;
  }

  idsOf(sentenceId: string): CallSentenceIds {
    const key = this.#key("ask", sentenceId);
    return {
      key,
      messageId: `message:call:${key}` as CallSentenceIds["messageId"],
      turnId: `turn:call:${key}` as CallSentenceIds["turnId"],
      runId: `run:call:${key}` as CallSentenceIds["runId"],
    };
  }

  async admit(input: {
    readonly sentenceId: string;
    readonly text: string;
    readonly occurredAt: string;
    readonly aloud?: VoiceHeardAloud | undefined;
  }): Promise<{ readonly messageId: string }> {
    const { ownerId, agentId, threadId, sessionId, deviceId, callId } = this.#options;
    const { key, messageId, turnId, runId } = this.idsOf(input.sentenceId);
    const [contentRef, resultRef, modelSelection] = await Promise.all([
      this.#write(`call-words:${key}`, input.text),
      this.#write(`call-result:${key}`, "thread-action:submit"),
      this.#options.modelSelection(),
    ]);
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
          sourceProofRef: callProof(deviceId, input.aloud),
          dataClassification: "private",
          resultRef,
          messageId,
          turnId,
          runId,
          occurredAt: input.occurredAt,
          call: { callId },
          ...(modelSelection ? { modelSelection } : {}),
        });
        return { messageId: admitted.message.id };
      } catch (error) {
        if (!isConflict(error) || attempt >= ADMIT_ATTEMPTS) throw error;
      }
    }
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
      messageId: input.messageId as Reading["messageId"],
      lastWordsRef: await this.#write(`call-stopped:${key}`, input.lastWords),
      idempotencyKey: `call-stopped:${key}`,
    });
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
