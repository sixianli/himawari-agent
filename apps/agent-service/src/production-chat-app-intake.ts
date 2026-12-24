import { createHash } from "node:crypto";
import type {
  ChatAppEvent,
  ChatAppIncomingMessage,
  ChatAppMessageRecord,
  ChatAppStorePort,
  PayloadProtectorPort,
  PayloadStorePort,
  ProactiveSealPort,
  RunModelSelection,
  ThreadCommandService,
  ThreadRepositoryPort,
} from "@himawari-agent/application";
import { chatAppProof } from "@himawari-agent/application/runtime-port";
import { putPayloadOnce } from "./payload-once.js";
import type {
  ChatAppConnected,
  ProductionChatAppConnections,
} from "./production-chat-app-connections.js";
import {
  CHAT_APP_MESSAGE_PREFIX,
  ChatAppAttachmentNotReadyError,
  type ChatAppMessageContent,
  type ProductionChatAppMessages,
} from "./production-chat-app-messages.js";
import type { ChatAppWithdraw } from "./production-chat-app-withdrawal.js";

type Admission = Parameters<ThreadCommandService["admitOwnerMessage"]>[0];

export const PAIRED_TEXT = "连上了，以后在这里直接说就行。";
const ADMIT_ATTEMPTS = 3;
const TRIES = 4;
const WAITING_BATCH = 20;

export interface ProductionChatAppIntakeOptions {
  readonly scope: {
    readonly ownerId: Admission["ownerId"];
    readonly agentId: Admission["agentId"];
  };
  readonly connections: ProductionChatAppConnections;
  readonly store: ChatAppStorePort;
  readonly seal: ProactiveSealPort;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly messages: Pick<ProductionChatAppMessages, "compose">;
  readonly threads: Pick<ThreadRepositoryPort, "read">;
  readonly mainThread: () => Promise<Admission["threadId"]>;
  readonly commands: Pick<ThreadCommandService, "admitOwnerMessage">;
  readonly ownerChoice: () => Promise<RunModelSelection | null>;
  readonly withdraw: ChatAppWithdraw;
  readonly admitted: () => void;
  readonly now: () => string;
  readonly onDiagnostic: (diagnostic: {
    readonly event: string;
    readonly app: string;
    readonly code: string;
  }) => void;
}

function identity(app: string, externalId: string): string {
  return createHash("sha256").update(`${app}\u0000${externalId}`).digest("hex").slice(0, 40);
}

export function diagnosticCode(error: unknown): string {
  const code = (error as { readonly code?: unknown } | null)?.code;
  if (typeof code === "string") return code.slice(0, 64);
  return error instanceof Error ? error.name.slice(0, 64) : "unknown";
}

export class ProductionChatAppIntake {
  readonly #options: ProductionChatAppIntakeOptions;

  constructor(options: ProductionChatAppIntakeOptions) {
    this.#options = options;
  }

