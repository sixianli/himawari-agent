import type { AgentId, OwnerId, RunId, ThreadId } from "@himawari-agent/domain";

export const MODEL_USAGE_PURPOSES = [
  "chat",
  "compaction",
  "thread-title",
  "memory-capture",
  "memory-episode",
  "memory-consolidation",
  "mail-judgment",
  "action-review",
  "review-prereview",
  "home-urgency",
  "judgment",
  "rule-review",
  "cache-keepalive",
  "project",
  "step-result",
  "phone-call",
  "other",
] as const;

export type ModelUsagePurpose = (typeof MODEL_USAGE_PURPOSES)[number];

export const ONE_HOUR_CACHE_WRITE_INPUT_MULTIPLIER = 2;

export interface ModelCacheWriteTiers {
  readonly fiveMinuteTokens: number;
  readonly oneHourTokens: number;
}

export type ModelUsageSource = "model-port" | "agent-stream";

export interface ModelUsageObservation {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: RunId;
  readonly invocationId: string;
  readonly purpose: ModelUsagePurpose;
  readonly source: ModelUsageSource;
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly cacheReported: boolean;
  readonly cacheWriteTiers?: ModelCacheWriteTiers;
  readonly occurredAt: string;
  readonly requestShape?: ModelRequestShape;
  readonly firstChunkAt?: string;
  readonly requestParts?: ModelRequestParts;
  readonly toolLoading?: ModelToolLoading;
}

export interface ModelToolLoading {
  readonly opening: readonly string[];
  readonly deferred: readonly { readonly name: string; readonly weight: number }[];
  readonly appended: boolean;
  readonly reloads: number;
}

export const MODEL_REQUEST_PART_SECTIONS = [
  "tools",
  "system",
  "summary",
  "history",
  "material",
  "message",
  "steps",
] as const;

export type ModelRequestPartSection = (typeof MODEL_REQUEST_PART_SECTIONS)[number];

export interface ModelRequestPart {
  readonly section: ModelRequestPartSection;
  readonly kind: string;
  readonly name: string;
  readonly weight: number;
  readonly digest: string;
}

export type ModelRequestParts = readonly ModelRequestPart[];

export interface ModelRequestShape {
  readonly system: string;
  readonly tools: string;
  readonly settings: string;
  readonly messages: readonly string[];
  readonly compactionSummaryAt: number | null;
}

export const CACHE_MISS_CAUSES = [
  "model_changed",
  "system_changed",
  "tools_changed",
  "compacted",
  "messages_changed",
  "settings_changed",
  "expired_or_short",
] as const;

export type CacheMissCause = (typeof CACHE_MISS_CAUSES)[number];

export interface CacheComparisonCall {
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheReported: boolean;
  readonly shape: ModelRequestShape;
}

export interface CacheMiss {
  readonly cause: CacheMissCause;
  readonly missedTokens: number;
}

export interface ToolUsageStats {
  readonly runs: number;
  readonly modelCalls: number;
  readonly inputTokens: number;
  readonly compactions: number;
  readonly compactionInputTokens: number;
  readonly compactionOutputTokens: number;
  readonly toolRuns: Readonly<Record<string, number>>;
}

export const TOOL_USAGE_WINDOW_DAYS = 30;

export interface ToolAppendOutcomes {
  readonly kept: number;
  readonly lost: number;
}

export interface ToolAppendCall {
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheReported: boolean;
  readonly occurredAt: string;
  readonly appendedTools: number;
}

const CACHE_SURELY_ALIVE_MS = 4 * 60 * 1000;

export interface ModelUsageStorePort {
  record(observation: ModelUsageObservation): Promise<void>;
  toolUsageStats?(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly since: string;
  }): Promise<ToolUsageStats>;
  toolAppendOutcomes?(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly since: string;
    readonly provider: string;
    readonly model: string;
    readonly searchTool: string;
  }): Promise<ToolAppendOutcomes>;
  toolsCalledSinceEarlierCompaction?(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly threadId: ThreadId;
  }): Promise<readonly string[]>;
  isFollowUpTurn?(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly runId: RunId;
  }): Promise<boolean>;
}

export const MINIMUM_CACHEABLE_INPUT_TOKENS = 1024;
export const FOLLOW_UP_CACHE_HIT_FLOOR = 0.5;

