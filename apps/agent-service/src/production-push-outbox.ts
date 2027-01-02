import type { OwnerTimeZoneReader } from "@himawari-agent/application";
import {
  type ApprovalRequest,
  type GovernedApprovalRequest,
  herWordsPushKey,
  isModelVisible,
  isOverSystemNotice,
  type MemoryReminder,
  type MemoryReminderStorePort,
  type MessageUrgency,
  type ProductMemoryRecord,
  type ProductMemoryStatePort,
  PUSH_RULE_PROTECTED_CLASSES,
  PushGate,
  type PushGateDecision,
  type PushLanding,
  type PushLocale,
  type PushOutboxItem,
  type PushOutboxStorePort,
  pushClassOf,
  type RuleRecord,
  type RuntimeRequest,
} from "@himawari-agent/application";
import { approvalHandsOver } from "@himawari-agent/application/action-intent-snapshot";
import type { NotificationPlacement } from "./mac-placement.js";
import { plainChatText } from "./production-chat-app-text.js";
import { pushTopic } from "./push-topic.js";

const DEFAULT_INTERVAL_MS = 10_000;
const PRESENCE_WINDOW_MS = 45_000;
const REMINDER_WINDOW_MS = 6 * 3_600_000;
const PUSH_DEFER_EXTENSION_MS = 3_600_000;
const PUSH_TOTAL_LIFE_MS = 48 * 3_600_000;
const DEFAULT_GATE = new PushGate();
const DELIVER_UNGATED: PushGateDecision = Object.freeze({ action: "deliver", failed: false });
const PROACTIVE_WINDOW_MS = 24 * 3_600_000;
const RUN_WINDOW_MS = 24 * 3_600_000;
const HER_WORDS_WINDOW_MS = 24 * 3_600_000;
const PRUNE_AFTER_MS = 7 * 24 * 3_600_000;
const MAC_TITLE_BYTES = 256;
const MAC_BODY_BYTES = 2_048;
const SEND_BATCH = 50;
const MAX_BATCH = 500;
const ROWS_PER_HELD_ITEM = 4;
const FINISHED_RUN_BATCH = 100;

export const PUSH_TEXT = {
  "zh-CN": {
    reminder: "Himawari 提醒",
    privateReminder: "你有一条私密提醒",
    approval: "等你审批",
    approvalExpired: "已过期，没有做",
    handOver: "需要你来一下",
    risk: { low: "低风险", medium: "中风险", high: "高风险", critical: "极高风险" },
    herWords: "Himawari",
    privateMessage: "你有一条私密消息",
    completed: "已完成",
    failed: "没有完成",
    unconfirmed: "命令结果没确认，本轮已结束",
    untitled: "新对话",
    mailAct: "邮件里有件事要你处理",
    mailCheck: "有封邮件可能重要，请看原信",
    mailMore: (count: number) => `还有 ${count} 件`,
  },
  en: {
    reminder: "Himawari reminder",
    privateReminder: "You have a private reminder",
    approval: "Waiting for your approval",
    approvalExpired: "Expired, not done",
    handOver: "Himawari needs you for a moment",
    risk: { low: "Low risk", medium: "Medium risk", high: "High risk", critical: "Critical risk" },
    herWords: "Himawari",
    privateMessage: "You have a private message",
    completed: "Done",
    failed: "Didn't finish",
    unconfirmed: "A command's result is unconfirmed; the Run ended",
    untitled: "New chat",
    mailAct: "An email needs you to act",
    mailCheck: "An email may be important. Please read it",
    mailMore: (count: number) => `${count} more`,
  },
  ja: {
    reminder: "Himawari リマインダー",
    privateReminder: "非公開のリマインダーがあります",
    approval: "承認待ち",
    approvalExpired: "期限切れのため、実行していません",
    handOver: "少し代わってほしい",
    risk: { low: "低リスク", medium: "中リスク", high: "高リスク", critical: "最高リスク" },
    herWords: "Himawari",
    privateMessage: "非公開のメッセージがあります",
    completed: "完了しました",
    failed: "完了できませんでした",
    unconfirmed: "コマンドの結果を確認できず、ターンを終了しました",
    untitled: "新しいチャット",
    mailAct: "メールに対応が必要な件があります",
    mailCheck: "重要かもしれないメールがあります。原文をご確認ください",
    mailMore: (count: number) => `ほか ${count} 件`,
  },
} as const satisfies Record<PushLocale, unknown>;