  async receive(
    connected: ChatAppConnected,
    events: readonly ChatAppEvent[],
    signal: AbortSignal,
  ): Promise<boolean> {
    let stored = false;
    for (const event of events) {
      if (event.type === "added_to_group") {
        await connected.adapter
          .leave?.({ account: connected.state.account, group: event.group, signal })
          .catch((error: unknown) => this.#report("chat_app.leave_failed", connected, error));
        continue;
      }
      const owner = connected.state.owner;
      if (owner === null) {
        if (event.type === "message") await this.#pair(connected, event, signal);
        continue;
      }
      if (event.senderId !== owner) continue;
      if (event.type === "withdrawn") await this.#withdraw(connected, event.externalId);
      else if (await this.#keep(connected, event)) stored = true;
    }
    return stored;
  }

  #report(event: string, connected: ChatAppConnected, error: unknown): void {
    this.#options.onDiagnostic({
      event,
      app: connected.adapter.name,
      code: diagnosticCode(error),
    });
  }

  async #pair(
    connected: ChatAppConnected,
    message: ChatAppIncomingMessage,
    signal: AbortSignal,
  ): Promise<void> {
    const { adapter, state } = connected;
    const bound = await this.#options.connections.exclusive(adapter.name, () =>
      this.#options.connections.bindOwner(adapter.name, message.senderId, message.text),
    );
    if (!bound) return;
    const outcome = await adapter.send({
      account: state.account,
      to: message.senderId,
      parts: [PAIRED_TEXT],
      replyHandle: message.replyHandle,
      key: `paired:${message.externalId}`,
      signal,
    });
    if (outcome.kind !== "sent")
      this.#options.onDiagnostic({
        event: "chat_app.paired_reply_failed",
        app: adapter.name,
        code: outcome.kind,
      });
  }

  async #keep(connected: ChatAppConnected, message: ChatAppIncomingMessage): Promise<boolean> {
    const { scope, seal, store, now } = this.#options;
    const app = connected.adapter.name;
    if (await store.readMessage({ ...scope, app, externalId: message.externalId })) return false;
    const content: ChatAppMessageContent = {
      text: message.text,
      attachments: message.attachments,
      replyHandle: message.replyHandle,
    };
    const at = now();
    const contentRef = await seal.seal({ ...scope, text: JSON.stringify(content), at });
    const received = await store.receive({
      ...scope,
      app,
      externalId: message.externalId,
      contentRef,
      now: at,
    });
    if (!received) await seal.release({ ...scope, refs: [contentRef] });
    return received;
  }

  async #withdraw(connected: ChatAppConnected, externalId: string): Promise<void> {
    const { scope, store, now, withdraw } = this.#options;
    const app = connected.adapter.name;
    const message = await store.readMessage({ ...scope, app, externalId });
    if (!message || message.status === "withdrawn") return;
    await store.settleMessage({ ...scope, app, externalId, status: "withdrawn", now: now() });
    await this.forget(app, externalId);
    const latest = await store.readMessage({ ...scope, app, externalId });
    const messageId = latest?.messageId ?? message.messageId;
    if (messageId !== null) await withdraw({ app, messageId });
  }

  async forget(app: string, externalId: string): Promise<void> {
    const { scope, store, seal } = this.#options;
    const contentRef = await store.clearContent({ ...scope, app, externalId });
    if (contentRef !== null) await seal.release({ ...scope, refs: [contentRef] });
  }

  async content(message: ChatAppMessageRecord): Promise<ChatAppMessageContent | undefined> {
    if (message.contentRef === null) return undefined;
    const text = await this.#options.seal.open({ ...this.#options.scope, ref: message.contentRef });
    return text === undefined ? undefined : (JSON.parse(text) as ChatAppMessageContent);
  }

  async admitWaiting(
    connected: readonly ChatAppConnected[],
    signal: AbortSignal,
  ): Promise<"idle" | "again"> {
    const { scope, store } = this.#options;
    const waiting = await store.listWaiting({ ...scope, limit: WAITING_BATCH });
    const held = new Set<string>();
    for (const message of waiting) {
      if (signal.aborted) return "again";
      if (held.has(message.app)) continue;
      const connection = connected.find(({ adapter }) => adapter.name === message.app);
      if (!connection) continue;
      try {
        await this.#admit(connection, message, signal);
      } catch (error) {
        held.add(message.app);
        if (!(error instanceof ChatAppAttachmentNotReadyError))
          this.#report("chat_app.message_not_admitted", connection, error);
        await store.settleMessage({
          ...scope,
          app: message.app,
          externalId: message.externalId,
          status: "waiting",
          attempted: true,
          now: this.#options.now(),
        });
      }
    }
    return waiting.length > 0 ? "again" : "idle";
  }

  async #admit(
    connected: ChatAppConnected,
    message: ChatAppMessageRecord,
    signal: AbortSignal,
  ): Promise<void> {
    const { scope, store, payloads, now } = this.#options;
    const { app, externalId } = message;
    const key = identity(app, externalId);
    const contentRef = `payload:chat-app-message:${key}`;
    const threadId = await this.#options.mainThread();
    if (!(await payloads.get(contentRef as never))) {
      const content = await this.content(message);
      if (!content) {
        await store.settleMessage({ ...scope, app, externalId, status: "failed", now: now() });
        return;
      }
      const text = await this.#options.messages.compose({
        adapter: connected.adapter,
        account: connected.state.account,
        key,
        threadId,
        content,
        lastTry: message.attempts >= TRIES - 1,
        signal,
      });
      await putPayloadOnce(payloads, contentRef, () =>
        this.#options.protector.protect({
          ...scope,
          ref: contentRef,
          dataClassification: "private",
          contentType: "text/plain",
          plaintext: new TextEncoder().encode(text),
          createdAt: now(),
        }),
      );
    }
    const current = await store.readMessage({ ...scope, app, externalId });
    if (current?.status !== "waiting") return;
    const messageId = `${CHAT_APP_MESSAGE_PREFIX}${key}` as NonNullable<Admission["messageId"]>;
    const runId = `run:chat-app:${key}` as NonNullable<Admission["runId"]>;
    await this.#submit({
      ...scope,
      threadId,
      sessionId: `session:chat-app:${app}` as Admission["sessionId"],
      idempotencyKey: `chat-app:${key}`,
      contentRef: contentRef as Admission["contentRef"],
      sourceProofRef: chatAppProof(app, key),
      dataClassification: "private",
      resultRef: contentRef as Admission["resultRef"],
      messageId,
      turnId: `turn:chat-app:${key}` as NonNullable<Admission["turnId"]>,
      runId,
      occurredAt: message.receivedAt,
    });
    await store.settleMessage({
      ...scope,
      app,
      externalId,
      status: "admitted",
      messageId,
      runId,
      now: now(),
    });
    const after = await store.readMessage({ ...scope, app, externalId });
    if (after?.status === "withdrawn") await this.#options.withdraw({ app, messageId });
    this.#options.admitted();
  }

  async #submit(
    input: Omit<Admission, "expectedThreadRevision" | "modelSelection">,
  ): Promise<void> {
    const modelSelection = await this.#options.ownerChoice();
    for (let attempt = 1; ; attempt += 1) {
      const thread = await this.#options.threads.read(input.ownerId, input.agentId, input.threadId);
      if (!thread) throw new Error("CHAT_APP_THREAD_MISSING");
      try {
        await this.#options.commands.admitOwnerMessage({
          ...input,
          expectedThreadRevision: thread.revision,
          ...(modelSelection ? { modelSelection } : {}),
        });
        return;
      } catch (error) {
        if ((error as { readonly code?: unknown }).code !== "PORT_CONFLICT") throw error;
        if (attempt >= ADMIT_ATTEMPTS) throw error;
      }
    }
  }
}
