import {
  type ConfiguredCompletionsGenerationModelDescriptor,
  type ConfiguredModelDescriptor,
  DEFAULT_MODEL_GATEWAY,
  type ProductConfiguration,
} from "@himawari-agent/application";
import { modelRefString } from "@himawari-agent/gateway-contracts";
import {
  type GatewayModelEntry,
  isRouteGroup,
  type ModelGateway,
  modelGateway,
  picksItsOwnModel,
} from "@himawari-agent/runtime-pi";
import { resolveConfiguredSecretRequirement } from "./production-model-composition.js";

export type PriceTier = "low" | "mid" | "high";

export interface ModelListPrice {
  readonly input: number;
  readonly output: number;
}

export interface ConnectedModelExpansion {
  readonly configuration: ProductConfiguration;
  readonly prices: ReadonlyMap<string, ModelListPrice>;
  readonly automaticRefs: ReadonlySet<string>;
  readonly owners: ReadonlyMap<string, string>;
  readonly listed: boolean;
  readonly rediscover: () => Promise<ConnectedModelExpansion>;
}

export interface ConnectedModelOptions {
  readonly resolveSecret: (secretRef: string, secretVersion: string) => Promise<string>;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly onDiagnostic?: (event: Record<string, string | number>) => void;
}

const DEFAULT_TIMEOUT_MS = 5000;
const refOf = ({ provider }: ConfiguredCompletionsGenerationModelDescriptor, id: string): string =>
  `${provider}:${id}`;

const sendableRef = (ref: string): boolean => {
  try {
    modelRefString.parse(ref);
    return true;
  } catch {
    return false;
  }
};

const inputsOf = (entry: GatewayModelEntry): readonly ("text" | "image")[] =>
  Object.freeze(entry.acceptsImages ? ["text", "image"] : ["text"]);

function descriptorFor(
  primary: ConfiguredCompletionsGenerationModelDescriptor,
  entry: GatewayModelEntry,
  index: number,
): ConfiguredCompletionsGenerationModelDescriptor {
  const reasoning = entry.reasoningLevels.length > 0;
  return Object.freeze({
    ...primary,
    ref: refOf(primary, entry.id),
    model: entry.id,
    name: entry.label,
    ...(entry.messagesEndpoint ? { nativeApi: "anthropic-messages" as const } : {}),
    priority: primary.priority + 1 + index,
    reasoning,
    ...(reasoning ? { thinkingLevels: Object.freeze([...entry.reasoningLevels]) } : {}),
    input: inputsOf(entry),
    contextWindow: entry.contextWindow,
    maxTokens: Math.min(entry.maxOutputTokens, primary.maxTokens),
    cost: Object.freeze(
      entry.price
        ? {
            input: entry.price.input,
            output: entry.price.output,
            cacheRead: entry.price.cacheRead,
            cacheWrite: entry.price.cacheWrite,
          }
        : { ...primary.cost },
    ),
  });
}

export function priceTiers(
  prices: ReadonlyMap<string, ModelListPrice>,
): ReadonlyMap<string, PriceTier> {
  const totals = [...prices.values()]
    .map(({ input, output }) => input + output)
    .sort((a, b) => a - b);
  if (new Set(totals).size < 3) return new Map();
  const lowCut = totals[Math.ceil(totals.length / 3) - 1] ?? 0;
  const highCut = totals[Math.ceil((totals.length * 2) / 3) - 1] ?? 0;
  return new Map(
    [...prices].map(([ref, { input, output }]) => {
      const total = input + output;
      return [ref, total <= lowCut ? "low" : total > highCut ? "high" : "mid"] as const;
    }),
  );
}

export interface ModelConnection {
  readonly primary: ConfiguredCompletionsGenerationModelDescriptor;
  readonly baseUrl: string;
  readonly gateway: ModelGateway;
}

export function modelConnections(configuration: ProductConfiguration): readonly ModelConnection[] {
  const found = new Map<string, ModelConnection>();
  for (const descriptor of configuration.modelDescriptors) {
    if (descriptor.role !== "primary" || descriptor.baseUrl === undefined) continue;
    if (found.has(descriptor.provider)) continue;
    found.set(descriptor.provider, {
      primary: descriptor,
      baseUrl: descriptor.baseUrl,
      gateway: modelGateway(descriptor.gateway ?? DEFAULT_MODEL_GATEWAY),
    });
  }
  return [...found.values()];
}

async function connectionKey(
  configuration: ProductConfiguration,
  { primary }: ModelConnection,
  resolveSecret: ConnectedModelOptions["resolveSecret"],
): Promise<string | null> {
  const secret = resolveConfiguredSecretRequirement(configuration, primary.secretRef);
  return secret === null
    ? null
    : (await resolveSecret(secret.secretRef, secret.secretVersion)).trim();
}

export async function readPlanUsage(
  configuration: ProductConfiguration,
  options: Pick<ConnectedModelOptions, "resolveSecret" | "fetch"> & {
    readonly kept?: boolean;
    readonly signal?: AbortSignal;
  },
): Promise<unknown> {
  const plans: unknown[] = [];
  let read = false;
  for (const connection of modelConnections(configuration)) {
    const { usage } = connection.gateway;
    if (usage === null) continue;
    const key = await connectionKey(configuration, connection, options.resolveSecret);
    if (key === null) continue;
    const response = await (options.fetch ?? fetch)(
      usage.url(connection.baseUrl, options.kept === true),
      {
        headers: { authorization: `Bearer ${key}` },
        signal: options.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
        redirect: "error",
      },
    );
    if (!response.ok) throw new Error(`MODEL_PLAN_USAGE_HTTP_${response.status}`);
    const listed = usage.plans(await response.json());
    plans.push(...listed);
    read = true;
  }
  return read ? { data: plans } : undefined;
}

