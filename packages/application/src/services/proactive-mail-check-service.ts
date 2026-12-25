import type { RunId } from "@himawari-agent/domain";
import type { DataClassification } from "../ports/common.js";
import type { ModelPort } from "../ports/intelligence.js";
import type { OwnerRuleStorePort } from "../ports/owner-rules.js";
import type { OwnerTimeZoneReader } from "../ports/owner-time-zones.js";
import {
  type ProactiveConnection,
  type ProactiveCounts,
  type ProactiveDecision,
  type ProactiveMailOutgoing,
  ProactiveMailPermissionError,
  type ProactiveMailReader,
  type ProactiveMailSearchPage,
  type ProactiveMailSender,
  type ProactiveProcessedMessage,
  type ProactiveScope,
  type ProactiveSealPort,
  ProactiveSourceUnauthorizedError,
  type ProactiveStorePort,
  type ProactiveVerdict,
} from "../ports/proactive-checks.js";
import {
  LEGACY_ACCOUNT_KEY,
  mailItem,
  mailOf,
  type ProactiveMail,
} from "../ports/proactive-sources.js";
import type { ClockPort, IdGeneratorPort } from "../ports/system.js";
import type { RuleRecord } from "../rules/rule-book.js";
import { ruleRef } from "../rules/rule-ref.js";
import { enforceableOwnerRule, parseOwnerRuleParameters } from "../rules/rule-types.js";
import { ownerLocalTimestamp } from "./owner-day.js";
import { mustNotifyHitIds, wholeThreadHitIds } from "./proactive-rules.js";

const LOOKBACK_MS = 3 * 24 * 3_600_000;

export const MAIL_INBOX_SOURCE_KIND = "mail";

export interface ProactiveModelAuthority {
  readonly runId: RunId;
  readonly inputRef: string;
  readonly allowedDisclosureRef: string;
  readonly secretHandleRefs: readonly string[];
  release(): Promise<void>;
}

export interface ProactiveModelInvoker {
  readonly model: ModelPort;
  readonly modelRef: string;
  prepare(input: {
    readonly invocationId: string;
    readonly prompt: string;
    readonly deadlineAt: string;
    readonly dataClassification: DataClassification;
  }): Promise<ProactiveModelAuthority>;
  readOutput(payloadRef: string): Promise<string>;
  release(payloadRefs: readonly string[]): Promise<void>;
}

export interface MailInboxPort {
  submit(input: {
    readonly sourceKind: string;
    readonly sourceRef: string;
    readonly sourceVersion: string;
    readonly summary: string;
    readonly externalContent: true;
  }): Promise<{ readonly accepted: boolean }>;
}

export interface ProactiveMailCheckOptions {
  readonly scope: ProactiveScope;
  readonly store: ProactiveStorePort;
  readonly seal: ProactiveSealPort;
  readonly reader: ProactiveMailReader;
  readonly sender?: ProactiveMailSender;
  readonly inbox: MailInboxPort;
  readonly perCheckMs: number;
  readonly timeZone: OwnerTimeZoneReader;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly ownerRules?: readonly RuleRecord[];
  readonly ownerRuleStore?: Pick<OwnerRuleStorePort, "list">;
  readonly onReadFailed?: (failure: ProactiveMailReadFailure) => void;
}

export type InboxReread =
  | { readonly kind: "found"; readonly summary: string }
  | { readonly kind: "gone" }
  | { readonly kind: "unreadable" };

export interface ProactiveMailReadFailure {
  readonly source: string;
  readonly operation: "thread" | "message" | "search" | "send";
  readonly attempts: number;
  readonly error: unknown;
}

const ON_DEMAND_ATTEMPTS = 2;
const UNAUTHORIZED = Symbol("unauthorized");
const FAILED = Symbol("failed");

const EMPTY_COUNTS: ProactiveCounts = Object.freeze({
  fetched: 0,
  skipped: 0,
  judged: 0,
  act: 0,
  know: 0,
  check: 0,
  ignore: 0,
  floorRaised: 0,
  pushed: 0,
});

