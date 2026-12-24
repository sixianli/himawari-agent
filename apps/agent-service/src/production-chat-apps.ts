import type {
  ChatAppAdapter,
  ChatAppStorePort,
  PayloadProtectorPort,
  PayloadStorePort,
  ProactiveSealPort,
  WebPushStorePort,
} from "@himawari-agent/application";
import type { DeviceChatAppsPort } from "@himawari-agent/platform-node";
import type { FastifyInstance } from "fastify";
import {
  CHAT_APPS_PREFIX,
  type ChatAppConnected,
  ProductionChatAppConnections,
} from "./production-chat-app-connections.js";
import {
  diagnosticCode,
  ProductionChatAppIntake,
  type ProductionChatAppIntakeOptions,
} from "./production-chat-app-intake.js";
import {
  ProductionChatAppMessages,
  type ProductionChatAppMessagesOptions,
} from "./production-chat-app-messages.js";
import {
  ProductionChatAppReplies,
  type ProductionChatAppRepliesOptions,
} from "./production-chat-app-replies.js";
import { chatAppWithdraw } from "./production-chat-app-withdrawal.js";
import type { ProductionChatFiles } from "./production-chat-files.js";

const BUSY_MS = 1_000;
const IDLE_MS = 30_000;
const WEBHOOK_BODY_BYTES = 1_048_576;

export interface ProductionChatAppsOptions {
  readonly scope: ProductionChatAppIntakeOptions["scope"];
  readonly adapters: readonly ChatAppAdapter[];
  readonly publicOrigin: string;
  readonly store: ChatAppStorePort;
  readonly seal: ProactiveSealPort;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly push: Pick<WebPushStorePort, "enqueue">;
  readonly attachments: Pick<ProductionChatAppMessagesOptions, "fileBytes" | "transcribe"> & {
    readonly files: Pick<ProductionChatFiles, "keep" | "discard">;
  };
  readonly intake: Pick<
    ProductionChatAppIntakeOptions,
    "threads" | "mainThread" | "commands" | "ownerChoice" | "admitted"
  >;
  readonly replies: Pick<ProductionChatAppRepliesOptions, "fileNames" | "approvals">;
  readonly now: () => string;
  readonly onDiagnostic: ProductionChatAppIntakeOptions["onDiagnostic"];
  readonly busyMs?: number;
  readonly idleMs?: number;
}

class WakeableLoop {
  readonly #task: (signal: AbortSignal) => Promise<number>;
  readonly #stop = new AbortController();
  #wake: () => void = () => undefined;
  #woken = false;
  #running: Promise<void> | undefined;

  constructor(task: (signal: AbortSignal) => Promise<number>) {
    this.#task = task;
  }

  start(): void {
    this.#running ??= this.#run();
  }

  wake(): void {
    this.#woken = true;
    this.#wake();
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    this.#wake();
    await this.#running;
  }

  async #run(): Promise<void> {
    while (!this.#stop.signal.aborted) {
      this.#woken = false;
      const pauseMs = await this.#task(this.#stop.signal);
      if (this.#stop.signal.aborted) return;
      if (this.#woken || pauseMs === 0) continue;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, pauseMs);
        this.#wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.#wake = () => undefined;
    }
  }
}

export class ProductionChatApps {
  readonly #options: ProductionChatAppsOptions;
  readonly #connections: ProductionChatAppConnections;
  readonly #intake: ProductionChatAppIntake;
  readonly #replies: ProductionChatAppReplies;
  readonly #loops: readonly WakeableLoop[];
  readonly #admitting: WakeableLoop;
  readonly #answering: WakeableLoop;
  readonly #stopped = new AbortController();

