import type {
  ChatAppDeliveryKind,
  ChatAppDeliveryRecord,
  ChatAppMessageRecord,
  ChatAppOpenTurn,
  ChatAppSendOutcome,
  ChatAppStorePort,
  ChatAppTurnAnswer,
  WebPushOutboxItem,
  WebPushStorePort,
} from "@himawari-agent/application";
import { herWordsPushKey } from "@himawari-agent/application";
import type {
  ChatAppConnected,
  ProductionChatAppConnections,
} from "./production-chat-app-connections.js";
import type { ProductionChatAppIntake } from "./production-chat-app-intake.js";
import { chatAppAnswer, chatParts } from "./production-chat-app-text.js";
import type { ChatAppWithdraw } from "./production-chat-app-withdrawal.js";

type Scope = Pick<WebPushOutboxItem, "ownerId" | "agentId">;

export const STILL_WORKING_TEXT = "还在做，做完发到这里。";
export const NEEDS_APPROVAL_TEXT = "这一步要你点头，已经推到 App。在这里回复不算数。";
export const PASSWORD_CARD_TEXT = "手机上有张卡，请在那里填。";
export const RUN_FAILED_TEXT = "这次没做成，在 App 里看原因。";
const REPLY_MARGIN_MS = 5_000;
const STILL_WORKING_BEFORE_MS = 12_000;
const WORKING_REFRESH_MARGIN_MS = 10_000;
const SEND_TRIES = 5;
const RETRY_FIRST_MS = 5_000;
const OPEN_TURNS = 50;
const PUSH_WINDOW_MS = 24 * 3_600_000;
const TERMINAL: ReadonlySet<string> = new Set(["completed", "failed", "cancelled"]);
const QUIET: ReadonlySet<string> = new Set([...TERMINAL, "awaiting_approval"]);

export interface ProductionChatAppRepliesOptions {
  readonly scope: Scope;
  readonly connections: ProductionChatAppConnections;
  readonly intake: Pick<ProductionChatAppIntake, "content" | "forget">;
  readonly store: ChatAppStorePort;
  readonly push: Pick<WebPushStorePort, "enqueue">;
  readonly withdraw: ChatAppWithdraw;
  readonly readText: (ref: string) => Promise<string | undefined>;
  readonly fileNames: (
    turn: ChatAppOpenTurn,
    answer: ChatAppTurnAnswer,
  ) => Promise<readonly string[]>;
  readonly approvals: (
    runId: string,
  ) => Promise<readonly { readonly id: string; readonly asksForPassword: boolean }[]>;
  readonly now: () => string;
}

interface Handle {
  readonly question: ChatAppMessageRecord;
  readonly value: string;
  readonly expiresAt: number;
}

export class ProductionChatAppReplies {
  readonly #options: ProductionChatAppRepliesOptions;
  readonly #shownWorking = new Map<string, number>();

  constructor(options: ProductionChatAppRepliesOptions) {
    this.#options = options;
  }

  async deliver(
    connected: readonly ChatAppConnected[],
    signal: AbortSignal,
    onFailure: (app: string, error: unknown) => void,
  ): Promise<"idle" | "again"> {
    const { scope, store } = this.#options;
    const turns = await store.listOpenTurns({ ...scope, limit: OPEN_TURNS });
    const open = new Set(turns.map(({ runId }) => runId));
    for (const runId of this.#shownWorking.keys())
      if (!open.has(runId)) this.#shownWorking.delete(runId);
    await Promise.all(
      [...new Set(turns.map(({ app }) => app))].map(async (app) => {
        const connection = connected.find(
          ({ adapter, record }) => adapter.name === app && record.status === "connected",
        );
        for (const turn of turns.filter((candidate) => candidate.app === app)) {
          if (signal.aborted) return;
          await this.#turn(turn, connection, signal).catch((error: unknown) =>
            onFailure(app, error),
          );
        }
      }),
    );
    return turns.length > 0 ? "again" : "idle";
  }