type RiskLevel = keyof (typeof PUSH_TEXT)["en"]["risk"];

export function devicePresenceId(deviceId: string): string {
  return `device:${deviceId}`;
}

export function answeredOnlyOn(
  item: PushOutboxItem,
  approvals: readonly ApprovalRequest[],
): string | null {
  if (item.kind !== "approval") return null;
  const approval = approvals.find(({ id }) => id === item.sourceRef) as
    | GovernedApprovalRequest
    | undefined;
  return approval?.display?.accessAsk?.deviceId ?? null;
}

export class PushPresence {
  readonly #seen = new Map<string, number>();
  readonly #leftOn: (clientId: string, now: number) => boolean;
  #came: () => void = () => undefined;
  #lookedAt = 0;

  constructor(leftOn: (clientId: string, now: number) => boolean = () => false) {
    this.#leftOn = leftOn;
  }

  whenOwnerComes(came: () => void): void {
    this.#came = came;
  }

  ownerLooking(now: string): boolean {
    const at = Date.parse(now);
    return [...this.#seen].some(
      ([clientId, seen]) => at - seen <= PRESENCE_WINDOW_MS && !this.#leftOn(clientId, at),
    );
  }

  beat(clientId: string, visible: boolean, now: string): void {
    if (visible) this.#seen.set(clientId, Date.parse(now));
    else this.#seen.delete(clientId);
    const at = Date.parse(now);
    if (!this.ownerLooking(now)) {
      this.#lookedAt = 0;
      return;
    }
    const came = at - this.#lookedAt > PRESENCE_WINDOW_MS;
    this.#lookedAt = at;
    if (came) this.#came();
  }

  visibleOn(deviceId: string, now: string): boolean {
    const seen = this.#seen.get(devicePresenceId(deviceId));
    return seen !== undefined && Date.parse(now) - seen <= PRESENCE_WINDOW_MS;
  }

  anyVisible(now: string): boolean {
    const at = Date.parse(now);
    for (const [clientId, seen] of this.#seen) {
      if (at - seen <= PRESENCE_WINDOW_MS) return true;
      this.#seen.delete(clientId);
    }
    return false;
  }
}

export interface PushNotification {
  readonly title: string;
  readonly body: string;
  readonly landing: PushLanding;
  readonly lang: PushLocale;
  readonly tag: string;
  readonly badge: number;
}

export { pushTopic };

export function clip(text: string, bytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= bytes) return text;
  let result = "";
  for (const character of text) {
    if (Buffer.byteLength(`${result}${character}…`, "utf8") > bytes) break;
    result += character;
  }
  return `${result}…`;
}

export type PushWords = Omit<PushNotification, "badge" | "tag">;

export type PushContent =
  | { readonly expired: true }
  | { readonly expired: false; readonly build: (locale: PushLocale) => PushWords };

export type ShownFate =
  | { readonly now: "waiting" }
  | { readonly now: "handled" }
  | {
      readonly now: "expired";
      readonly since: string;
      readonly build: (locale: PushLocale) => PushWords;
    };

const STILL_WAITING: ShownFate = Object.freeze({ now: "waiting" });
const HANDLED: ShownFate = Object.freeze({ now: "handled" });

export type PushRoute = "phone" | "later" | "mac";

export interface PushCompanionChannel {
  deliver(input: {
    readonly now: string;
    readonly approvals: readonly ApprovalRequest[];
    readonly badge: () => Promise<number | undefined>;
    readonly kinds: readonly PushOutboxItem["kind"][];
    readonly accountLocale: PushLocale | null;
    readonly visible: (item: PushOutboxItem) => boolean;
    readonly answeredOnlyOn: (item: PushOutboxItem) => string | null;
    readonly content: (item: PushOutboxItem) => Promise<PushContent>;
    readonly route: (item: PushOutboxItem) => Promise<PushRoute>;
    readonly placedBefore: (item: PushOutboxItem) => void;
    readonly batch: number;
  }): Promise<void>;
  conclude(input: {
    readonly now: string;
    readonly accountLocale: PushLocale | null;
    readonly fate: (item: PushOutboxItem) => Promise<ShownFate>;
  }): Promise<void>;
  settledRequests(notificationIds: readonly string[]): Promise<readonly string[]>;
  maintain(input: {
    readonly now: string;
    readonly approvals: readonly ApprovalRequest[];
    readonly reminders: readonly MemoryReminder[];
    readonly badge: () => Promise<number | undefined>;
    readonly accountLocale: PushLocale | null;
    readonly visible: boolean;
  }): Promise<void>;
}

