import type { Api, Context, Model, SimpleStreamOptions, Usage } from "@earendil-works/pi-ai";
import { calculateCost } from "@earendil-works/pi-ai";

export const CACHE_KEEPALIVE_REQUEST_VERSION = "cache-keepalive-request.v1";

const FIVE_MINUTES_MS = 300_000;
const ONE_HOUR_MS = 3_600_000;

export const RETENTION_WHEN_UNSTATED_MS = ONE_HOUR_MS;

export interface CacheKeepaliveModelIdentity {
  readonly api: string;
  readonly provider: string;
  readonly id: string;
  readonly baseUrl: string;
}

export interface CacheKeepaliveRequest {
  readonly version: typeof CACHE_KEEPALIVE_REQUEST_VERSION;
  readonly model: CacheKeepaliveModelIdentity;
  readonly context: Context;
  readonly options: SimpleStreamOptions;
  readonly redactionRuleset: number | null;
  readonly keepWarm?: boolean;
}

export interface CacheKeepaliveSnapshot {
  readonly modelRef: string;
  readonly provider: string;
  readonly model: string;
  readonly retentionMs: number;
  readonly promptTokens: number;
  readonly sentAt: string;
  readonly nextAt: string;
  readonly rewriteCostMicros: number;
  readonly compactAhead: boolean;
  readonly request: CacheKeepaliveRequest;
}

export function cacheKeepaliveDelayMs(retentionMs: number): number | undefined {
  if (retentionMs <= 10_000) return undefined;
  return Math.max(1, Math.floor(Math.min(retentionMs * 0.9, retentionMs - 10_000)));
}

export function cacheKeepaliveLateAfterMs(retentionMs: number): number | undefined {
  const delay = cacheKeepaliveDelayMs(retentionMs);
  return delay === undefined ? undefined : delay + Math.floor((retentionMs - delay) / 2);
}

export function cacheRetentionFromReceipt(
  usage: Usage,
  previousMs: number | undefined,
): number | undefined {
  if (typeof usage.cacheWrite1h !== "number") return undefined;
  if (usage.cacheWrite1h > 0) return ONE_HOUR_MS;
  if (usage.cacheWrite > 0) return FIVE_MINUTES_MS;
  return usage.cacheRead > 0 ? previousMs : undefined;
}

export function cacheKeepaliveReplayable(
  model: Model<Api>,
  options: SimpleStreamOptions | undefined,
): boolean {
  if (!options?.reasoning || model.api !== "anthropic-messages") return true;
  return (
    (model.compat as { readonly forceAdaptiveThinking?: unknown } | undefined)
      ?.forceAdaptiveThinking === true
  );
}

function emptyUsage(fields: Partial<Usage>): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    ...fields,
  };
}

function micros(dollars: number): number {
  return Math.max(0, Math.ceil(dollars * 1_000_000));
}

export function cacheRewriteCostMicros(
  model: Model<Api>,
  promptTokens: number,
  retentionMs: number,
): number {
  const write = calculateCost(
    model,
    emptyUsage({
      cacheWrite: promptTokens,
      ...(retentionMs >= ONE_HOUR_MS ? { cacheWrite1h: promptTokens } : {}),
    }),
  ).total;
  const read = calculateCost(model, emptyUsage({ cacheRead: promptTokens })).total;
  return micros(write - read);
}

export function cacheKeepaliveSpentMicros(model: Model<Api>, usage: Usage): number {
  return micros(calculateCost(model, emptyUsage({ ...usage, cost: emptyUsage({}).cost })).total);
}

export function cacheKeepaliveModelIdentity(model: Model<Api>): CacheKeepaliveModelIdentity {
  return { api: model.api, provider: model.provider, id: model.id, baseUrl: model.baseUrl };
}

export function sameCacheKeepaliveModel(
  stored: CacheKeepaliveModelIdentity,
  model: Model<Api>,
): boolean {
  const current = cacheKeepaliveModelIdentity(model);
  return (
    stored.api === current.api &&
    stored.provider === current.provider &&
    stored.id === current.id &&
    stored.baseUrl === current.baseUrl
  );
}

export function replayableOptions(options: SimpleStreamOptions | undefined): SimpleStreamOptions {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options ?? {})) {
    if (key === "signal" || key === "apiKey" || typeof value === "function") continue;
    kept[key] = value;
  }
  return JSON.parse(JSON.stringify(kept)) as SimpleStreamOptions;
}

export function parseCacheKeepaliveRequest(value: unknown): CacheKeepaliveRequest {
  const request = value as Partial<CacheKeepaliveRequest> | null;
  if (
    request === null ||
    typeof request !== "object" ||
    request.version !== CACHE_KEEPALIVE_REQUEST_VERSION ||
    typeof request.model?.id !== "string" ||
    typeof request.model.provider !== "string" ||
    typeof request.model.api !== "string" ||
    typeof request.model.baseUrl !== "string" ||
    !Array.isArray(request.context?.messages) ||
    typeof request.options !== "object" ||
    request.options === null ||
    (request.redactionRuleset !== null && !Number.isSafeInteger(request.redactionRuleset)) ||
    (request.keepWarm !== undefined && typeof request.keepWarm !== "boolean")
  )
    throw new Error("CACHE_KEEPALIVE_REQUEST_INVALID");
  return request as CacheKeepaliveRequest;
}