type ListedConnection =
  | { readonly connection: ModelConnection; readonly entries: readonly GatewayModelEntry[] }
  | undefined;

async function listConnection(
  configuration: ProductConfiguration,
  connection: ModelConnection,
  options: ConnectedModelOptions,
): Promise<ListedConnection> {
  try {
    const deadline = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const timedOut = new Promise<never>((_, reject) => {
      deadline.addEventListener("abort", () => reject(new Error("CONNECTION_MODEL_LIST_TIMEOUT")), {
        once: true,
      });
    });
    return await Promise.race([
      (async () => {
        const key = await connectionKey(configuration, connection, options.resolveSecret);
        if (key === null) return undefined;
        if (key === "") throw new Error("CONNECTION_MODEL_LIST_EMPTY_KEY");
        const response = await (options.fetch ?? fetch)(
          connection.gateway.addresses(connection.baseUrl).models,
          {
            headers: { authorization: `Bearer ${key}` },
            signal: deadline,
            redirect: "error",
          },
        );
        if (!response.ok) throw new Error(`CONNECTION_MODEL_LIST_HTTP_${response.status}`);
        const entries = connection.gateway.models(await response.json());
        if (entries.length === 0) throw new Error("CONNECTION_MODEL_LIST_EMPTY");
        return { connection, entries };
      })(),
      timedOut,
    ]);
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    options.onDiagnostic?.({
      event: "magpie-models.discovery_failed",
      code: /^[A-Z0-9_]{1,80}$/u.test(code) ? code : "unknown",
    });
    return undefined;
  }
}

function withListedModels(
  before: ConnectedModelExpansion,
  { connection, entries }: NonNullable<ListedConnection>,
  options: ConnectedModelOptions,
): ConnectedModelExpansion {
  const { primary } = connection;
  const { configuration } = before;
  const own = entries.find(({ id }) => id === primary.model);
  if (!own) {
    options.onDiagnostic?.({
      event: "magpie-models.primary_missing_from_list",
      model: /^[\w./-]{1,80}$/u.test(primary.model) ? primary.model : "unknown",
    });
  }
  const known = new Set(
    configuration.modelDescriptors.flatMap((descriptor) =>
      descriptor.role === "primary" && descriptor.provider === primary.provider
        ? [descriptor.model]
        : [],
    ),
  );
  const unsendable = entries.filter(({ id }) => !sendableRef(refOf(primary, id)));
  if (unsendable.length > 0)
    options.onDiagnostic?.({
      event: "magpie-models.ref_rejected_by_contract",
      count: unsendable.length,
      sample: (unsendable[0]?.id ?? "").replace(/[^\w./:-]/gu, "?").slice(0, 80),
    });
  const added = entries
    .filter(
      (entry) =>
        sendableRef(refOf(primary, entry.id)) &&
        !picksItsOwnModel(entry.id) &&
        !isRouteGroup(entry.id) &&
        !known.has(entry.id) &&
        !entry.outsideThePlan &&
        entry.toolCall &&
        entry.acceptsText,
    )
    .map((entry, index) => descriptorFor(primary, entry, index));
  const adjusted: ConfiguredModelDescriptor[] = configuration.modelDescriptors.map((descriptor) =>
    descriptor === primary && own
      ? Object.freeze({
          ...primary,
          ...(own.messagesEndpoint ? { nativeApi: "anthropic-messages" as const } : {}),
          input: inputsOf(own),
          ...(own.reasoningLevels.length > 0
            ? { reasoning: true, thinkingLevels: Object.freeze([...own.reasoningLevels]) }
            : {}),
        })
      : descriptor,
  );
  const prices = new Map(before.prices);
  for (const entry of entries)
    if (entry.price && added.some(({ model }) => model === entry.id))
      prices.set(refOf(primary, entry.id), {
        input: entry.price.input,
        output: entry.price.output,
      });
  options.onDiagnostic?.({
    event: "magpie-models.discovered",
    listed: entries.length,
    added: added.length,
  });
  return {
    ...before,
    configuration: Object.freeze({
      ...configuration,
      modelDescriptors: Object.freeze([...adjusted, ...added]),
    }),
    prices,
    owners: new Map([
      ...before.owners,
      ...(own?.ownedBy && !connection.gateway.namesTheAnsweringModel
        ? [[primary.ref, own.ownedBy] as const]
        : []),
      ...entries.flatMap((entry) =>
        entry.ownedBy ? [[refOf(primary, entry.id), entry.ownedBy] as const] : [],
      ),
    ]),
  };
}

export async function expandConfigurationWithConnectedModels(
  configuration: ProductConfiguration,
  options: ConnectedModelOptions,
): Promise<ConnectedModelExpansion> {
  const unchanged: ConnectedModelExpansion = {
    configuration,
    prices: new Map(),
    automaticRefs: new Set(),
    owners: new Map(),
    listed: false,
    rediscover: () => expandConfigurationWithConnectedModels(configuration, options),
  };
  const connections = modelConnections(configuration);
  const listed = (
    await Promise.all(
      connections.map((connection) => listConnection(configuration, connection, options)),
    )
  ).filter((found) => found !== undefined);
  if (listed.length === 0) return unchanged;
  const expanded = listed.reduce(
    (before, found) => withListedModels(before, found, options),
    unchanged,
  );
  return {
    ...expanded,
    automaticRefs: new Set(
      configuration.modelDescriptors.flatMap((descriptor) =>
        descriptor.role === "primary" && isRouteGroup(descriptor.model) ? [descriptor.ref] : [],
      ),
    ),
    listed: listed.length === connections.length,
  };
}
