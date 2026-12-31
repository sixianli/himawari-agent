import { randomInt } from "node:crypto";
import type {
  ChatAppAccount,
  ChatAppAdapter,
  ChatAppConnectionRecord,
  ChatAppConnectionStatus,
  ChatAppStorePort,
  ProactiveSealPort,
} from "@himawari-agent/application";
import {
  type DeviceChatApp,
  type DeviceChatAppDetail,
  LineChatApp,
} from "@himawari-agent/platform-node";

export const PAIRING_MINUTES = 10;
export const CHAT_APPS_PREFIX = "/api/chat-apps/v1";
const PAIRING_WORD = "绑定";
const PAIRING_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const PAIRING_CHARACTERS = 8;
const LIVE_READ_MS = 5_000;

export interface ChatAppState {
  readonly account: ChatAppAccount;
  readonly owner: string | null;
  readonly pairing: { readonly code: string; readonly expiresAt: string } | null;
}

export interface ChatAppConnected {
  readonly adapter: ChatAppAdapter;
  readonly record: ChatAppConnectionRecord;
  readonly state: ChatAppState;
}

export type ChatAppConnectResult =
  | { readonly kind: "started"; readonly app: DeviceChatAppDetail }
  | { readonly kind: "refused_credentials" | "unreachable" };

type Scope = Omit<Parameters<ProactiveSealPort["open"]>[0], "ref">;

export interface ProductionChatAppConnectionsOptions {
  readonly scope: Scope;
  readonly adapters: readonly ChatAppAdapter[];
  readonly store: ChatAppStorePort;
  readonly seal: ProactiveSealPort;
  readonly publicOrigin: string;
  readonly now: () => string;
}

export function productionChatAppAdapters(): readonly ChatAppAdapter[] {
  return [new LineChatApp()];
}

function newPairingCode(): string {
  const letters = Array.from(
    { length: PAIRING_CHARACTERS },
    () => PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)],
  ).join("");
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}

export function pairingMessage(code: string): string {
  return `${PAIRING_WORD} ${code}`;
}

export class ProductionChatAppConnections {
  readonly #options: ProductionChatAppConnectionsOptions;
  readonly #adapters: ReadonlyMap<string, ChatAppAdapter>;
  readonly #queues = new Map<string, Promise<unknown>>();

  constructor(options: ProductionChatAppConnectionsOptions) {
    this.#options = options;
    this.#adapters = new Map(options.adapters.map((adapter) => [adapter.name, adapter]));
  }

  adapter(app: string): ChatAppAdapter | undefined {
    return this.#adapters.get(app);
  }

  exclusive<T>(app: string, task: () => Promise<T>): Promise<T> {
    const next = (this.#queues.get(app) ?? Promise.resolve()).then(task, task);
    this.#queues.set(
      app,
      next.catch(() => undefined),
    );
    return next;
  }

  async all(): Promise<readonly ChatAppConnected[]> {
    const records = await this.#options.store.listConnections(this.#options.scope);
    const open = await Promise.all(records.map((record) => this.#open(record)));
    return open.filter((entry): entry is ChatAppConnected => entry !== undefined);
  }

  async read(app: string): Promise<ChatAppConnected | undefined> {
    const records = await this.#options.store.listConnections(this.#options.scope);
    const record = records.find((candidate) => candidate.app === app);
    return record ? this.#open(record) : undefined;
  }

  async #open(record: ChatAppConnectionRecord): Promise<ChatAppConnected | undefined> {
    const adapter = this.#adapters.get(record.app);
    if (!adapter) return undefined;
    const text = await this.#options.seal.open({ ...this.#options.scope, ref: record.stateRef });
    return text === undefined
      ? undefined
      : { adapter, record, state: JSON.parse(text) as ChatAppState };
  }

  async save(
    app: string,
    status: ChatAppConnectionStatus,
    state: ChatAppState,
    connectedAt: string | null,
  ): Promise<void> {
    const { scope, store, seal } = this.#options;
    const now = this.#options.now();
    const stateRef = await seal.seal({
      ...scope,
      text: JSON.stringify(state),
      at: now,
      dataClassification: "restricted",
    });
    const unused = await store.saveConnection({
      ...scope,
      app,
      status,
      stateRef,
      connectedAt,
      now,
    });
    await seal.release({ ...scope, refs: unused });
  }

  async markSignedOut(app: string): Promise<void> {
    await this.exclusive(app, async () => {
      const connected = await this.read(app);
      if (connected?.record.status !== "connected") return;
      await this.save(app, "needs_reconnect", connected.state, connected.record.connectedAt);
    });
  }

  async bindOwner(app: string, owner: string, text: string): Promise<boolean> {
    const connected = await this.read(app);
    const pairing = connected?.state.pairing;
    if (!connected || !pairing || connected.state.owner !== null) return false;
    if (Date.parse(pairing.expiresAt) <= Date.parse(this.#options.now())) return false;
    if (text.trim().toUpperCase() !== pairingMessage(pairing.code)) return false;
    await this.save(
      app,
      "connected",
      { ...connected.state, owner, pairing: null },
      this.#options.now(),
    );
    return true;
  }

  async list(): Promise<readonly DeviceChatApp[]> {
    const records = await this.#options.store.listConnections(this.#options.scope);
    return this.#options.adapters.map((adapter) => ({
      name: adapter.name,
      title: adapter.title,
      status: records.find(({ app }) => app === adapter.name)?.status ?? "not_connected",
    }));
  }