export function lowCacheHitRate(observation: ModelUsageObservation): number | null {
  if (
    observation.purpose !== "chat" ||
    !observation.cacheReported ||
    observation.inputTokens < MINIMUM_CACHEABLE_INPUT_TOKENS
  )
    return null;
  const rate = observation.cacheReadTokens / observation.inputTokens;
  return rate < FOLLOW_UP_CACHE_HIT_FLOOR ? rate : null;
}

export function toolAppendOutcomes(calls: readonly ToolAppendCall[]): ToolAppendOutcomes {
  let kept = 0;
  let lost = 0;
  calls.forEach((call, index) => {
    const previous = calls[index - 1];
    if (
      previous === undefined ||
      call.appendedTools <= previous.appendedTools ||
      !previous.cacheReported ||
      !call.cacheReported ||
      previous.inputTokens < MINIMUM_CACHEABLE_INPUT_TOKENS ||
      call.inputTokens < previous.inputTokens ||
      Date.parse(call.occurredAt) - Date.parse(previous.occurredAt) > CACHE_SURELY_ALIVE_MS
    )
      return;
    if (call.cacheReadTokens >= previous.inputTokens * FOLLOW_UP_CACHE_HIT_FLOOR) kept += 1;
    else lost += 1;
  });
  return { kept, lost };
}

function firstChangedMessage(
  previous: readonly string[],
  current: readonly string[],
): number | null {
  for (let index = 0; index < previous.length; index += 1) {
    if (previous[index] !== current[index]) return index;
  }
  return null;
}

export function cacheMiss(
  previous: CacheComparisonCall,
  current: CacheComparisonCall,
): CacheMiss | null {
  if (!current.cacheReported) return null;
  const missedTokens = Math.max(0, previous.inputTokens - current.cacheReadTokens);
  const changed = (cause: CacheMissCause): CacheMiss => ({ cause, missedTokens });
  if (previous.provider !== current.provider || previous.model !== current.model)
    return changed("model_changed");
  if (previous.shape.system !== current.shape.system) return changed("system_changed");
  if (previous.shape.tools !== current.shape.tools) return changed("tools_changed");
  const changedAt = firstChangedMessage(previous.shape.messages, current.shape.messages);
  if (changedAt !== null)
    return changed(
      current.shape.compactionSummaryAt !== null &&
        current.shape.compactionSummaryAt !== previous.shape.compactionSummaryAt
        ? "compacted"
        : "messages_changed",
    );
  if (current.cacheReadTokens >= previous.inputTokens * FOLLOW_UP_CACHE_HIT_FLOOR) return null;
  return changed(
    previous.shape.settings !== current.shape.settings ? "settings_changed" : "expired_or_short",
  );
}

export function modelUsagePurpose(value: string): ModelUsagePurpose {
  if (value.startsWith("memory-episode")) return "memory-episode";
  return (MODEL_USAGE_PURPOSES as readonly string[]).includes(value)
    ? (value as ModelUsagePurpose)
    : "other";
}

export const MODEL_REQUEST_TEXT_RETENTION_DAYS = 30;

export interface ModelRequestText {
  readonly digest: string;
  readonly text: string;
}

export interface ModelRequestTextScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export interface ModelRequestTextKeeperPort {
  keep(
    input: ModelRequestTextScope & {
      readonly seenAt: string;
      readonly texts: readonly ModelRequestText[];
    },
  ): Promise<void>;
}

export interface ModelRequestTextEntry {
  readonly digest: string;
  readonly payloadRef: string;
}

export interface ModelRequestTextIndexPort {
  touch(
    input: ModelRequestTextScope & { readonly seenAt: string; readonly digests: readonly string[] },
  ): Promise<readonly string[]>;
  record(
    input: ModelRequestTextScope & {
      readonly seenAt: string;
      readonly entries: readonly ModelRequestTextEntry[];
    },
  ): Promise<void>;
  locate(input: ModelRequestTextScope & { readonly digest: string }): Promise<string | null>;
  expired(
    input: ModelRequestTextScope & { readonly before: string; readonly limit: number },
  ): Promise<readonly ModelRequestTextEntry[]>;
  forget(input: ModelRequestTextScope & { readonly digests: readonly string[] }): Promise<void>;
}
