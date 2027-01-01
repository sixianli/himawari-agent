import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import type {
  AppConnectionProfile,
  AppConnectionScope,
  AppConnectionStorePort,
  PendingAuthorizationStorePort,
} from "@himawari-agent/application";
import {
  auth,
  Client,
  type FetchLike,
  isInputRequiredResult,
  LATEST_PROTOCOL_VERSION,
  type OAuthClientInformationMixed,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { getDomain } from "tldts";
import {
  type AppConfirmation,
  appConfirmationRequest,
  sameConfirmation,
} from "./app-confirmation.js";
import type {
  AppConnectionProfiles,
  AppProfileReading,
  AppWebsite,
} from "./app-connection-profiles.js";
import {
  type DeviceConnection,
  type DeviceConnectionAddOutcome,
  type DeviceConnectionAuthorizationStart,
  type DeviceConnectionOutcome,
  type DeviceConnectionTitles,
  deviceCallbackSchemeOf,
  deviceCallbackState,
} from "./device-api-routes.js";

export const APP_CONNECTIONS_CALLBACK_PATH = "/api/connections/v1/callback";
export const APP_CONNECTIONS_CLIENT_METADATA_PATH = "/api/connections/v1/client.json";
export const APP_CONNECTION_CALLBACK_HOST = "connection-authorization";

const STATE_TTL_MS = 10 * 60_000;
const MAX_PENDING_STATES = 20;
const PENDING_KIND = "app";
const CLIENT_NAME = "Himawari";
const MAX_TOOL_PAGES = 20;
const ADDED_NAME_PREFIX = "app_";
const TITLE_MAXIMUM = 80;
const SERVER_URL_MAXIMUM = 2048;
const PROBE_TIMEOUT_MS = 15_000;
const REVOKE_TIMEOUT_MS = 15_000;
const PUBLIC_CLIENT_AUTH = "none";

export function connectionMark(
  profile: AppConnectionProfile | undefined,
): DeviceConnection["mark"] {
  const light = profile?.light ?? null;
  return light === null ? null : { light, dark: profile?.dark ?? null };
}

function connectionAccess(profile: AppConnectionProfile | undefined): DeviceConnection["access"] {
  const canChange = profile?.canChange ?? null;
  if (canChange === null) return null;
  return canChange ? ["read", "change"] : ["read"];
}

function appNames({ title, titles }: AppConnectionDefinition): readonly string[] {
  return [...new Set([...Object.values(titles ?? {}), title])];
}

export function appWebsites(input: {
  readonly websiteUrls: readonly (string | undefined)[];
  readonly serverUrl: string | undefined;
  readonly signInUrls: readonly (string | undefined)[];
  readonly names: readonly string[];
}): readonly AppWebsite[] {
  const names = new Set(input.names.map((name) => name.toLowerCase().trim()));
  const sameName = ({ hostname }: URL) =>
    names.has(hostname) || names.has(hostname.split(".")[0] ?? hostname);
  const home = (address: string | undefined) => {
    const domain = address === undefined ? null : getDomain(address, { allowPrivateDomains: true });
    return domain === null ? [] : [`https://${domain}/`];
  };
  const hostsUpTo = (address: string | undefined) =>
    home(address).flatMap((site) => {
      const domain = new URL(site).hostname;
      const labels = new URL(address ?? site).hostname.slice(0, -domain.length).split(".");
      return labels.map((_label, from) => `https://${labels.slice(from).join(".")}${domain}/`);
    });
  const own = new Set([
    ...input.websiteUrls.flatMap((address) =>
      address?.startsWith("https://") && URL.canParse(address) ? [new URL(address).href] : [],
    ),
    ...hostsUpTo(input.serverUrl),
  ]);
  const signIn = new Set(input.signInUrls.flatMap(home).filter((address) => !own.has(address)));
  return [
    ...[...own].map((address) => ({ url: new URL(address), own: true })),
    ...[...signIn].map((address) => {
      const url = new URL(address);
      return { url, own: sameName(url) };
    }),
  ];
}

export function isAllowedAppServerUrl(url: URL): boolean {
  const host = url.hostname.replace(/^\[|\]$/gu, "").toLowerCase();
  return (
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.hash === "" &&
    host.length > 0 &&
    isIP(host) === 0 &&
    host !== "localhost" &&
    !host.endsWith(".localhost") &&
    host.includes(".")
  );
}

export interface AppTool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly readOnly: boolean;
  readonly labels?: AppToolLabels;
}

export interface AppToolLabels {
  readonly readOnly: boolean | null;
  readonly destructive: boolean | null;
}