  async detail(app: string, signal: AbortSignal): Promise<DeviceChatAppDetail | undefined> {
    const adapter = this.#adapters.get(app);
    if (!adapter) return undefined;
    const connected = await this.exclusive(app, () => this.#withFreshPairing(app));
    const base = {
      name: adapter.name,
      title: adapter.title,
      fields: adapter.fields,
      setupUrl: adapter.setupUrl,
    };
    if (!connected) return { ...base, status: "not_connected" };
    const { account, owner, pairing } = connected.state;
    const live = AbortSignal.any([signal, AbortSignal.timeout(LIVE_READ_MS)]);
    const [quota, receiving] = await Promise.all([
      adapter.quota && owner !== null
        ? adapter.quota({ account, signal: live }).catch(() => null)
        : null,
      adapter.receiving ? adapter.receiving({ account, signal: live }).catch(() => null) : null,
    ]);
    const openUrl = adapter.openChatUrl(account, pairing ? pairingMessage(pairing.code) : null);
    return {
      ...base,
      status: connected.record.status,
      ...(pairing
        ? { pairing: { message: pairingMessage(pairing.code), expiresAt: pairing.expiresAt } }
        : {}),
      ...(openUrl === null ? {} : { openUrl }),
      ...(receiving === null ? {} : { receiving }),
      ...(quota && quota.limit !== null
        ? { messagesLeft: Math.max(0, quota.limit - quota.used) }
        : {}),
    };
  }

  async #withFreshPairing(app: string): Promise<ChatAppConnected | undefined> {
    const connected = await this.read(app);
    const pairing = connected?.state.pairing;
    if (!connected || !pairing) return connected;
    if (Date.parse(pairing.expiresAt) > Date.parse(this.#options.now())) return connected;
    await this.save(
      app,
      connected.record.status,
      { ...connected.state, pairing: this.#pairing() },
      null,
    );
    return this.read(app);
  }

  #pairing(): NonNullable<ChatAppState["pairing"]> {
    return {
      code: newPairingCode(),
      expiresAt: new Date(Date.parse(this.#options.now()) + PAIRING_MINUTES * 60_000).toISOString(),
    };
  }

  async connect(
    app: string,
    fields: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<ChatAppConnectResult | undefined> {
    const adapter = this.#adapters.get(app);
    if (!adapter) return undefined;
    const result = await this.exclusive(app, async () => {
      const outcome = await adapter.connect({
        fields,
        receiveUrl: `${this.#options.publicOrigin}${CHAT_APPS_PREFIX}/${app}/webhook`,
        signal,
      });
      if (outcome.kind === "refused_credentials" || outcome.kind === "unreachable") return outcome;
      await this.save(
        app,
        "waiting_for_owner",
        {
          account: outcome.account,
          owner: null,
          pairing: this.#pairing(),
        },
        null,
      );
      return null;
    });
    if (result) return result;
    const detail = await this.detail(app, signal);
    return detail ? { kind: "started", app: detail } : undefined;
  }

  async disconnectAll(signal: AbortSignal): Promise<void> {
    for (const app of this.#adapters.keys()) await this.disconnect(app, signal);
  }

  async disconnect(app: string, signal: AbortSignal): Promise<boolean | undefined> {
    if (!this.#adapters.has(app)) return undefined;
    return this.exclusive(app, async () => {
      const { scope, store, seal } = this.#options;
      const connected = await this.read(app);
      if (connected?.adapter.disconnect)
        await connected.adapter
          .disconnect({
            account: connected.state.account,
            signal: AbortSignal.any([signal, AbortSignal.timeout(LIVE_READ_MS)]),
          })
          .catch(() => undefined);
      const refs = await store.removeConnection({ ...scope, app });
      await seal.release({ ...scope, refs });
      return refs.length > 0;
    });
  }
}
