import { OPENCODE_GO_MODELS } from "@earendil-works/pi-ai/providers/opencode-go.models";
import type { ModelGatewayKind } from "@himawari-agent/application/runtime-port";

export interface GatewayModelEntry {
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
  readonly price?: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
  };
}

export interface GatewayAddresses {
  readonly completions: string;
  readonly messages: string;
  readonly judgments: string;
  readonly models: string;
}

export interface PublishedModelName {
  readonly provider: string;
  readonly id: string;
}

export interface ModelGateway {
  readonly addresses: (baseUrl: string) => GatewayAddresses;
  readonly models: (body: unknown) => readonly GatewayModelEntry[];
  readonly publishedName: (model: string) => PublishedModelName | null;
  readonly usage: {
    readonly url: (baseUrl: string, kept: boolean) => string;
    readonly plans: (body: unknown) => readonly unknown[];
  } | null;
  readonly speechUrl: ((baseUrl: string, provider: string, path: string) => string) | null;
  readonly namesTheAnsweringModel: boolean;
  readonly sendsConversationHeader: boolean;
  readonly requestsAsPublished: boolean;
}

export interface GatewayAnswerer {
  readonly provider: string | null;
  readonly model: string | null;
}

const THINKING_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const MESSAGES_ENDPOINT = "/v1/messages";
const PROVIDER_HEADER = "x-magpie-provider";
const MODEL_HEADER = "x-magpie-model";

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

function listedModels(body: unknown): readonly GatewayModelEntry[] {
  const data = record(body)?.["data"];
  if (!Array.isArray(data)) return [];
  const entries: GatewayModelEntry[] = [];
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

export const isRouteGroup = (model: string): boolean => model.startsWith("group/");

export const picksItsOwnModel = (model: string): boolean => model.startsWith("auto/");

function magpieUsageUrl(baseUrl: string, kept: boolean): string {
  return new URL(`/v1/magpie/quotas${kept ? "?kept=1" : ""}`, baseUrl).href;
}

function magpieSpeechUrl(baseUrl: string, provider: string, path: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/v1/magpie/native/${provider}${path}`;
  return url.href;
}

export function answererFromHeaders(
  headers: Headers | Readonly<Record<string, string>>,
): GatewayAnswerer {
  const read = new Headers(headers);
  return { provider: read.get(PROVIDER_HEADER), model: read.get(MODEL_HEADER) };
}

export function answererHeaders(headers: Headers): Readonly<Record<string, string>> {
  return Object.fromEntries(
    [MODEL_HEADER, PROVIDER_HEADER].flatMap((name) => {
      const value = headers.get(name);
      return value ? [[name, value]] : [];
    }),
  );
}

const withoutTrailingSlash = (url: string): string => url.replace(/\/+$/u, "");

function magpiePlans(body: unknown): readonly unknown[] {
  const plans = record(body)?.["data"];
  return Array.isArray(plans) ? plans : [];
}

const magpie: ModelGateway = Object.freeze({
  addresses: (baseUrl) => {
    const root = withoutTrailingSlash(baseUrl);
    return {
      completions: baseUrl,
      messages: root.replace(/\/v1$/u, ""),
      judgments: baseUrl,
      models: `${root}/models`,
    };
  },
  models: listedModels,
  publishedName: (model) => {
    const slash = model.indexOf("/");
    return { provider: model.slice(0, Math.max(slash, 0)), id: model.slice(slash + 1) };
  },
  usage: { url: magpieUsageUrl, plans: magpiePlans },
  speechUrl: magpieSpeechUrl,
  namesTheAnsweringModel: true,
  sendsConversationHeader: false,
  requestsAsPublished: false,
} satisfies ModelGateway);

const OPENCODE_GO = "opencode-go";
const OPENCODE_GO_WINDOWS = { rolling: "5 hours", weekly: "7 days", monthly: "Month" } as const;

function openCodeGoModels(body: unknown): readonly GatewayModelEntry[] {
  const data = record(body)?.["data"];
  const listed = new Set((Array.isArray(data) ? data : []).map((item) => record(item)?.["id"]));
  return Object.values(OPENCODE_GO_MODELS).flatMap((model) => {
    const api: string = model.api;
    const usable = api === "anthropic-messages" || api === "openai-completions";
    if (!usable || !listed.has(model.id)) return [];
    const levels: Readonly<Record<string, string | null | undefined>> =
      "thinkingLevelMap" in model ? (model.thinkingLevelMap ?? {}) : {};
    const input: readonly string[] = model.input;
    return [
      {
        id: model.id,
        label: model.name,
        contextWindow: model.contextWindow,
        maxOutputTokens: model.maxTokens,
        reasoningLevels: model.reasoning
          ? THINKING_LEVELS.filter((level) => typeof levels[level] === "string")
          : [],
        acceptsImages: input.includes("image"),
        acceptsText: input.includes("text"),
        toolCall: true,
        messagesEndpoint: api === "anthropic-messages",
        outsideThePlan: model.id.endsWith("-free"),
        ownedBy: OPENCODE_GO,
        price: {
          input: model.cost.input,
          output: model.cost.output,
          cacheRead: model.cost.cacheRead,
          cacheWrite: model.cost.cacheWrite,
        },
      },
    ];
  });
}

function openCodeGoPlans(body: unknown): readonly unknown[] {
  const usage = record(record(body)?.["usage"]);
  const windows = Object.entries(OPENCODE_GO_WINDOWS).map(([key, name]) => {
    const window = record(usage?.[key]);
    return { name, used: window?.["percent"], resetsAt: window?.["resetsAt"] };
  });
  return [{ provider: OPENCODE_GO, windows }];
}

const openCodeGo: ModelGateway = Object.freeze({
  addresses: (baseUrl) => {
    const root = withoutTrailingSlash(baseUrl);
    return {
      completions: `${root}/openai/v1`,
      messages: `${root}/anthropic`,
      judgments: `${root}/systemone/v1`,
      models: `${root}/v1/models`,
    };
  },
  models: openCodeGoModels,
  publishedName: (model) => ({ provider: OPENCODE_GO, id: model }),
  usage: {
    url: (baseUrl) => `${withoutTrailingSlash(baseUrl)}/v1/usage`,
    plans: openCodeGoPlans,
  },
  speechUrl: null,
  namesTheAnsweringModel: false,
  sendsConversationHeader: true,
  requestsAsPublished: true,
} satisfies ModelGateway);

const openAiCompatible: ModelGateway = Object.freeze({
  addresses: (baseUrl) => ({ ...magpie.addresses(baseUrl) }),
  models: listedModels,
  publishedName: () => null,
  usage: null,
  speechUrl: null,
  namesTheAnsweringModel: false,
  sendsConversationHeader: false,
  requestsAsPublished: false,
} satisfies ModelGateway);

const GATEWAYS: Readonly<Record<ModelGatewayKind, ModelGateway>> = Object.freeze({
  magpie,
  "opencode-go": openCodeGo,
  "openai-compatible": openAiCompatible,
});

export const modelGateway = (kind: ModelGatewayKind): ModelGateway => GATEWAYS[kind];