  async #turn(
    turn: ChatAppOpenTurn,
    connection: ChatAppConnected | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    if (turn.foldedInto !== null) return this.#close(turn);
    const ended = TERMINAL.has(turn.runStatus);
    let settled = true;
    for (const answer of turn.answers) {
      if (
        turn.deliveries.some(
          ({ kind, subject, state }) =>
            kind === "answer" && subject === answer.messageId && state !== "sending",
        )
      )
        continue;
      const text = await this.#options.readText(answer.contentRef);
      const said = await this.#withPasswordCard(
        turn,
        chatAppAnswer(text ?? "", await this.#options.fileNames(turn, answer)),
      );
      if (said.length === 0) continue;
      const done = await this.#send(turn, connection, "answer", answer.messageId, said, signal);
      if (!done) settled = false;
    }
    if (turn.runStatus === "awaiting_approval")
      for (const approval of await this.#options.approvals(turn.runId))
        await this.#send(
          turn,
          connection,
          "needs_approval",
          approval.id,
          approval.asksForPassword ? PASSWORD_CARD_TEXT : NEEDS_APPROVAL_TEXT,
          signal,
        );
    if (turn.runStatus === "failed" && turn.questions.length > 0) {
      if (!(await this.#send(turn, connection, "run_failed", "run", RUN_FAILED_TEXT, signal)))
        settled = false;
    }
    if (ended) {
      if (settled) await this.#close(turn);
      return;
    }
    if (!connection || QUIET.has(turn.runStatus)) return;
    await this.#stillWorking(turn, connection, signal);
    await this.#showWorking(turn, connection, signal);
  }

  async #withPasswordCard(turn: ChatAppOpenTurn, said: string): Promise<string> {
    if (said.length === 0 || said.includes(PASSWORD_CARD_TEXT.slice(0, -1))) return said;
    const waiting = await this.#options.approvals(turn.runId);
    return waiting.some(({ asksForPassword }) => asksForPassword)
      ? `${said}\n${PASSWORD_CARD_TEXT}`
      : said;
  }