export function appToolTitle(tool: {
  readonly name: string;
  readonly title?: string | undefined;
  readonly annotations?: { readonly title?: string | undefined } | undefined;
}): string {
  const given = (tool.title ?? tool.annotations?.title ?? "").trim();
  if (given) return given;
  const words = tool.name
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

const FIELD_TITLE_LENGTH = 60;
const FIELD_TITLE_DEPTH = 8;

export function schemaTitles(schemas: readonly unknown[]): Readonly<Record<string, string>> {
  const titles = new Map<string, string>();
  const visit = (value: unknown, depth: number): void => {
    if (depth > FIELD_TITLE_DEPTH || typeof value !== "object" || value === null) return;
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, depth + 1);
      return;
    }
    const { properties, items, anyOf, oneOf, allOf } = value as Record<string, unknown>;
    if (typeof properties === "object" && properties !== null)
      for (const [key, property] of Object.entries(properties)) {
        const title = (property as { title?: unknown } | null)?.title;
        if (typeof title === "string" && title.trim() && !titles.has(key))
          titles.set(key, title.trim().slice(0, FIELD_TITLE_LENGTH));
        visit(property, depth + 1);
      }
    for (const nested of [items, anyOf, oneOf, allOf]) visit(nested, depth + 1);
  };
  for (const schema of schemas) visit(schema, 0);
  return Object.fromEntries(titles);
}

export interface AppToolResult {
  readonly content: readonly unknown[];
  readonly isError: boolean;
}

export interface AppToolConfirmation {
  readonly confirmation: AppConfirmation;
}

export class AppConfirmationUnsupportedError extends Error {
  constructor() {
    super("APP_CONFIRMATION_UNSUPPORTED");
    this.name = "AppConfirmationUnsupportedError";
  }
}

export interface AppConnectionDefinition {
  readonly name: string;
  readonly title: string;
  readonly serverUrl: string;
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly titles?: DeviceConnectionTitles;
  readonly websiteUrl?: string;
  readonly signIn?: AppConnectionSignIn;
}

export interface AppConnectionSignIn {
  readonly scope: string;
  readonly parameters: Readonly<Record<string, string>>;
  readonly clientSetupUrl: string;
}

export interface AppConnectionApp {
  readonly name: string;
  readonly title: string;
  readonly serverUrl: string;
  readonly added: boolean;
}

export interface AppConnectionSealPort {
  seal(input: AppConnectionScope & { readonly text: string; readonly at: string }): Promise<string>;
  open(input: AppConnectionScope & { readonly ref: string }): Promise<string | undefined>;
  release(input: AppConnectionScope & { readonly refs: readonly string[] }): Promise<void>;
}

export type AppConnectionOutcome = DeviceConnectionOutcome;

interface Pending {
  readonly name: string;
  readonly deviceId: string;
  readonly callbackScheme: string;
  readonly expiresAt: number;
  verifier?: string;
  discovery?: OAuthDiscoveryState;
  reply?: {
    readonly code: string | null;
    readonly error: string | null;
    readonly iss: string | null;
  };
  outcome?: AppConnectionOutcome;
}

interface SavedGrant {
  readonly tokens?: StoredOAuthTokens;
  readonly discovery?: OAuthDiscoveryState;
}

interface RevocationMetadata {
  readonly revocation_endpoint?: string | undefined;
  readonly revocation_endpoint_auth_methods_supported?: readonly string[] | undefined;
  readonly token_endpoint_auth_methods_supported?: readonly string[] | undefined;
}

interface ResolvedApp {
  readonly definition: AppConnectionDefinition;
  readonly added: boolean;
}

interface ClientHolder {
  readonly fixed: boolean;
  information?: StoredOAuthClientInformation;
}

export interface ProductionAppConnectionsOptions {
  readonly scope: AppConnectionScope;
  readonly store: AppConnectionStorePort;
  readonly pending?: PendingAuthorizationStorePort;
  readonly seal: AppConnectionSealPort;
  readonly definitions: readonly AppConnectionDefinition[];
  readonly publicOrigin: string;
  readonly profiles?: AppConnectionProfiles;
  readonly now: () => string;
  readonly fetch?: FetchLike;
  readonly serverUrlAllowed?: (url: URL) => boolean;
  readonly onFailure?: (failure: { readonly app: string | null; readonly reason: string }) => void;
  readonly onToolsListed?: (app: AppConnectionApp, tools: readonly AppTool[]) => void;
}

export class ProductionAppConnections {
  readonly #options: ProductionAppConnectionsOptions;
  readonly #definitions: ReadonlyMap<string, AppConnectionDefinition>;
  readonly #states = new Map<string, Pending>();
  readonly #finishing = new Map<string, Promise<AppConnectionOutcome>>();
  readonly #fieldTitles = new Map<string, ReadonlyMap<string, Readonly<Record<string, string>>>>();
  readonly #withoutForms = new Set<string>();
  #writes: Promise<void> = Promise.resolve();