export interface ProductionPushOutboxOptions {
  readonly companion?: PushCompanionChannel;
  readonly ownerId: RuntimeRequest["ownerId"];
  readonly agentId: RuntimeRequest["agentId"];
  readonly store: PushOutboxStorePort;
  readonly presence: PushPresence;
  readonly reminders: Pick<MemoryReminderStorePort, "listDue" | "read">;
  readonly remindersViaInbox?: boolean;
  readonly memories: Pick<ProductMemoryStatePort, "readMany">;
  readonly readMemoryText: (memory: ProductMemoryRecord) => Promise<string | undefined>;
  readonly listApprovals: () => Promise<readonly ApprovalRequest[]>;
  readonly readApproval: (approvalRequestId: string) => Promise<ApprovalRequest | undefined>;
  readonly awaitingCount: () => Promise<number | undefined>;
  readonly proactive?: ProactivePushSource;
  readonly readLocale?: () => Promise<PushLocale | null>;
  readonly runThread: (runId: string) => Promise<string | null>;
  readonly threadTitle: (threadId: string) => Promise<{ readonly title: string | null } | null>;
  readonly readMessage: (
    threadId: string,
    messageId: string,
  ) => Promise<
    | {
        readonly dataClassification: string;
        readonly internal?: true;
        readonly readText: () => Promise<string | undefined>;
      }
    | undefined
  >;
  readonly projectOfThread: (threadId: string) => Promise<string | null>;
  readonly messageUrgency?: (messageId: string) => Promise<MessageUrgency | undefined>;
  readonly timeZone: OwnerTimeZoneReader;
  readonly readPushRules?: () => Promise<readonly RuleRecord[]>;
  readonly gate?: PushGate;
  readonly placement?: NotificationPlacement;
  readonly onGateFailure?: (outcome: { readonly sourceKey: string }) => void;
  readonly now: () => string;
  readonly intervalMs?: number;
  readonly onDelivery?: (outcome: { readonly kind: string; readonly code?: string }) => void;
  readonly onFailure: (error: unknown) => void;
}

export interface ProactivePushSource {
  listReady(now: string): Promise<readonly { readonly id: string; readonly readyAt: string }[]>;
  markEnqueued(pushId: string, now: string): Promise<void>;
  content(pushId: string): Promise<
    | {
        readonly result: "act" | "know" | "check";
        readonly text: string;
        readonly dueAt: string | null;
        readonly more: number;
      }
    | undefined
  >;
}

type Content = PushContent;

const SETTLED_LOOKUP_LIMIT = 500;

function approvalBody(approval: ApprovalRequest, title: string | null): string | null {
  const { display } = approval as GovernedApprovalRequest;
  if (display?.handOver) return display.bodyPreview ?? title;
  return display?.displayTitle ?? title;
}

export class ProductionPushOutbox {
  readonly #options: ProductionPushOutboxOptions;
  readonly #runThreads = new Map<string, string | null>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #running: Promise<void> | undefined;

  constructor(options: ProductionPushOutboxOptions) {
    this.#options = options;
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(
      () => void this.tick(),
      this.#options.intervalMs ?? DEFAULT_INTERVAL_MS,
    );
    this.#timer.unref?.();
    void this.tick();
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#running;
  }

