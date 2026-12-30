import type {
  ConfiguredCompletionsGenerationModelDescriptor,
  ConfiguredModelDescriptor,
  ProductConfiguration,
} from "@himawari-agent/application";
import { modelRefString } from "@himawari-agent/gateway-contracts";
import { resolveConfiguredSecretRequirement } from "./production-model-composition.js";

export type PriceTier = "low" | "mid" | "high";

export interface ModelListPrice {
  readonly input: number;
  readonly output: number;
}

export interface MagpieModelEntry {
  readonly id: string;
  readonly label: string;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly reasoningLevels: readonly string[];
  readonly acceptsImages: boolean;
  readonly toolCall: boolean;
  readonly acceptsText: boolean;
  readonly messagesEndpoint: boolean;
  readonly outsideThePlan: boolean;
  readonly ownedBy: string | null;
  readonly price?: ModelListPrice & { readonly cacheRead: number; readonly cacheWrite: number };
}

export interface MagpieModelExpansion {
  readonly configuration: ProductConfiguration;
  readonly prices: ReadonlyMap<string, ModelListPrice>;
  readonly automaticRefs: ReadonlySet<string>;
  readonly owners: ReadonlyMap<string, string>;
  readonly listed: boolean;
  readonly rediscover: () => Promise<MagpieModelExpansion>;
}

export interface MagpieModelDiscoveryOptions {
  readonly resolveSecret: (secretRef: string, secretVersion: string) => Promise<string>;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly onDiagnostic?: (event: Record<string, string | number>) => void;
}

const THINKING_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const DEFAULT_TIMEOUT_MS = 5000;
const MESSAGES_ENDPOINT = "/v1/messages";

export const isRouteGroup = (model: string): boolean => model.startsWith("group/");

const sendableRef = (id: string): boolean => {
  try {
    modelRefString.parse(`magpie:${id}`);
    return true;
  } catch {
    return false;
  }
};

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const positiveInteger = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;

const perMillion = (value: unknown): number | undefined => {
  const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed * 1_000_000 : undefined;
};

export function parseMagpieModelList(body: unknown): readonly MagpieModelEntry[] {
  const data = record(body)?.["data"];
  if (!Array.isArray(data)) return [];
  const entries: MagpieModelEntry[] = [];
  const seen = new Set<string>();
  for (const item of data) {
    const entry = record(item);
    const id = entry?.["id"];
    const contextWindow = positiveInteger(entry?.["context_window"]);
    const maxOutputTokens = positiveInteger(entry?.["max_output_tokens"]);
    if (!entry || typeof id !== "string" || !contextWindow || !maxOutputTokens || seen.has(id))
      continue;
    seen.add(id);
    const input = record(entry["modalities"])?.["input"];
    const inputs = Array.isArray(input) ? input : [];
    const levels = Array.isArray(entry["reasoning_levels"]) ? entry["reasoning_levels"] : [];
    const pricing = record(entry["pricing"]);
    const prompt = perMillion(pricing?.["prompt"]);
    const completion = perMillion(pricing?.["completion"]);
    const label = entry["magpie_label"] ?? entry["display_name"];
    const ownedBy = entry["owned_by"];
    entries.push({
      id,
      label: typeof label === "string" && label.trim().length > 0 ? label.trim() : id,
      contextWindow,
      maxOutputTokens,
      reasoningLevels:
        entry["reasoning"] === true
          ? [
              ...(levels.includes("none") || levels.includes("off") ? ["off"] : []),
              ...THINKING_LEVELS.filter((level) => levels.includes(level)),
            ]
          : [],
      acceptsImages: inputs.includes("image"),
      acceptsText: inputs.includes("text"),
      toolCall: entry["tool_call"] === true,
      messagesEndpoint:
        Array.isArray(entry["native_endpoints"]) &&
        entry["native_endpoints"].includes(MESSAGES_ENDPOINT),
      outsideThePlan: entry["free"] === true,
      ownedBy:
        typeof ownedBy === "string" && /^[\w.-]{1,128}$/u.test(ownedBy.trim())
          ? ownedBy.trim()
          : null,
      ...(prompt === undefined || completion === undefined
        ? {}
        : {
            price: {
              input: prompt,
              output: completion,
              cacheRead: perMillion(pricing?.["input_cache_read"]) ?? 0,
              cacheWrite: perMillion(pricing?.["input_cache_write"]) ?? 0,
            },
          }),
    });
  }
  return entries;
}

const inputsOf = (entry: MagpieModelEntry): readonly ("text" | "image")[] =>
  Object.freeze(entry.acceptsImages ? ["text", "image"] : ["text"]);