  constructor(options: ProductionAppConnectionsOptions) {
    this.#options = options;
    this.#definitions = new Map(
      options.definitions.map((definition) => [definition.name, definition]),
    );
  }

  async restore(): Promise<number> {
    const { pending: store, scope, seal, now } = this.#options;
    if (!store) return 0;
    const at = now();
    const expired = await store.removeExpired({ ...scope, now: at });
    if (expired.length > 0) await seal.release({ ...scope, refs: expired });
    let restored = 0;
    for (const row of await store.list({ ...scope, kind: PENDING_KIND })) {
      const text = await seal.open({ ...scope, ref: row.payloadRef });
      const entry = text === undefined ? undefined : parsePending(text);
      if (!entry || Date.parse(row.expiresAt) <= Date.parse(at)) continue;
      this.#states.set(row.state, entry);
      restored += 1;
    }
    return restored;
  }

  async settled(): Promise<void> {
    await this.#writes;
  }

  get callbackUrl(): string {
    return new URL(APP_CONNECTIONS_CALLBACK_PATH, this.#options.publicOrigin).href;
  }

  get clientMetadataUrl(): string {
    return new URL(APP_CONNECTIONS_CLIENT_METADATA_PATH, this.#options.publicOrigin).href;
  }

  clientMetadataDocument(): Readonly<Record<string, unknown>> {
    return {
      client_id: this.clientMetadataUrl,
      client_name: CLIENT_NAME,
      client_uri: new URL("/", this.#options.publicOrigin).href,
      redirect_uris: [this.callbackUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: PUBLIC_CLIENT_AUTH,
    };
  }

  async definition(name: string): Promise<AppConnectionApp | undefined> {
    const resolved = await this.#resolve(name);
    if (!resolved) return undefined;
    const { definition, added } = resolved;
    return {
      name: definition.name,
      title: definition.title,
      serverUrl: definition.serverUrl,
      added,
    };
  }

  async list(): Promise<readonly DeviceConnection[]> {
    const { scope, store, profiles } = this.#options;
    const known = await profiles?.known();
    const saved = new Map((await store.list(scope)).map((record) => [record.name, record]));
    const added = (await store.listApps(scope)).filter(({ name }) => !this.#definitions.has(name));
    return [
      ...this.#options.definitions.map((definition) => ({ definition, added: false })),
      ...added.map((app) => ({ definition: this.#addedDefinition(app), added: true })),
    ].map(({ definition, added: isAdded }) => {
      const record = saved.get(definition.name);
      const profile = known?.get(definition.name);
      if (record?.status === "connected")
        profiles?.refresh(definition.name, profile?.canChange === null ? undefined : profile, () =>
          this.#readProfile(definition.name),
        );
      if (record === undefined)
        profiles?.refresh(definition.name, profile, async () => ({
          icons: [],
          canChange: null,
          names: appNames(definition),
          websites: appWebsites({
            websiteUrls: [definition.websiteUrl],
            serverUrl: definition.serverUrl,
            signInUrls: [],
            names: appNames(definition),
          }),
        }));
      return {
        name: definition.name,
        title: definition.title,
        ...(definition.titles === undefined ? {} : { titles: definition.titles }),
        status: record?.status ?? "disconnected",
        account: null,
        connectedAt: record?.connectedAt ?? null,
        added: isAdded,
        mark: connectionMark(profile),
        access: connectionAccess(profile),
      };
    });
  }

  async add(input: {
    readonly serverUrl: string;
    readonly title?: string;
    readonly clientId?: string;
    readonly clientSecret?: string;
  }): Promise<DeviceConnectionAddOutcome> {
    let url: URL;
    try {
      url = new URL(input.serverUrl);
    } catch {
      return { outcome: "invalid_address" };
    }
    const allowed = this.#options.serverUrlAllowed ?? isAllowedAppServerUrl;
    if (input.serverUrl.length > SERVER_URL_MAXIMUM || !allowed(url))
      return { outcome: "invalid_address" };
    const ready = this.#options.definitions.find(
      ({ clientId, serverUrl }) => clientId === undefined && serverUrl === url.href,
    );
    if (ready) return this.#addReady(ready, input.clientId, input.clientSecret);
    const probe = await this.#probe(url);
    if (probe.kind === "unreachable") return { outcome: "unreachable" };
    const { scope, store, now } = this.#options;
    const at = now();
    const name = `${ADDED_NAME_PREFIX}${randomBytes(6).toString("hex")}`;
    const title =
      shortTitle(input.title) ??
      (probe.kind === "open" ? shortTitle(probe.title) : undefined) ??
      shortTitle(url.hostname);
    await store.addApp({ ...scope, name, title: title ?? name, serverUrl: url.href, now: at });
    if (input.clientId !== undefined)
      await this.#saveClient(name, typedClient(input.clientId, input.clientSecret));
    if (probe.kind === "open") await this.#saveGrant(name, {}, "connect");
    const listed = (await this.list()).find((entry) => entry.name === name);
    return listed ? { outcome: "added", connection: listed } : { outcome: "unreachable" };
  }

  async #addReady(
    { name }: AppConnectionDefinition,
    clientId: string | undefined,
    secret: string | undefined,
  ): Promise<DeviceConnectionAddOutcome> {
    if (clientId !== undefined) await this.#saveClient(name, typedClient(clientId, secret));
    const connection = (await this.list()).find((entry) => entry.name === name);
    return connection ? { outcome: "added", connection } : { outcome: "unreachable" };
  }

  async remove(name: string): Promise<boolean | undefined> {
    const resolved = await this.#resolve(name);
    if (!resolved?.added) return undefined;
    const { scope, store, seal } = this.#options;
    const refs = await store.removeApp({ ...scope, name });
    if (refs.length > 0) await seal.release({ ...scope, refs });
    return true;
  }

  async begin(input: {
    readonly deviceId: string;
    readonly connection: string;
    readonly callbackScheme: string;
  }): Promise<DeviceConnectionAuthorizationStart | undefined> {
    const resolved = await this.#resolve(input.connection);
    if (!resolved) return undefined;
    const { definition } = resolved;
    const state = this.#issueState({
      name: definition.name,
      deviceId: input.deviceId,
      callbackScheme: input.callbackScheme,
    });
    const pending = this.#states.get(state);
    if (!pending) return undefined;
    let authorizationUrl: URL | undefined;
    const provider = this.#provider(definition, await this.#client(definition), {
      state,
      pending,
      redirect: (url) => {
        for (const [key, value] of Object.entries(definition.signIn?.parameters ?? {}))
          url.searchParams.set(key, value);
        authorizationUrl = url;
      },
    });
    let result: Awaited<ReturnType<typeof auth>>;
    try {
      result = await auth(provider, {
        serverUrl: definition.serverUrl,
        ...(definition.signIn === undefined ? {} : { scope: definition.signIn.scope }),
        ...(this.#options.fetch === undefined ? {} : { fetchFn: this.#options.fetch }),
      });
    } catch (error) {
      this.#states.delete(state);
      if (isRegistrationUnavailable(error))
        return {
          kind: "client_required",
          redirectUri: this.callbackUrl,
          ...(resolved.added || definition.clientId !== undefined
            ? {}
            : {
                serverUrl: definition.serverUrl,
                setupUrl: definition.signIn?.clientSetupUrl ?? null,
              }),
        };
      return undefined;
    }
    if (result !== "REDIRECT" || authorizationUrl === undefined) {
      this.#states.delete(state);
      return undefined;
    }
    await this.#persist(state);
    return { kind: "browser", authorizationUrl: authorizationUrl.href };
  }

  owns(state: string): boolean {
    return this.#states.has(state);
  }

  callback(input: {
    readonly state: string | null;
    readonly code: string | null;
    readonly error: string | null;
    readonly iss: string | null;
  }): string | undefined {
    const pending = input.state ? this.#states.get(input.state) : undefined;
    if (
      pending &&
      pending.reply === undefined &&
      pending.outcome === undefined &&
      !this.#finishing.has(input.state as string) &&
      pending.expiresAt > Date.parse(this.#options.now())
    )
      this.#remember(input.state as string, pending, {
        code: input.code,
        error: input.error,
        iss: input.iss,
      });
    const scheme = pending?.callbackScheme ?? deviceCallbackSchemeOf(input.state);
    if (!input.state || scheme === undefined) return undefined;
    return `${scheme}://${APP_CONNECTION_CALLBACK_HOST}?${new URLSearchParams({ state: input.state })}`;
  }

  async complete(input: {
    readonly deviceId: string;
    readonly state: string;
  }): Promise<AppConnectionOutcome> {
    const pending = this.#states.get(input.state);
    if (!pending) {
      this.#options.onFailure?.({ app: null, reason: "state_unknown" });
      return "expired";
    }
    if (pending.deviceId !== input.deviceId) {
      this.#options.onFailure?.({ app: pending.name, reason: "device_mismatch" });
      return "failed";
    }
    if (pending.outcome !== undefined) return pending.outcome;
    const started = this.#finishing.get(input.state);
    if (started) return started;
    const finishing = this.#finishOnce(input.state, pending);
    this.#finishing.set(input.state, finishing);
    try {
      return await finishing;
    } finally {
      this.#finishing.delete(input.state);
    }
  }

  async #finishOnce(state: string, pending: Pending): Promise<AppConnectionOutcome> {
    await this.#writes;
    await this.#forget(state);
    const outcome = await this.#finish(state, pending);
    const { name, deviceId, callbackScheme, expiresAt } = pending;
    this.#states.set(state, { name, deviceId, callbackScheme, expiresAt, outcome });
    await this.#persist(state);
    return outcome;
  }

  async #finish(state: string, pending: Pending): Promise<AppConnectionOutcome> {
    const fail = (
      reason: string,
      outcome: Exclude<AppConnectionOutcome, "connected" | "denied"> = "failed",
    ): AppConnectionOutcome => {
      this.#options.onFailure?.({ app: pending.name, reason });
      return outcome;
    };
    const reply = pending.reply;
    if (!reply) return fail("no_callback_received", "expired");
    if (pending.expiresAt <= Date.parse(this.#options.now()))
      return fail("state_expired", "expired");
    if (reply.error === "access_denied") return "denied";
    if (reply.error !== null) return fail(`provider_error:${oauthToken(reply.error)}`, "refused");
    if (reply.code === null) return fail("callback_without_code");
    const resolved = await this.#resolve(pending.name);
    if (!resolved) return fail("app_not_found");
    const { definition } = resolved;
    let granted: SavedGrant | undefined;
    const provider = this.#provider(definition, await this.#client(definition), {
      state,
      pending,
      saveTokens: (tokens) => {
        granted = { tokens, ...(pending.discovery ? { discovery: pending.discovery } : {}) };
      },
    });
    try {
      const result = await auth(provider, {
        serverUrl: definition.serverUrl,
        authorizationCode: reply.code,
        ...(reply.iss === null ? {} : { iss: reply.iss }),
        ...(this.#options.fetch === undefined ? {} : { fetchFn: this.#options.fetch }),
      });
      if (result !== "AUTHORIZED" || !granted)
        return fail(`exchange_result:${result}`, "exchange_failed");
    } catch (error) {
      return fail(`exchange_threw:${exchangeErrorCode(error)}`, "exchange_failed");
    }
    await this.#saveGrant(definition.name, granted, "connect");
    this.#options.profiles?.forget(definition.name);
    return "connected";
  }

  async disconnect(name: string): Promise<boolean> {
    const { scope, store, seal } = this.#options;
    const refs = await store.remove({ ...scope, name });
    if (refs.length > 0) await seal.release({ ...scope, refs });
    return refs.length > 0;
  }

  async revokeAll(): Promise<readonly string[]> {
    const { scope, store, seal } = this.#options;
    const unreachable: string[] = [];
    for (const record of await store.list(scope)) {
      const resolved = await this.#resolve(record.name);
      const text = await seal.open({ ...scope, ref: record.tokensRef });
      if (resolved && text !== undefined) {
        const client = await this.#client(resolved.definition);
        if (!(await this.#revokeGrant(JSON.parse(text) as SavedGrant, client.information))) {
          unreachable.push(record.name);
          continue;
        }
      }
      await this.disconnect(record.name);
    }
    return unreachable;
  }

  async #revokeGrant(
    grant: SavedGrant,
    client: StoredOAuthClientInformation | undefined,
  ): Promise<boolean> {
    const metadata: RevocationMetadata | undefined = grant.discovery?.authorizationServerMetadata;
    const endpoint = metadata?.revocation_endpoint;
    if (!metadata || !endpoint) return true;
    const methods = metadata.revocation_endpoint_auth_methods_supported ??
      metadata.token_endpoint_auth_methods_supported ?? ["client_secret_basic"];
    const secret = client?.client_secret;
    const basic = secret !== undefined && methods.includes("client_secret_basic");
    const send = this.#options.fetch ?? fetch;
    for (const kind of ["refresh_token", "access_token"] as const) {
      const token = grant.tokens?.[kind];
      if (token === undefined) continue;
      const response = await send(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          ...(basic
            ? {
                authorization: `Basic ${Buffer.from(
                  `${encodeURIComponent(client?.client_id ?? "")}:${encodeURIComponent(secret)}`,
                ).toString("base64")}`,
              }
            : {}),
        },
        body: new URLSearchParams({
          token,
          token_type_hint: kind,
          ...(client && !basic ? { client_id: client.client_id } : {}),
          ...(secret !== undefined && !basic ? { client_secret: secret } : {}),
        }).toString(),
        signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
      }).catch(() => undefined);
      if (!response || response.status >= 500 || response.status === 429) return false;
    }
    return true;
  }

  async open(name: string): Promise<Client | undefined> {
    const resolved = await this.#resolve(name);
    if (!resolved) return undefined;
    const { definition } = resolved;
    const { scope, store, seal } = this.#options;
    const record = await store.read({ ...scope, name });
    if (!record || record.status !== "connected") return undefined;
    const text = await seal.open({ ...scope, ref: record.tokensRef });
    if (text === undefined) return undefined;
    let grant = JSON.parse(text) as SavedGrant;
    const provider = this.#provider(definition, await this.#client(definition), {
      grant: () => grant,
      saveTokens: async (tokens) => {
        grant = { ...grant, tokens };
        await this.#saveGrant(name, grant, "refresh");
      },
      onInvalid: async () => {
        await store.mark({ ...scope, name, status: "needs_reconnect", now: this.#options.now() });
      },
    });
    const connected = async (client: Client) => {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(definition.serverUrl), {
          authProvider: provider,
          ...(this.#options.fetch === undefined ? {} : { fetch: this.#options.fetch }),
        }),
      );
      return client;
    };
    if (!this.#withoutForms.has(definition.serverUrl)) {
      const client = await connected(
        new Client(
          { name: CLIENT_NAME, version: "1.0.0" },
          {
            capabilities: { elicitation: { form: {} } },
            versionNegotiation: { mode: "auto" },
            inputRequired: { autoFulfill: false },
          },
        ),
      );
      if (client.getProtocolEra() === "modern") return client;
      this.#withoutForms.add(definition.serverUrl);
      await client.close();
    }
    return connected(new Client({ name: CLIENT_NAME, version: "1.0.0" }));
  }

  async #readProfile(name: string) {
    const client = await this.open(name);
    if (!client) return undefined;
    try {
      const { icons = [], websiteUrl } = client.getServerVersion() ?? {};
      const tools = await this.#listTools(name, client);
      return {
        icons,
        canChange: tools.some(({ readOnly }) => !readOnly),
        ...(await this.#publicFacts(name, websiteUrl)),
      };
    } finally {
      await client.close();
    }
  }

  async #publicFacts(
    name: string,
    websiteUrl: string | undefined,
  ): Promise<Pick<AppProfileReading, "names" | "websites">> {
    const { scope, store, seal } = this.#options;
    const [resolved, record] = await Promise.all([
      this.#resolve(name),
      store.read({ ...scope, name }),
    ]);
    const text = record ? await seal.open({ ...scope, ref: record.tokensRef }) : undefined;
    const signIn = text === undefined ? undefined : (JSON.parse(text) as SavedGrant).discovery;
    const names = resolved ? appNames(resolved.definition) : [];
    const websites = appWebsites({
      names,
      websiteUrls: [resolved?.definition.websiteUrl, websiteUrl],
      serverUrl: resolved?.definition.serverUrl,
      signInUrls: [
        signIn?.authorizationServerMetadata?.authorization_endpoint,
        signIn?.authorizationServerMetadata?.issuer,
        signIn?.authorizationServerUrl,
      ],
    });
    return { websites, names };
  }

  fieldTitles(name: string, tool: string): Readonly<Record<string, string>> {
    const known = this.#fieldTitles.get(name);
    if (known) return known.get(tool) ?? {};
    this.#fieldTitles.set(name, new Map());
    void this.tools(name).catch(() => this.#fieldTitles.delete(name));
    return {};
  }

  async #listTools(name: string, client: Client): Promise<readonly AppTool[]> {
    const found: AppTool[] = [];
    const titles = new Map<string, Readonly<Record<string, string>>>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
      const listed = await client.listTools(cursor === undefined ? {} : { cursor });
      for (const tool of listed.tools) {
        titles.set(tool.name, schemaTitles([tool.inputSchema, tool.outputSchema]));
        found.push({
          name: tool.name,
          title: appToolTitle(tool),
          description: tool.description ?? "",
          inputSchema: tool.inputSchema as Readonly<Record<string, unknown>>,
          readOnly: tool.annotations?.readOnlyHint === true,
          labels: {
            readOnly: tool.annotations?.readOnlyHint ?? null,
            destructive: tool.annotations?.destructiveHint ?? null,
          },
        });
      }
      cursor = listed.nextCursor;
      if (cursor === undefined) break;
    }
    this.#fieldTitles.set(name, titles);
    return found.sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );
  }

  async tools(name: string): Promise<readonly AppTool[] | undefined> {
    const client = await this.open(name);
    if (!client) return undefined;
    try {
      const tools = await this.#listTools(name, client);
      const app = await this.definition(name);
      if (app) this.#options.onToolsListed?.(app, tools);
      return tools;
    } finally {
      await client.close();
    }
  }

  async call(
    name: string,
    tool: string,
    input: Readonly<Record<string, unknown>>,
    confirmed?: AppConfirmation,
  ): Promise<AppToolResult | AppToolConfirmation | undefined> {
    const client = await this.open(name);
    if (!client) return undefined;
    try {
      const params = { name: tool, arguments: { ...input } };
      const options = { allowInputRequired: true };
      let result = await client.callTool(params, options);
      if (isInputRequiredResult(result)) {
        const asked = appConfirmationRequest(result);
        if (!asked) throw new AppConfirmationUnsupportedError();
        const { message, question, allowed } = asked;
        if (!confirmed || !sameConfirmation(confirmed, asked))
          return { confirmation: { message, question } };
        const { requestState } = result;
        const answered = {
          ...params,
          inputResponses: allowed,
          ...(requestState === undefined ? {} : { requestState }),
        };
        result = await client.callTool(answered, options);
        if (isInputRequiredResult(result)) throw new AppConfirmationUnsupportedError();
      }
      return {
        content: Array.isArray(result.content) ? result.content : [],
        isError: result.isError === true,
      };
    } finally {
      await client.close();
    }
  }

  async #saveGrant(name: string, grant: SavedGrant, reason: "connect" | "refresh") {
    const { scope, store, seal, now } = this.#options;
    const at = now();
    const tokensRef = await seal.seal({ ...scope, text: JSON.stringify(grant), at });
    const before = await store.read({ ...scope, name });
    const released = await store.save({
      ...scope,
      name,
      tokensRef,
      status: "connected",
      connectedAt: reason === "refresh" && before ? before.connectedAt : at,
      now: at,
    });
    if (released.length > 0) await seal.release({ ...scope, refs: released });
  }

  async #resolve(name: string): Promise<ResolvedApp | undefined> {
    const configured = this.#definitions.get(name);
    if (configured) return { definition: configured, added: false };
    if (!name.startsWith(ADDED_NAME_PREFIX)) return undefined;
    const app = (await this.#options.store.listApps(this.#options.scope)).find(
      (entry) => entry.name === name,
    );
    return app ? { definition: this.#addedDefinition(app), added: true } : undefined;
  }

  #addedDefinition(app: {
    readonly name: string;
    readonly title: string;
    readonly serverUrl: string;
  }): AppConnectionDefinition {
    return {
      name: app.name,
      title: app.title,
      serverUrl: app.serverUrl,
    };
  }

  async #client(definition: AppConnectionDefinition): Promise<ClientHolder> {
    if (definition.clientId !== undefined)
      return {
        fixed: true,
        information: typedClient(definition.clientId, definition.clientSecret),
      };
    const { scope, store, seal } = this.#options;
    const record = await store.readClient({ ...scope, name: definition.name });
    const text = record ? await seal.open({ ...scope, ref: record.clientRef }) : undefined;
    return text === undefined
      ? { fixed: false }
      : { fixed: false, information: JSON.parse(text) as StoredOAuthClientInformation };
  }

  async #saveClient(name: string, information: StoredOAuthClientInformation) {
    const { scope, store, seal, now } = this.#options;
    const at = now();
    const clientRef = await seal.seal({ ...scope, text: JSON.stringify(information), at });
    const released = await store.saveClient({ ...scope, name, clientRef, now: at });
    if (released.length > 0) await seal.release({ ...scope, refs: released });
  }

  async #probe(
    url: URL,
  ): Promise<
    | { readonly kind: "open"; readonly title?: string }
    | { readonly kind: "sign_in" }
    | { readonly kind: "unreachable" }
  > {
    const fetcher = this.#options.fetch ?? fetch;
    let status: number;
    try {
      const response = await fetcher(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: LATEST_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: CLIENT_NAME, version: "1.0.0" },
          },
        }),
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        redirect: "manual",
      });
      status = response.status;
      await response.body?.cancel();
    } catch {
      return { kind: "unreachable" };
    }
    if (status === 401) return { kind: "sign_in" };
    if (status < 200 || status >= 300) return { kind: "unreachable" };
    const client = new Client({ name: CLIENT_NAME, version: "1.0.0" });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(url, {
          ...(this.#options.fetch === undefined ? {} : { fetch: this.#options.fetch }),
        }),
      );
      const info = client.getServerVersion();
      const title = info?.title ?? info?.name;
      return title === undefined ? { kind: "open" } : { kind: "open", title };
    } catch {
      return { kind: "unreachable" };
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  #provider(
    definition: AppConnectionDefinition,
    client: ClientHolder,
    hooks: {
      readonly state?: string;
      readonly pending?: Pending;
      readonly grant?: () => SavedGrant;
      readonly redirect?: (url: URL) => void;
      readonly saveTokens?: (tokens: StoredOAuthTokens) => void | Promise<void>;
      readonly onInvalid?: () => Promise<void>;
    },
  ): OAuthClientProvider {
    const redirectUrl = this.callbackUrl;
    const clientMetadataUrl = this.clientMetadataUrl;
    const metadata: OAuthClientMetadata = {
      client_name: CLIENT_NAME,
      redirect_uris: [redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method:
        client.information?.client_secret === undefined ? PUBLIC_CLIENT_AUTH : "client_secret_post",
    };
    const { pending } = hooks;
    const discovery = () => pending?.discovery ?? hooks.grant?.().discovery;
    const acceptsPublicClients = () => {
      const methods =
        discovery()?.authorizationServerMetadata?.token_endpoint_auth_methods_supported;
      return Array.isArray(methods) && methods.includes(PUBLIC_CLIENT_AUTH);
    };
    return {
      get redirectUrl() {
        return redirectUrl;
      },
      get clientMetadata() {
        return metadata;
      },
      get clientMetadataUrl(): string {
        return !client.fixed && acceptsPublicClients() ? clientMetadataUrl : "";
      },
      ...(hooks.state === undefined ? {} : { state: () => hooks.state as string }),
      clientInformation: () => client.information,
      saveClientInformation: async (information: OAuthClientInformationMixed) => {
        if (client.fixed) return;
        client.information = information as StoredOAuthClientInformation;
        await this.#saveClient(definition.name, client.information);
      },
      tokens: () => hooks.grant?.().tokens,
      saveTokens: async (tokens) => {
        await hooks.saveTokens?.(tokens);
      },
      redirectToAuthorization: (url) => {
        hooks.redirect?.(url);
      },
      saveCodeVerifier: (verifier) => {
        if (pending) pending.verifier = verifier;
      },
      codeVerifier: () => {
        if (!pending?.verifier) throw new Error("APP_CONNECTION_VERIFIER_MISSING");
        return pending.verifier;
      },
      saveDiscoveryState: (state) => {
        if (pending) pending.discovery = state;
      },
      discoveryState: discovery,
      invalidateCredentials: async (scope) => {
        if (scope === "all" || scope === "tokens") await hooks.onInvalid?.();
      },
    };
  }

  #remember(state: string, pending: Pending, reply: NonNullable<Pending["reply"]>): void {
    pending.reply = reply;
    this.#writes = this.#writes.then(() => this.#persist(state));
  }

  async #persist(state: string): Promise<void> {
    const { pending: store, scope, seal, now } = this.#options;
    const entry = this.#states.get(state);
    if (!store || !entry) return;
    try {
      const at = now();
      const expired = await store.removeExpired({ ...scope, now: at });
      const payloadRef = await seal.seal({ ...scope, text: JSON.stringify(entry), at });
      const replaced = await store.save({
        ...scope,
        state,
        kind: PENDING_KIND,
        payloadRef,
        expiresAt: new Date(entry.expiresAt).toISOString(),
      });
      const released = [...expired, ...replaced];
      if (released.length > 0) await seal.release({ ...scope, refs: released });
    } catch (error) {
      this.#options.onFailure?.({
        app: entry.name,
        reason: `persist_failed:${exchangeErrorCode(error)}`,
      });
    }
  }

  async #forget(state: string): Promise<void> {
    const { pending: store, scope, seal } = this.#options;
    if (!store) return;
    try {
      const released = await store.remove({ ...scope, state });
      if (released.length > 0) await seal.release({ ...scope, refs: released });
    } catch (error) {
      this.#options.onFailure?.({
        app: null,
        reason: `forget_failed:${exchangeErrorCode(error)}`,
      });
    }
  }

  #issueState(pending: Omit<Pending, "expiresAt">): string {
    const now = Date.parse(this.#options.now());
    for (const [state, entry] of this.#states)
      if (entry.expiresAt <= now) this.#states.delete(state);
    while (this.#states.size >= MAX_PENDING_STATES) {
      const oldest = this.#states.keys().next().value;
      if (oldest === undefined) break;
      this.#states.delete(oldest);
    }
    const state = deviceCallbackState(pending.callbackScheme);
    this.#states.set(state, { ...pending, expiresAt: now + STATE_TTL_MS });
    return state;
  }
}

function shortTitle(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return [...trimmed].slice(0, TITLE_MAXIMUM).join("");
}

function isRegistrationUnavailable(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.startsWith(
      "Incompatible auth server: does not support dynamic client registration",
    )
  );
}

function typedClient(id: string, secret: string | undefined): StoredOAuthClientInformation {
  return { client_id: id, ...(secret === undefined ? {} : { client_secret: secret }) };
}

function oauthToken(value: string): string {
  return /^[A-Za-z0-9_.-]{1,64}$/u.test(value) ? value : "other";
}

function exchangeErrorCode(error: unknown): string {
  if (!(error instanceof Error)) return "non_error";
  const code = (error as { code?: unknown }).code;
  const kind = oauthToken(error.constructor.name);
  return typeof code === "string" ? `${kind}/${oauthToken(code)}` : kind;
}

function parsePending(text: string): Pending | undefined {
  try {
    const value = JSON.parse(text) as Partial<Pending>;
    if (
      typeof value.name !== "string" ||
      typeof value.deviceId !== "string" ||
      typeof value.callbackScheme !== "string" ||
      typeof value.expiresAt !== "number"
    )
      return undefined;
    return value as Pending;
  } catch {
    return undefined;
  }
}