export interface MailAccount {
  readonly key: string;
  readonly email: string;
  readonly status: ProactiveConnection["status"];
  readonly isDefault: boolean;
}

interface UsableAccount {
  readonly connection: ProactiveConnection;
  readonly email: string;
}

function scopedMessageId(accountKey: string, id: string): string {
  return accountKey === LEGACY_ACCOUNT_KEY ? id : `${accountKey}:${id}`;
}

type Processed = Omit<
  ProactiveProcessedMessage,
  "reviewedAt" | "ownerRating" | "decisionId" | "processedAt"
> & { readonly receivedAt: string };

interface OwnerMailRule {
  readonly record: RuleRecord;
  readonly summary: string;
}

export function mailInboxSummary(
  item: ProactiveMail,
  rules: readonly string[],
  timeZone: string,
  account?: string,
): string {
  return [
    `邮件 ${item.messageId}（邮件串 ${item.threadId}）`,
    account ? `收件邮箱：${account}` : "",
    `发件人：${item.from}`,
    `标题：${item.subject}`,
    `收到：${ownerLocalTimestamp(item.receivedAt, timeZone)}`,
    ...rules.map((summary) => `主人立过的规则命中：${summary}`),
    item.attachments.length > 0
      ? `附件：${item.attachments.map(({ filename }) => filename).join("、")}`
      : "",
    `开头：${item.snippet}`,
  ]
    .filter((line) => line.length > 0)
    .join("\n");
}

export function mailInboxHeadline(
  summary: string,
): { readonly from: string; readonly subject: string } | null {
  const found = /^邮件 \S+（邮件串 .*?发件人：(.*?)\s标题：(.*?)\s收到：/su.exec(summary);
  return found ? { from: (found[1] ?? "").trim(), subject: (found[2] ?? "").trim() } : null;
}

export type FlatMailFetchResult =
  | {
      readonly kind: "items";
      readonly items: readonly ProactiveMail[];
      readonly cursor: string | null;
    }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "failed"; readonly step: string };

export interface FlatMailReader {
  readonly source: ProactiveMailReader["source"];
  readonly thread?:
    | ((
        input: Parameters<NonNullable<ProactiveMailReader["thread"]>>[0],
      ) => Promise<readonly ProactiveMail[] | undefined>)
    | undefined;
  readonly message?:
    | ((
        input: Parameters<NonNullable<ProactiveMailReader["message"]>>[0],
      ) => Promise<ProactiveMail | undefined>)
    | undefined;
  readonly search?:
    | ((
        input: Parameters<NonNullable<ProactiveMailReader["search"]>>[0],
      ) => Promise<ProactiveMailSearchPage<ProactiveMail>>)
    | undefined;
  fetch(input: Parameters<ProactiveMailReader["fetch"]>[0]): Promise<FlatMailFetchResult>;
}

export function flatMailReader(reader: ProactiveMailReader): FlatMailReader {
  return {
    source: reader.source,
    get thread() {
      const thread = reader.thread;
      if (thread === undefined) return undefined;
      return async (input: Parameters<NonNullable<FlatMailReader["thread"]>>[0]) =>
        (await thread(input))?.map(mailOf);
    },
    get message() {
      const message = reader.message;
      if (message === undefined) return undefined;
      return async (input: Parameters<NonNullable<FlatMailReader["message"]>>[0]) => {
        const item = await message(input);
        return item ? mailOf(item) : undefined;
      };
    },
    get search() {
      const search = reader.search;
      if (search === undefined) return undefined;
      return async (input: Parameters<NonNullable<FlatMailReader["search"]>>[0]) => {
        const page = await search(input);
        return { items: page.items.map(mailOf), nextPageToken: page.nextPageToken };
      };
    },
    async fetch(input) {
      const fetched = await reader.fetch(input);
      return fetched.kind === "items" ? { ...fetched, items: fetched.items.map(mailOf) } : fetched;
    },
  };
}