  tick(): Promise<void> {
    this.#running ??= this.#run()
      .catch(this.#options.onFailure)
      .finally(() => {
        this.#running = undefined;
      });
    return this.#running;
  }

  async #run(): Promise<void> {
    const now = this.#options.now();
    const approvals = (await this.#options.listApprovals()).filter(
      (approval) =>
        approval.status === "pending" && Date.parse(approval.expiresAt) > Date.parse(now),
    );
    const reminders = (
      await this.#options.reminders.listDue({
        ownerId: this.#options.ownerId,
        agentId: this.#options.agentId,
        now,
        limit: 50,
      })
    ).filter(({ remindAt }) => Date.parse(now) - Date.parse(remindAt) <= REMINDER_WINDOW_MS);
    await this.#collect(now, approvals, reminders);
    let counted: Promise<number | undefined> | undefined;
    const badge = () => {
      counted ??= this.#awaiting();
      return counted;
    };
    await this.#deliver(now, approvals, badge);
    await this.#conclude(now, approvals);
    await this.#options.companion?.maintain({
      now,
      approvals,
      reminders,
      badge,
      accountLocale: (await this.#options.readLocale?.()) ?? null,
      visible: this.#options.presence.anyVisible(now),
    });
    await this.#options.store.prune({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      expiredBefore: new Date(Date.parse(now) - PRUNE_AFTER_MS).toISOString(),
      limit: 200,
    });
  }

  async #collect(
    now: string,
    approvals: readonly ApprovalRequest[],
    reminders: readonly MemoryReminder[],
  ): Promise<void> {
    const { ownerId, agentId, store } = this.#options;
    const scope = { ownerId, agentId };
    const items: PushOutboxItem[] = [];
    for (const reminder of this.#options.remindersViaInbox ? [] : reminders)
      items.push({
        ...scope,
        sourceKey: `reminder:${reminder.id}:${reminder.remindAt}`,
        kind: "reminder",
        sourceRef: reminder.id,
        threadId: null,
        createdAt: now,
        expiresAt: new Date(Date.parse(reminder.remindAt) + REMINDER_WINDOW_MS).toISOString(),
      });
    for (const approval of approvals)
      items.push({
        ...scope,
        sourceKey: `approval:${approval.id}`,
        kind: "approval",
        sourceRef: approval.id,
        threadId: await this.#runThread(approval.runId),
        createdAt: now,
        expiresAt: approval.expiresAt,
      });
    const cursor = await store.readCursor({ ...scope, source: "finished-runs" });
    const runs = cursor
      ? await store.listFinishedRuns({ ...scope, afterCursor: cursor, limit: FINISHED_RUN_BATCH })
      : [];
    for (const run of runs) {
      if (Date.parse(now) - Date.parse(run.finishedAt) >= RUN_WINDOW_MS) continue;
      const reply = run.startedBy === "user_message" || run.answersOwner;
      if (reply && run.status === "completed" && run.replyMessageId) {
        items.push({
          ...scope,
          sourceKey: await herWordsPushKey({ messageId: run.replyMessageId }),
          kind: "reminder",
          sourceRef: run.replyMessageId,
          threadId: run.threadId,
          createdAt: now,
          expiresAt: new Date(Date.parse(run.finishedAt) + HER_WORDS_WINDOW_MS).toISOString(),
        });
        continue;
      }
      if (run.answersOwner || run.startedBy === "external_event") continue;
      items.push({
        ...scope,
        sourceKey: `run:${run.runId}:${run.status}${run.resultUnconfirmed ? ":unconfirmed" : ""}`,
        kind: "run",
        sourceRef: run.runId,
        threadId: run.threadId,
        createdAt: now,
        expiresAt: new Date(Date.parse(run.finishedAt) + RUN_WINDOW_MS).toISOString(),
      });
    }
    const proactive = (await this.#options.proactive?.listReady(now)) ?? [];
    for (const push of proactive)
      items.push({
        ...scope,
        sourceKey: `proactive:${push.id}`,
        kind: "reminder",
        sourceRef: push.id,
        threadId: null,
        createdAt: now,
        expiresAt: new Date(Date.parse(push.readyAt) + PROACTIVE_WINDOW_MS).toISOString(),
      });
    const next = cursor ? runs.at(-1)?.cursor : now;
    if (items.length === 0 && !next) return;
    await store.enqueue({
      ...scope,
      items,
      cursor: next ? { source: "finished-runs", value: next } : null,
      now,
    });
    for (const push of proactive) await this.#options.proactive?.markEnqueued(push.id, now);
  }

  async #runThread(runId: string): Promise<string | null> {
    if (!this.#runThreads.has(runId))
      this.#runThreads.set(runId, await this.#options.runThread(runId));
    return this.#runThreads.get(runId) ?? null;
  }

  async #awaiting(): Promise<number | undefined> {
    try {
      return await this.#options.awaitingCount();
    } catch (error) {
      this.#options.onFailure(error);
      return undefined;
    }
  }

  async #deliver(
    now: string,
    approvals: readonly ApprovalRequest[],
    badge: () => Promise<number | undefined>,
  ): Promise<void> {
    const { ownerId, agentId, store } = this.#options;
    const kinds = await store.readKinds({ ownerId, agentId });
    const accountLocale = (await this.#options.readLocale?.()) ?? null;
    const { presence } = this.#options;
    const onlyOn = (item: PushOutboxItem) => answeredOnlyOn(item, approvals);
    const visible = (item: PushOutboxItem) => {
      const device = onlyOn(item);
      return device === null ? presence.anyVisible(now) : presence.visibleOn(device, now);
    };
    const contents = new Map<string, Content>();
    const gated = new Map<string, boolean>();
    const decisions = new Map<string, PushGateDecision>();
    const contentOf = async (item: PushOutboxItem): Promise<Content> => {
      const cached = contents.get(item.sourceKey);
      if (cached) return cached;
      const built = await this.#content(item, approvals, now);
      contents.set(item.sourceKey, built);
      if (built.expired) this.#options.placement?.withdraw(pushTopic(item.sourceKey));
      return built;
    };
    this.#options.placement?.withdrawExpired(Date.parse(now));
    const batch = Math.min(
      MAX_BATCH,
      SEND_BATCH + ROWS_PER_HELD_ITEM * (this.#options.placement?.heldCount() ?? 0),
    );
    const route = async (item: PushOutboxItem): Promise<PushRoute> => {
      if (this.#options.placement?.holds(pushTopic(item.sourceKey))) return "mac";
      if (visible(item)) return "phone";
      if (await this.#deferred(item, now, gated, decisions)) return "later";
      return (await this.#place(item, contentOf, accountLocale, onlyOn(item))) ? "mac" : "phone";
    };
    await this.#options.companion
      ?.deliver({
        now,
        approvals,
        badge,
        kinds,
        accountLocale,
        visible,
        answeredOnlyOn: onlyOn,
        content: contentOf,
        route,
        placedBefore: (item) =>
          this.#options.placement?.adopt(pushTopic(item.sourceKey), Date.parse(item.expiresAt)),
        batch,
      })
      .catch(this.#options.onFailure);
  }

  async #conclude(now: string, approvals: readonly ApprovalRequest[]): Promise<void> {
    const { companion, readLocale, onFailure } = this.#options;
    if (!companion) return;
    const fates = new Map<string, Promise<ShownFate>>();
    await companion
      .conclude({
        now,
        accountLocale: (await readLocale?.()) ?? null,
        fate: (item) => {
          const known = fates.get(item.sourceKey) ?? this.#fate(item, approvals, now);
          fates.set(item.sourceKey, known);
          return known;
        },
      })
      .catch(onFailure);
  }

  async #fate(
    item: PushOutboxItem,
    approvals: readonly ApprovalRequest[],
    now: string,
  ): Promise<ShownFate> {
    const pushClass = pushClassOf(item);
    if (pushClass === "scheduled_reminder")
      return (await this.#options.reminders.read(item.sourceRef))?.status === "scheduled"
        ? STILL_WAITING
        : HANDLED;
    if (pushClass === "mail_reminder")
      return (await this.#content(item, approvals, now)).expired ? HANDLED : STILL_WAITING;
    if (pushClass !== "approval") return STILL_WAITING;
    if (approvals.some(({ id }) => id === item.sourceRef)) return STILL_WAITING;
    const approval = await this.#options.readApproval(item.sourceRef);
    if (!approval) return HANDLED;
    const ranOut = Date.parse(approval.expiresAt) <= Date.parse(now);
    if (approval.status === "pending" && !ranOut) return STILL_WAITING;
    if (!ranOut || approval.status === "approved" || approval.status === "denied") return HANDLED;
    const title = await this.#title(item.threadId);
    if (title === undefined) return HANDLED;
    return {
      now: "expired",
      since: approval.expiresAt,
      build: (locale) => ({
        title: PUSH_TEXT[locale].approvalExpired,
        body: approvalBody(approval, title) ?? PUSH_TEXT[locale].untitled,
        landing: { to: "approval", approvalRequestId: approval.id },
        lang: locale,
      }),
    };
  }

  async #place(
    item: PushOutboxItem,
    contentOf: (item: PushOutboxItem) => Promise<Content>,
    accountLocale: PushLocale | null,
    onlyOn: string | null,
  ): Promise<boolean> {
    const placement = this.#options.placement;
    if (!placement) return false;
    try {
      const content = await contentOf(item);
      if (content.expired) return false;
      const built = content.build(accountLocale ?? "en");
      return placement.place(
        {
          id: pushTopic(item.sourceKey),
          kind: item.kind,
          title: clip(built.title, MAC_TITLE_BYTES),
          body: clip(built.body, MAC_BODY_BYTES),
          homeKey: item.threadId,
          createdAt: item.createdAt,
        },
        Date.parse(item.expiresAt),
        onlyOn,
      );
    } catch (error) {
      this.#options.onFailure(error);
      return false;
    }
  }

  async settled(ids: readonly string[]): Promise<readonly string[]> {
    const wanted = new Set(ids);
    if (wanted.size === 0) return [];
    const { ownerId, agentId, store } = this.#options;
    const now = this.#options.now();
    const since = new Date(Date.parse(now) - PUSH_TOTAL_LIFE_MS).toISOString();
    const recent = await store.listRecent({ ownerId, agentId, since, limit: SETTLED_LOOKUP_LIMIT });
    const approvals = await this.#options.listApprovals();
    const settled = [
      ...ids.filter(isOverSystemNotice),
      ...((await this.#options.companion?.settledRequests(ids)) ?? []),
    ];
    for (const item of recent) {
      const id = pushTopic(item.sourceKey);
      if (!wanted.has(id)) continue;
      if (Date.parse(now) >= Date.parse(item.expiresAt)) {
        settled.push(id);
        continue;
      }
      try {
        if ((await this.#content(item, approvals, now)).expired) settled.push(id);
      } catch (error) {
        this.#options.onFailure(error);
      }
    }
    return settled;
  }

  async #deferred(
    item: PushOutboxItem,
    now: string,
    gated: Map<string, boolean>,
    decisions: Map<string, PushGateDecision>,
  ): Promise<boolean> {
    const known = gated.get(item.sourceKey);
    if (known !== undefined) return known;
    const { ownerId, agentId, store } = this.#options;
    const pushClass = pushClassOf(item);
    if (PUSH_RULE_PROTECTED_CLASSES.includes(pushClass)) {
      gated.set(item.sourceKey, false);
      return false;
    }
    const readPushRules = this.#options.readPushRules;
    let decision: PushGateDecision = DELIVER_UNGATED;
    if (readPushRules) {
      const cached = decisions.get(pushClass);
      if (cached) decision = cached;
      else {
        try {
          decision = (this.#options.gate ?? DEFAULT_GATE).decide({
            pushClass,
            now,
            timeZone: this.#options.timeZone.current(),
            rules: await readPushRules(),
          });
        } catch {
          decision = { action: "deliver", failed: true };
        }
        decisions.set(pushClass, decision);
      }
    }
    if (decision.action === "deliver") {
      if (decision.failed) this.#options.onGateFailure?.({ sourceKey: item.sourceKey });
      gated.set(item.sourceKey, false);
      return false;
    }
    const lifeEnd = Date.parse(item.createdAt) + PUSH_TOTAL_LIFE_MS;
    const expiresAt = new Date(
      Math.min(
        Math.max(Date.parse(item.expiresAt), Date.parse(decision.until) + PUSH_DEFER_EXTENSION_MS),
        lifeEnd,
      ),
    ).toISOString();
    let stored = false;
    try {
      stored = await store.deferItem({
        ownerId,
        agentId,
        sourceKey: item.sourceKey,
        deferUntil: decision.until,
        expiresAt,
        ruleRefs: decision.ruleRefs,
        now,
      });
    } catch {
      this.#options.onGateFailure?.({ sourceKey: item.sourceKey });
    }
    gated.set(item.sourceKey, stored);
    return stored;
  }

  async #content(
    item: PushOutboxItem,
    approvals: readonly ApprovalRequest[],
    now: string,
  ): Promise<Content> {
    if (pushClassOf(item) === "her_words") {
      const message = item.threadId
        ? await this.#options.readMessage(item.threadId, item.sourceRef)
        : undefined;
      if (!message || message.internal === true) return { expired: true };
      const hidden = !isModelVisible(message.dataClassification);
      const said = hidden ? undefined : (await message.readText())?.trim();
      if (!hidden && !said) return { expired: true };
      const text = plainChatText(said ?? "");
      const landing: PushLanding = {
        to: "message",
        messageId: item.sourceRef,
        ...(await this.#whereabouts(item.threadId as string)),
      };
      return {
        expired: false,
        build: (locale) => ({
          title: PUSH_TEXT[locale].herWords,
          body: hidden ? PUSH_TEXT[locale].privateMessage : text || PUSH_TEXT[locale].untitled,
          landing,
          lang: locale,
        }),
      };
    }
    if (item.kind === "reminder" && item.sourceKey.startsWith("proactive:")) {
      const mail = await this.#options.proactive?.content(item.sourceRef);
      if (!mail) return { expired: true };
      return {
        expired: false,
        build: (locale) => {
          const text = PUSH_TEXT[locale];
          const lines = [
            mail.dueAt ? `${mail.text}\n${this.#formatTime(mail.dueAt, locale)}` : mail.text,
            ...(mail.more > 0 ? [text.mailMore(mail.more)] : []),
          ];
          return {
            title: mail.result === "check" ? text.mailCheck : text.mailAct,
            body: lines.join("\n"),
            landing: { to: "tasks" },
            lang: locale,
          };
        },
      };
    }
    if (item.kind === "reminder") {
      const reminder = await this.#options.reminders.read(item.sourceRef);
      if (
        !reminder ||
        reminder.status !== "scheduled" ||
        !item.sourceKey.endsWith(`:${reminder.remindAt}`)
      )
        return { expired: true };
      const [memory] = await this.#options.memories.readMany({
        ownerId: this.#options.ownerId,
        agentId: this.#options.agentId,
        memoryIds: [reminder.memoryId],
      });
      if (!memory || memory.status !== "active") return { expired: true };
      const hidden = !isModelVisible(memory.dataClassification);
      const text = hidden
        ? undefined
        : (await this.#options.readMemoryText(memory))?.replace(/\s+/gu, " ").trim();
      if (!hidden && !text) return { expired: true };
      return {
        expired: false,
        build: (locale) => ({
          title: PUSH_TEXT[locale].reminder,
          body: hidden
            ? PUSH_TEXT[locale].privateReminder
            : `${text}\n${this.#formatTime(reminder.dueAt, locale)}`,
          landing: { to: "tasks" },
          lang: locale,
        }),
      };
    }
    if (item.kind === "approval") {
      const approval = approvals.find(({ id }) => id === item.sourceRef);
      if (!approval || Date.parse(approval.expiresAt) <= Date.parse(now)) return { expired: true };
      const title = await this.#title(item.threadId);
      if (title === undefined) return { expired: true };
      const risk =
        "finalRisk" in approval ? (approval as { finalRisk: RiskLevel }).finalRisk : undefined;
      const { display } = approval as GovernedApprovalRequest;
      const handsOver = approvalHandsOver(display);
      return {
        expired: false,
        build: (locale) => ({
          title: handsOver
            ? PUSH_TEXT[locale].handOver
            : risk
              ? `${PUSH_TEXT[locale].approval} · ${PUSH_TEXT[locale].risk[risk]}`
              : PUSH_TEXT[locale].approval,
          body: approvalBody(approval, title) ?? PUSH_TEXT[locale].untitled,
          landing: { to: "approval", approvalRequestId: approval.id },
          lang: locale,
        }),
      };
    }
    const title = await this.#title(item.threadId);
    if (title === undefined) return { expired: true };
    const landing: PushLanding = item.threadId
      ? { to: "run", runId: item.sourceRef, ...(await this.#whereabouts(item.threadId)) }
      : { to: "tasks" };
    const unconfirmed = item.sourceKey.endsWith(":failed:unconfirmed");
    const failed = unconfirmed || item.sourceKey.endsWith(":failed");
    return {
      expired: false,
      build: (locale) => ({
        title: unconfirmed
          ? PUSH_TEXT[locale].unconfirmed
          : failed
            ? PUSH_TEXT[locale].failed
            : PUSH_TEXT[locale].completed,
        body: title ?? PUSH_TEXT[locale].untitled,
        landing,
        lang: locale,
      }),
    };
  }

  async #whereabouts(
    threadId: string,
  ): Promise<{ readonly threadId: string; readonly projectId?: string }> {
    const projectId = await this.#options.projectOfThread(threadId);
    return { threadId, ...(projectId === null ? {} : { projectId }) };
  }

  async #title(threadId: string | null): Promise<string | null | undefined> {
    if (!threadId) return null;
    const thread = await this.#options.threadTitle(threadId);
    return thread ? thread.title : undefined;
  }

  #formatTime(at: string, locale: PushLocale): string {
    return new Intl.DateTimeFormat(locale, {
      timeZone: this.#options.timeZone.current(),
      month: "numeric",
      day: "numeric",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(at));
  }
}