  async #close(turn: ChatAppOpenTurn): Promise<void> {
    const { scope, store, intake, now } = this.#options;
    if (turn.foldedInto === null)
      for (const question of turn.questions) {
        if (question.contentRef !== null) await intake.forget(turn.app, question.externalId);
        if (question.status === "withdrawn" && question.messageId !== null)
          await this.#options.withdraw({ app: turn.app, messageId: question.messageId });
      }
    await store.closeTurn({ ...scope, runId: turn.runId, now: now() });
  }

  #time(): number {
    return Date.parse(this.#options.now());
  }

  async #handle(turn: ChatAppOpenTurn, connection: ChatAppConnected): Promise<Handle | null> {
    const within = connection.adapter.replyWithinMs;
    for (const question of [...turn.questions].reverse()) {
      if (question.status === "withdrawn") continue;
      const expiresAt =
        within === null ? Number.POSITIVE_INFINITY : Date.parse(question.receivedAt) + within;
      if (expiresAt - REPLY_MARGIN_MS <= this.#time()) continue;
      const value = (await this.#options.intake.content(question))?.replyHandle;
      if (value) return { question, value, expiresAt };
    }
    return null;
  }

  async #stillWorking(
    turn: ChatAppOpenTurn,
    connection: ChatAppConnected,
    signal: AbortSignal,
  ): Promise<void> {
    if (connection.adapter.replyWithinMs === null) return;
    if (turn.answers.length > 0) return;
    if (turn.deliveries.some(({ kind }) => kind === "still_working" || kind === "needs_approval"))
      return;
    const handle = await this.#handle(turn, connection);
    if (!handle || handle.expiresAt - this.#time() > STILL_WORKING_BEFORE_MS) return;
    await this.#record(turn, "still_working", "run", "sending", null);
    const outcome = await this.#reply(turn, connection, handle, [STILL_WORKING_TEXT], signal);
    await this.#record(
      turn,
      "still_working",
      "run",
      outcome.kind === "sent" ? "sent" : "failed",
      outcome.kind === "sent" ? null : outcome.kind,
    );
  }

  async #showWorking(
    turn: ChatAppOpenTurn,
    connection: ChatAppConnected,
    signal: AbortSignal,
  ): Promise<void> {
    const { adapter, state } = connection;
    if (!adapter.working || adapter.workingShownForMs === null || state.owner === null) return;
    if (turn.questions.length === 0) return;
    const last = this.#shownWorking.get(turn.runId);
    const time = this.#time();
    if (last !== undefined && time - last < adapter.workingShownForMs - WORKING_REFRESH_MARGIN_MS)
      return;
    this.#shownWorking.set(turn.runId, time);
    await adapter
      .working({ account: state.account, to: state.owner, signal })
      .catch(() => undefined);
  }

  async #reply(
    turn: ChatAppOpenTurn,
    connection: ChatAppConnected,
    handle: Handle,
    parts: readonly string[],
    signal: AbortSignal,
  ): Promise<ChatAppSendOutcome> {
    if (connection.adapter.replyWithinMs !== null)
      await this.#options.intake.forget(turn.app, handle.question.externalId);
    return connection.adapter.send({
      account: connection.state.account,
      to: connection.state.owner ?? "",
      parts,
      replyHandle: handle.value,
      key: `${turn.runId}:reply:${handle.question.externalId}`,
      signal,
    });
  }

  async #record(
    turn: ChatAppOpenTurn,
    kind: ChatAppDeliveryKind,
    subject: string,
    state: ChatAppDeliveryRecord["state"],
    reasonCode: string | null,
  ): Promise<void> {
    const { scope, store, now } = this.#options;
    await store.recordDelivery({
      ...scope,
      runId: turn.runId,
      kind,
      subject,
      state,
      reasonCode,
      now: now(),
    });
  }

  async #send(
    turn: ChatAppOpenTurn,
    connection: ChatAppConnected | undefined,
    kind: ChatAppDeliveryKind,
    subject: string,
    text: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const earlier = turn.deliveries.find(
      (delivery) => delivery.kind === kind && delivery.subject === subject,
    );
    if (earlier && earlier.state !== "sending") return true;
    if (!connection || connection.state.owner === null)
      return this.#giveUp(turn, kind, subject, "not_connected");
    if (
      earlier &&
      this.#time() - Date.parse(earlier.updatedAt) < RETRY_FIRST_MS * 2 ** (earlier.attempts - 1)
    )
      return false;
    if (earlier && earlier.attempts >= SEND_TRIES)
      return this.#giveUp(turn, kind, subject, earlier.reasonCode ?? "retry");
    await this.#record(turn, kind, subject, "sending", earlier?.reasonCode ?? null);
    const { adapter, state } = connection;
    const all = chatParts(text, adapter.partCharacters, adapter.partsPerSend);
    const handle = await this.#handle(turn, connection);
    let outcome: ChatAppSendOutcome = handle
      ? await this.#reply(turn, connection, handle, all, signal)
      : { kind: "reply_expired" };
    if (outcome.kind === "reply_expired")
      outcome = await adapter.send({
        account: state.account,
        to: state.owner ?? "",
        parts: all,
        replyHandle: null,
        key: `${turn.runId}:${kind}:${subject}`,
        signal,
      });
    if (outcome.kind === "sent") {
      await this.#record(turn, kind, subject, "sent", null);
      return true;
    }
    if (outcome.kind === "retry") return false;
    if (outcome.kind === "signed_out") await this.#options.connections.markSignedOut(adapter.name);
    return this.#giveUp(
      turn,
      kind,
      subject,
      outcome.kind === "refused" ? outcome.reasonCode : outcome.kind,
    );
  }

  async #giveUp(
    turn: ChatAppOpenTurn,
    kind: ChatAppDeliveryKind,
    subject: string,
    reasonCode: string,
  ): Promise<true> {
    const { scope, push, now } = this.#options;
    const at = now();
    const item =
      kind === "answer"
        ? {
            sourceKey: await herWordsPushKey({ messageId: subject }),
            kind: "reminder" as const,
            sourceRef: subject,
          }
        : kind === "run_failed"
          ? {
              sourceKey: `run:${turn.runId}:failed`,
              kind: "run" as const,
              sourceRef: turn.runId,
            }
          : null;
    if (item)
      await push.enqueue({
        ...scope,
        items: [
          {
            ...scope,
            ...item,
            threadId: turn.threadId,
            createdAt: at,
            expiresAt: new Date(Date.parse(at) + PUSH_WINDOW_MS).toISOString(),
          },
        ],
        cursor: null,
        now: at,
      });
    await this.#record(turn, kind, subject, "failed", reasonCode);
    return true;
  }
}