export function mailReader(flat: FlatMailReader): ProactiveMailReader {
  return {
    source: flat.source,
    get thread() {
      const thread = flat.thread;
      if (thread === undefined) return undefined;
      return async (input: Parameters<NonNullable<ProactiveMailReader["thread"]>>[0]) =>
        (await thread(input))?.map(mailItem);
    },
    get message() {
      const message = flat.message;
      if (message === undefined) return undefined;
      return async (input: Parameters<NonNullable<ProactiveMailReader["message"]>>[0]) => {
        const item = await message(input);
        return item ? mailItem(item) : undefined;
      };
    },
    get search() {
      const search = flat.search;
      if (search === undefined) return undefined;
      return async (input: Parameters<NonNullable<ProactiveMailReader["search"]>>[0]) => {
        const page = await search(input);
        return { items: page.items.map(mailItem), nextPageToken: page.nextPageToken };
      };
    },
    async fetch(input) {
      const fetched = await flat.fetch(input);
      return fetched.kind === "items"
        ? { ...fetched, items: fetched.items.map(mailItem) }
        : fetched;
    },
  };
}

export class ProactiveMailCheckService {
  readonly #options: ProactiveMailCheckOptions;

  constructor(options: ProactiveMailCheckOptions) {
    this.#options = options;
  }

  async run(): Promise<ProactiveDecision | undefined> {
    return (await this.runAll())[0];
  }

  async runAll(): Promise<readonly ProactiveDecision[]> {
    const { store, scope, reader } = this.#options;
    const settings = await store.readSettings(scope);
    if (!settings.enabled) return [];
    const connections = (await store.listConnections({ ...scope, source: reader.source })).filter(
      ({ status }) => status === "connected",
    );
    const decisions: ProactiveDecision[] = [];
    for (const connection of connections) {
      const startedAt = this.#options.clock.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.#options.perCheckMs);
      try {
        decisions.push(
          await this.#check(connection, connections.length > 1, startedAt, controller.signal),
        );
      } finally {
        clearTimeout(timer);
      }
    }
    return decisions;
  }

  async accounts(): Promise<readonly MailAccount[]> {
    const { store, scope, reader, seal } = this.#options;
    const connections = await store.listConnections({ ...scope, source: reader.source });
    const accounts: MailAccount[] = [];
    for (const connection of connections) {
      const email = await seal.open({ ...scope, ref: connection.accountRef });
      if (email)
        accounts.push({
          key: connection.accountKey,
          email,
          status: connection.status,
          isDefault: connection.isDefault,
        });
    }
    return accounts;
  }