  constructor(options: ProductionChatAppsOptions) {
    this.#options = options;
    const { scope, store, seal, payloads, protector, now, onDiagnostic } = options;
    this.#connections = new ProductionChatAppConnections({
      scope,
      adapters: options.adapters,
      store,
      seal,
      publicOrigin: options.publicOrigin,
      now,
    });
    const withdraw = chatAppWithdraw({
      ...scope,
      store,
      payloads,
      protector,
      files: options.attachments.files,
      changed: options.intake.admitted,
      now,
    });
    this.#intake = new ProductionChatAppIntake({
      ...options.intake,
      scope,
      connections: this.#connections,
      store,
      seal,
      payloads,
      protector,
      messages: new ProductionChatAppMessages({
        ...scope,
        ...options.attachments,
        payloads,
        protector,
        transcribeFailed: (error) =>
          onDiagnostic({
            event: "chat_app.voice_failed",
            app: "all",
            code: diagnosticCode(error),
          }),
        now,
      }),
      admitted: () => {
        options.intake.admitted();
        this.#answering.wake();
      },
      withdraw,
      now,
      onDiagnostic,
    });
    this.#replies = new ProductionChatAppReplies({
      ...options.replies,
      scope,
      connections: this.#connections,
      intake: this.#intake,
      store,
      push: options.push,
      readText: async (ref) => {
        const payload = await payloads.get(ref);
        return payload?.contentType === "text/plain"
          ? new TextDecoder().decode(await protector.unprotect({ ...scope, payload }))
          : undefined;
      },
      withdraw,
      now,
    });
    this.#admitting = new WakeableLoop((signal) =>
      this.#step(async () => this.#intake.admitWaiting(await this.#connections.all(), signal)),
    );
    this.#answering = new WakeableLoop((signal) =>
      this.#step(async () =>
        this.#replies.deliver(await this.#connections.all(), signal, (app, error) =>
          onDiagnostic({ event: "chat_app.reply_failed", app, code: diagnosticCode(error) }),
        ),
      ),
    );
    this.#loops = [this.#admitting, this.#answering];
  }

  async #step(task: () => Promise<"idle" | "again">): Promise<number> {
    const idle = this.#options.idleMs ?? IDLE_MS;
    try {
      return (await task()) === "again" ? (this.#options.busyMs ?? BUSY_MS) : idle;
    } catch (error) {
      if (!this.#stopped.signal.aborted)
        this.#options.onDiagnostic({
          event: "chat_app.loop_failed",
          app: "all",
          code: diagnosticCode(error),
        });
      return idle;
    }
  }

  start(): void {
    for (const loop of this.#loops) loop.start();
  }

  async stop(): Promise<void> {
    this.#stopped.abort();
    await Promise.all(this.#loops.map((loop) => loop.stop()));
  }

  async #accept(
    connected: ChatAppConnected | undefined,
    header: (name: string) => string | undefined,
    body: Uint8Array,
  ): Promise<boolean> {
    if (!connected) return false;
    const events = connected.adapter.accept({ account: connected.state.account, header, body });
    if (events === null) return false;
    if (await this.#intake.receive(connected, events, this.#stopped.signal)) this.#admitting.wake();
    return true;
  }

  registerWebhook(app: FastifyInstance): void {
    void app.register(async (scope) => {
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser(
        "*",
        { parseAs: "buffer", bodyLimit: WEBHOOK_BODY_BYTES },
        (_request, body, done) => done(null, body),
      );
      scope.setErrorHandler((error, request, reply) => {
        const { app: name } = request.params as { readonly app: string };
        const code = (error as { readonly statusCode?: number }).statusCode ?? 500;
        if (code >= 500)
          this.#options.onDiagnostic({
            event: "chat_app.webhook_failed",
            app: name,
            code: diagnosticCode(error),
          });
        return reply.code(code).header("cache-control", "no-store").send();
      });
      scope.post(
        `${CHAT_APPS_PREFIX}/:app/webhook`,
        { logLevel: "silent" },
        async (request, reply) => {
          const { app: name } = request.params as { readonly app: string };
          const accepted = await this.#accept(
            await this.#connections.read(name),
            (header) => {
              const value = request.headers[header];
              return typeof value === "string" ? value : undefined;
            },
            Buffer.isBuffer(request.body) ? request.body : new Uint8Array(),
          );
          return reply
            .code(accepted ? 200 : 403)
            .header("cache-control", "no-store")
            .send();
        },
      );
    });
  }

  devicePort(): DeviceChatAppsPort {
    const connections = this.#connections;
    return {
      list: () => connections.list(),
      detail: (app, signal) => connections.detail(app, signal),
      connect: async (app, fields, signal) => {
        const result = await connections.connect(app, fields, signal);
        if (result === undefined) return undefined;
        return result.kind === "started"
          ? { outcome: "started", app: result.app }
          : { outcome: result.kind };
      },
      disconnect: (app, signal) => connections.disconnect(app, signal),
    };
  }
}
