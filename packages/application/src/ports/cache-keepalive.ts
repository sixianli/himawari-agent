import type { PayloadRecord } from "./observability.js";

export interface CacheKeepaliveScope {
  readonly ownerId: string;
  readonly agentId: string;
}

export interface CacheKeepaliveThread extends CacheKeepaliveScope {
  readonly threadId: string;
}

export const CACHE_KEEPALIVE_STOP_REASONS = [
  "spent_more_than_a_rewrite",
  "not_read_from_cache",
  "failed",
  "model_changed",
  "superseded",
  "cannot_replay",
  "expired",
] as const;

export type CacheKeepaliveStopReason = (typeof CACHE_KEEPALIVE_STOP_REASONS)[number];

interface CacheKeepaliveFacts extends CacheKeepaliveThread {
  readonly modelRef: string;
  readonly provider: string;
  readonly model: string;
  readonly retentionMs: number;
  readonly promptTokens: number;
  readonly sentAt: string;
  readonly nextAt: string;
  readonly rewriteCostMicros: number;
}

export interface CacheKeepaliveStart extends CacheKeepaliveFacts {
  readonly payload: PayloadRecord;
}

export interface CacheKeepaliveState extends CacheKeepaliveFacts {
  readonly payloadRef: string | null;
  readonly spentMicros: number;
  readonly warmCount: number;
  readonly stoppedAt: string | null;
  readonly stopReason: CacheKeepaliveStopReason | null;
}

export interface CacheKeepaliveStorePort {
  remember(input: CacheKeepaliveStart): Promise<void>;
  active(scope: CacheKeepaliveScope): Promise<readonly CacheKeepaliveState[]>;
  warmed(
    input: CacheKeepaliveThread & {
      readonly payloadRef: string;
      readonly sentAt: string;
      readonly nextAt: string;
      readonly costMicros: number;
    },
  ): Promise<boolean>;
  stop(
    input: CacheKeepaliveThread & {
      readonly payloadRef: string;
      readonly at: string;
      readonly reason: CacheKeepaliveStopReason;
    },
  ): Promise<boolean>;
}