function descriptorFor(
  primary: ConfiguredCompletionsGenerationModelDescriptor,
  entry: MagpieModelEntry,
  index: number,
): ConfiguredCompletionsGenerationModelDescriptor {
  const reasoning = entry.reasoningLevels.length > 0;
  return Object.freeze({
    ...primary,
    ref: `magpie:${entry.id}`,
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

const magpieModelOf = (configuration: ProductConfiguration) => {
  const primary = configuration.modelDescriptors.find(
    (descriptor): descriptor is ConfiguredCompletionsGenerationModelDescriptor =>
      descriptor.role === "primary" && descriptor.api === "openai-completions",
  );
  return primary?.provider === "magpie" && primary.baseUrl !== undefined
    ? { primary, baseUrl: primary.baseUrl }
    : undefined;
};

export async function readMagpieQuotas(
  configuration: ProductConfiguration,
  options: Pick<MagpieModelDiscoveryOptions, "resolveSecret" | "fetch"> & {
    readonly kept?: boolean;
    readonly signal?: AbortSignal;
  },
): Promise<unknown> {
  const found = magpieModelOf(configuration);
  const secret =
    found && resolveConfiguredSecretRequirement(configuration, found.primary.secretRef);
  if (!found || !secret) return undefined;
  const key = (await options.resolveSecret(secret.secretRef, secret.secretVersion)).trim();
  const response = await (options.fetch ?? fetch)(
    new URL(`/v1/magpie/quotas${options.kept ? "?kept=1" : ""}`, found.baseUrl).href,
    {
      headers: { authorization: `Bearer ${key}` },
      signal: options.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      redirect: "error",
    },
  );
  if (!response.ok) throw new Error(`MAGPIE_QUOTAS_HTTP_${response.status}`);
  return response.json();
}

export async function expandConfigurationWithMagpieModels(
  configuration: ProductConfiguration,
  options: MagpieModelDiscoveryOptions,
): Promise<MagpieModelExpansion> {
  const rediscover = () => expandConfigurationWithMagpieModels(configuration, options);
  const unchanged: MagpieModelExpansion = {
    configuration,
    prices: new Map(),
    automaticRefs: new Set(),
    owners: new Map(),
    listed: false,
    rediscover,
  };
  const found = magpieModelOf(configuration);
  if (!found) return unchanged;
  const { primary, baseUrl } = found;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let entries: readonly MagpieModelEntry[];
  try {
    const secret = resolveConfiguredSecretRequirement(configuration, primary.secretRef);
    if (secret === null) return unchanged;
    const deadline = AbortSignal.timeout(timeoutMs);
    const timedOut = new Promise<never>((_, reject) => {
      deadline.addEventListener("abort", () => reject(new Error("MAGPIE_MODEL_LIST_TIMEOUT")), {
        once: true,
      });
    });
    entries = await Promise.race([
      (async () => {
        const key = (await options.resolveSecret(secret.secretRef, secret.secretVersion)).trim();
        if (key === "") throw new Error("MAGPIE_MODEL_LIST_EMPTY_KEY");
        const response = await (options.fetch ?? fetch)(`${baseUrl.replace(/\/$/u, "")}/models`, {
          headers: { authorization: `Bearer ${key}` },
          signal: deadline,
          redirect: "error",
        });
        if (!response.ok) throw new Error(`MAGPIE_MODEL_LIST_HTTP_${response.status}`);
        const parsed = parseMagpieModelList(await response.json());
        if (parsed.length === 0) throw new Error("MAGPIE_MODEL_LIST_EMPTY");
        return parsed;
      })(),
      timedOut,
    ]);
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    options.onDiagnostic?.({
      event: "magpie-models.discovery_failed",
      code: /^[A-Z0-9_]{1,80}$/u.test(code) ? code : "unknown",
    });
    return unchanged;
  }
  const own = entries.find(({ id }) => id === primary.model);
  if (!own) {
    options.onDiagnostic?.({
      event: "magpie-models.primary_missing_from_list",
      model: /^[\w./-]{1,80}$/u.test(primary.model) ? primary.model : "unknown",
    });
  }
  const known = new Set(
    configuration.modelDescriptors.flatMap((descriptor) =>
      descriptor.role === "primary" ? [descriptor.model] : [],
    ),
  );
  const unsendable = entries.filter(({ id }) => !sendableRef(id));
  if (unsendable.length > 0)
    options.onDiagnostic?.({
      event: "magpie-models.ref_rejected_by_contract",
      count: unsendable.length,
      sample: (unsendable[0]?.id ?? "").replace(/[^\w./:-]/gu, "?").slice(0, 80),
    });
  const added = entries
    .filter(
      (entry) =>
        sendableRef(entry.id) &&
        !entry.id.startsWith("auto/") &&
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
  const prices = new Map<string, ModelListPrice>();
  for (const entry of entries)
    if (entry.price && added.some(({ model }) => model === entry.id))
      prices.set(`magpie:${entry.id}`, { input: entry.price.input, output: entry.price.output });
  options.onDiagnostic?.({
    event: "magpie-models.discovered",
    listed: entries.length,
    added: added.length,
  });
  return {
    configuration: Object.freeze({
      ...configuration,
      modelDescriptors: Object.freeze([...adjusted, ...added]),
    }),
    prices,
    automaticRefs: new Set(
      configuration.modelDescriptors.flatMap((descriptor) =>
        descriptor.role === "primary" && isRouteGroup(descriptor.model) ? [descriptor.ref] : [],
      ),
    ),
    owners: new Map(
      entries.flatMap((entry) => (entry.ownedBy ? [[`magpie:${entry.id}`, entry.ownedBy]] : [])),
    ),
    listed: true,
    rediscover,
  };
}