  async #candidates(
    account: string | undefined,
  ): Promise<
    | { readonly kind: "accounts"; readonly list: readonly UsableAccount[] }
    | { readonly kind: "not_connected" }
    | { readonly kind: "unknown_account"; readonly available: readonly string[] }
  > {
    const { store, scope, reader, seal } = this.#options;
    const connections = await store.listConnections({ ...scope, source: reader.source });
    const opened: UsableAccount[] = [];
    for (const connection of connections) {
      const email = await seal.open({ ...scope, ref: connection.accountRef });
      opened.push({ connection, email: email ?? connection.accountKey });
    }
    if (account !== undefined) {
      const wanted = account.trim().toLowerCase();
      const match = opened.find(({ email }) => email.toLowerCase() === wanted);
      if (!match) return { kind: "unknown_account", available: opened.map(({ email }) => email) };
      return match.connection.status === "connected"
        ? { kind: "accounts", list: [match] }
        : { kind: "not_connected" };
    }
    const usable = opened.filter(({ connection }) => connection.status === "connected");
    return usable.length === 0 ? { kind: "not_connected" } : { kind: "accounts", list: usable };
  }

  async #tokenOf(entry: UsableAccount): Promise<string | undefined> {
    return this.#options.seal.open({ ...this.#options.scope, ref: entry.connection.tokenRef });
  }

  async #markExpired(entry: UsableAccount): Promise<void> {
    await this.#options.store.markConnection({
      ...this.#options.scope,
      source: this.#options.reader.source,
      accountKey: entry.connection.accountKey,
      status: "needs_reconnect",
      cursor: null,
      now: this.#options.clock.now(),
    });
  }

  async readThread(
    threadId: string,
    signal: AbortSignal,
    account?: string,
  ): Promise<
    | {
        readonly kind: "thread";
        readonly mails: readonly ProactiveMail[];
        readonly account: string;
      }
    | { readonly kind: "not_connected" | "not_found" | "unsupported" | "failed" }
    | { readonly kind: "unknown_account"; readonly available: readonly string[] }
  > {
    const thread = this.#options.reader.thread;
    if (!thread) return { kind: "unsupported" };
    const candidates = await this.#candidates(account);
    if (candidates.kind !== "accounts") return candidates;
    let outcome: "not_connected" | "not_found" | "failed" = "not_connected";
    for (const entry of candidates.list) {
      const token = await this.#tokenOf(entry);
      if (!token) continue;
      const items = await this.#onDemand("thread", signal, entry, () =>
        thread({ token, threadId, signal }),
      );
      if (items === UNAUTHORIZED) continue;
      if (items === FAILED) {
        outcome = "failed";
        continue;
      }
      if (items === undefined || items.length === 0) {
        if (outcome === "not_connected") outcome = "not_found";
        continue;
      }
      return { kind: "thread", mails: items.map(mailOf), account: entry.email };
    }
    return { kind: outcome };
  }

  async rereadForInbox(sourceRef: string, signal: AbortSignal): Promise<InboxReread> {
    const { store, scope, reader } = this.#options;
    const message = reader.message;
    if (!message) return { kind: "unreadable" };
    const candidates = await this.#candidates(undefined);
    if (candidates.kind !== "accounts") return { kind: "unreadable" };
    const keyed = candidates.list.filter(({ connection }) =>
      sourceRef.startsWith(`${connection.accountKey}:`),
    );
    if (keyed.length === 0 && sourceRef.includes(":")) return { kind: "unreadable" };
    const multiple = (await store.listConnections({ ...scope, source: reader.source })).length > 1;
    let readable = true;
    for (const entry of keyed.length > 0 ? keyed : candidates.list) {
      const messageId =
        keyed.length > 0 ? sourceRef.slice(entry.connection.accountKey.length + 1) : sourceRef;
      const token = await this.#tokenOf(entry);
      const item = token
        ? await this.#onDemand("message", signal, entry, () =>
            message({ token, messageId, signal }),
          )
        : FAILED;
      if (item === UNAUTHORIZED || item === FAILED) {
        readable = false;
        continue;
      }
      if (!item) continue;
      return {
        kind: "found",
        summary: this.#inboxSummary(
          mailOf(item),
          await this.#ownerRules(),
          multiple ? entry.email : undefined,
        ),
      };
    }
    return { kind: readable ? "gone" : "unreadable" };
  }

  #inboxSummary(
    item: ProactiveMail,
    rules: readonly OwnerMailRule[],
    account: string | undefined,
  ): string {
    const records = rules.map(({ record }) => record);
    const hits = new Set([...mustNotifyHitIds(item, records), ...wholeThreadHitIds(item, records)]);
    return mailInboxSummary(
      item,
      rules
        .filter(({ record }) => hits.has(ruleRef(record.id, record.revision)))
        .map(({ summary }) => summary),
      this.#options.timeZone.current(),
      account,
    );
  }

  async searchMail(
    query: string,
    limit: number,
    signal: AbortSignal,
    account?: string,
    pageToken?: string,
  ): Promise<
    | {
        readonly kind: "found";
        readonly mails: readonly ProactiveMail[];
        readonly mailAccounts: readonly string[];
        readonly searchedAccounts: readonly string[];
        readonly unavailableAccounts: readonly string[];
        readonly more: readonly { readonly account: string; readonly pageToken: string }[];
      }
    | { readonly kind: "not_connected" | "unsupported" | "failed" }
    | { readonly kind: "unknown_account"; readonly available: readonly string[] }
  > {
    const search = this.#options.reader.search;
    if (!search) return { kind: "unsupported" };
    const candidates = await this.#candidates(account);
    if (candidates.kind !== "accounts") return candidates;
    const mails: ProactiveMail[] = [];
    const mailAccounts: string[] = [];
    const searchedAccounts: string[] = [];
    const unavailableAccounts: string[] = [];
    const more: { account: string; pageToken: string }[] = [];
    let failed = false;
    for (const entry of candidates.list) {
      const token = await this.#tokenOf(entry);
      if (!token) {
        unavailableAccounts.push(entry.email);
        continue;
      }
      const page = await this.#onDemand("search", signal, entry, () =>
        search({ token, query, limit, signal, ...(pageToken ? { pageToken } : {}) }),
      );
      if (page === UNAUTHORIZED) {
        unavailableAccounts.push(entry.email);
        continue;
      }
      if (page === FAILED) {
        failed = true;
        unavailableAccounts.push(entry.email);
        continue;
      }
      searchedAccounts.push(entry.email);
      for (const item of page.items) {
        mails.push(mailOf(item));
        mailAccounts.push(entry.email);
      }
      if (page.nextPageToken) more.push({ account: entry.email, pageToken: page.nextPageToken });
    }
    if (unavailableAccounts.length === candidates.list.length)
      return { kind: failed ? "failed" : "not_connected" };
    return { kind: "found", mails, mailAccounts, searchedAccounts, unavailableAccounts, more };
  }

  async senderAccount(
    account?: string,
  ): Promise<
    | { readonly kind: "account"; readonly email: string; readonly isDefault: boolean }
    | { readonly kind: "not_connected" }
    | { readonly kind: "unknown_account"; readonly available: readonly string[] }
  > {
    const { store, scope, reader } = this.#options;
    if (account === undefined) {
      const connection = await store.readConnection({ ...scope, source: reader.source });
      if (!connection || connection.status !== "connected") return { kind: "not_connected" };
      const email = await this.#options.seal.open({ ...scope, ref: connection.accountRef });
      return email ? { kind: "account", email, isDefault: true } : { kind: "not_connected" };
    }
    const candidates = await this.#candidates(account);
    if (candidates.kind !== "accounts") return candidates;
    const [entry] = candidates.list;
    return entry
      ? { kind: "account", email: entry.email, isDefault: entry.connection.isDefault }
      : { kind: "not_connected" };
  }

  async sendMail(
    mail: ProactiveMailOutgoing,
    signal: AbortSignal,
    account?: string,
  ): Promise<
    | {
        readonly kind: "sent";
        readonly messageId: string;
        readonly threadId: string;
        readonly account: string;
      }
    | { readonly kind: "not_connected" | "unsupported" | "needs_permission" | "failed" }
    | { readonly kind: "unknown_account"; readonly available: readonly string[] }
  > {
    const { store, scope, reader, sender } = this.#options;
    if (!sender) return { kind: "unsupported" };
    let entry: UsableAccount;
    if (account === undefined) {
      const connection = await store.readConnection({ ...scope, source: reader.source });
      if (!connection || connection.status !== "connected") return { kind: "not_connected" };
      const email = await this.#options.seal.open({ ...scope, ref: connection.accountRef });
      entry = { connection, email: email ?? connection.accountKey };
    } else {
      const candidates = await this.#candidates(account);
      if (candidates.kind !== "accounts") return candidates;
      const [first] = candidates.list;
      if (!first) return { kind: "not_connected" };
      entry = first;
    }
    const token = await this.#tokenOf(entry);
    if (!token) return { kind: "not_connected" };
    try {
      const sent = await sender.send({ token, mail, signal });
      return {
        kind: "sent",
        messageId: sent.messageId,
        threadId: sent.threadId,
        account: entry.email,
      };
    } catch (error) {
      if (error instanceof ProactiveMailPermissionError) return { kind: "needs_permission" };
      if (error instanceof ProactiveSourceUnauthorizedError) {
        await this.#markExpired(entry);
        return { kind: "not_connected" };
      }
      this.#options.onReadFailed?.({
        source: reader.source,
        operation: "send",
        attempts: 1,
        error,
      });
      return { kind: "failed" };
    }
  }

  async #onDemand<T>(
    operation: ProactiveMailReadFailure["operation"],
    signal: AbortSignal,
    entry: UsableAccount,
    work: () => Promise<T>,
  ): Promise<T | typeof UNAUTHORIZED | typeof FAILED> {
    for (let attempts = 1; ; attempts += 1) {
      try {
        return await work();
      } catch (error) {
        if (error instanceof ProactiveSourceUnauthorizedError) {
          await this.#markExpired(entry);
          return UNAUTHORIZED;
        }
        if (attempts >= ON_DEMAND_ATTEMPTS || signal.aborted) {
          this.#options.onReadFailed?.({
            source: this.#options.reader.source,
            operation,
            attempts,
            error,
          });
          return FAILED;
        }
      }
    }
  }

  async #ownerRules(): Promise<readonly OwnerMailRule[]> {
    const rules: OwnerMailRule[] = (this.#options.ownerRules ?? []).map((record) => ({
      record,
      summary: record.source,
    }));
    const store = this.#options.ownerRuleStore;
    if (!store) return rules;
    for (const row of await store.list({ ...this.#options.scope, includeRetired: false })) {
      const record = enforceableOwnerRule(row);
      if (!record) continue;
      rules.push({ record, summary: parseOwnerRuleParameters(row.parameters).summary });
    }
    return rules;
  }

  async #check(
    connection: ProactiveConnection,
    multiple: boolean,
    startedAt: string,
    signal: AbortSignal,
  ) {
    const { store, scope, reader, seal } = this.#options;
    const key = connection.accountKey;
    const scoped = (id: string) => scopedMessageId(key, id);
    const token = await seal.open({ ...scope, ref: connection.tokenRef });
    if (!token) return this.#needsOwner(key, startedAt, "SOURCE_TOKEN_MISSING");
    const accountEmail = multiple
      ? ((await seal.open({ ...scope, ref: connection.accountRef })) ?? key)
      : undefined;
    const fetched = await reader
      .fetch({
        token,
        cursor: connection.cursor,
        since: new Date(Date.parse(startedAt) - LOOKBACK_MS).toISOString(),
        signal,
        unseen: async (messageIds) => {
          const fresh = new Set(
            await store.unprocessed({
              ...scope,
              source: reader.source,
              messageIds: messageIds.map(scoped),
            }),
          );
          return messageIds.filter((id) => fresh.has(scoped(id)));
        },
      })
      .catch(() => ({ kind: "failed" as const, step: signal.aborted ? "timeout" : "read" }));
    if (fetched.kind === "unauthorized")
      return this.#needsOwner(key, startedAt, "SOURCE_UNAUTHORIZED");
    if (fetched.kind === "failed")
      return this.#finish({
        accountKey: key,
        startedAt,
        verdict: "failed",
        reasonCode: `READ_${fetched.step.toUpperCase().replace(/[^A-Z0-9]+/gu, "_")}`.slice(0, 64),
        counts: EMPTY_COUNTS,
        processed: [],
        cursor: null,
      });
    const fresh = new Set(
      await store.unprocessed({
        ...scope,
        source: reader.source,
        messageIds: fetched.items.map(({ id }) => scoped(id)),
      }),
    );
    const items = fetched.items.map(mailOf).filter(({ messageId }) => fresh.has(scoped(messageId)));
    const rules = items.length > 0 ? await this.#ownerRules() : [];
    const processed: Processed[] = [];
    let handed = 0;
    let failed = 0;
    for (const item of items) {
      if (item.categories.includes("spam")) {
        processed.push(this.#skip(item, "category", scoped(item.messageId)));
        continue;
      }
      if (item.sentByOwner) {
        processed.push(this.#skip(item, "own_mail", scoped(item.messageId)));
        continue;
      }
      const submitted = await this.#options.inbox
        .submit({
          sourceKind: MAIL_INBOX_SOURCE_KIND,
          sourceRef: scoped(item.messageId),
          sourceVersion: scoped(item.messageId),
          summary: this.#inboxSummary(item, rules, accountEmail),
          externalContent: true,
        })
        .catch(() => ({ accepted: false }));
      if (!submitted.accepted) {
        failed += 1;
        continue;
      }
      handed += 1;
      processed.push({
        source: item.source,
        messageId: scoped(item.messageId),
        threadId: item.threadId,
        receivedAt: item.receivedAt,
        outcome: "check",
        skipReason: null,
        headerRef: null,
      });
    }
    return this.#finish({
      accountKey: key,
      startedAt,
      verdict: failed > 0 ? "failed" : "silent",
      reasonCode:
        failed > 0 ? "INBOX_SUBMIT_FAILED" : handed > 0 ? "HANDED_TO_INBOX" : "NO_NEW_MAIL",
      counts: {
        ...EMPTY_COUNTS,
        fetched: items.length,
        skipped: processed.length - handed,
        check: handed,
      },
      processed,
      cursor: failed > 0 ? null : fetched.cursor,
    });
  }

  #skip(item: ProactiveMail, reason: Processed["skipReason"], messageId: string): Processed {
    return {
      source: item.source,
      messageId,
      threadId: item.threadId,
      receivedAt: item.receivedAt,
      outcome: "skipped",
      skipReason: reason,
      headerRef: null,
    };
  }

  async #needsOwner(
    accountKey: string,
    startedAt: string,
    reasonCode: string,
  ): Promise<ProactiveDecision> {
    await this.#options.store.markConnection({
      ...this.#options.scope,
      source: this.#options.reader.source,
      accountKey,
      status: "needs_reconnect",
      cursor: null,
      now: startedAt,
    });
    return this.#finish({
      accountKey,
      startedAt,
      verdict: "needs_owner",
      reasonCode,
      counts: EMPTY_COUNTS,
      processed: [],
      cursor: null,
    });
  }

  async #finish(input: {
    readonly accountKey: string;
    readonly startedAt: string;
    readonly verdict: ProactiveVerdict;
    readonly reasonCode: string;
    readonly counts: ProactiveCounts;
    readonly processed: readonly Processed[];
    readonly cursor: string | null;
  }): Promise<ProactiveDecision> {
    const { store, scope, ids, clock } = this.#options;
    const finishedAt = clock.now();
    const decision: ProactiveDecision = Object.freeze({
      id: ids.next("proactive-decision"),
      scenario: this.#options.reader.source,
      checkedAt: input.startedAt,
      counts: Object.freeze({ ...input.counts }),
      verdict: input.verdict,
      reasonCode: input.reasonCode,
      pushSourceKey: null,
      costMicros: 0,
      durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(input.startedAt)),
      ownerRating: null,
      ratedAt: null,
    });
    const result = await store.record({
      ...scope,
      decision,
      inputs: {
        ruleIds: [],
        sourceIds: [],
        floorHits: {},
        memoryInjected: false,
        memoryIds: [],
        usedMemoryIds: [],
        memoryByMail: {},
        memoryRecall: "off",
      },
      modelPayloads: [],
      processed: input.processed,
      insights: [],
      repliedThreads: [],
      push: null,
      accountKey: input.accountKey,
      cursor: input.cursor,
    });
    if (result.releasedRefs.length > 0)
      await this.#options.seal.release({ ...scope, refs: result.releasedRefs });
    return decision;
  }
}
