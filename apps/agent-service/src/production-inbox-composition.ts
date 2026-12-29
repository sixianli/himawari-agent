import {
  ApplicationPortError,
  INBOX_LOOP_DEFAULTS,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ProductConfiguration,
} from "@himawari-agent/application";
import {
  SqlitePersistenceError,
  type SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { type InboxScope, ProductionInbox } from "./production-inbox.js";
import { type InboxDelivery, InboxLoop, ProductionInboxWorker } from "./production-inbox-worker.js";
import type { ModelOutageBreaker, RetryBackoffSettings } from "./retry-backoff.js";

export function inboxRetrySettings(configuration: ProductConfiguration): RetryBackoffSettings {
  const policy = configuration.runPolicy?.inbox ?? {};
  return Object.freeze({
    firstRetryMs: (policy.firstRetrySeconds ?? INBOX_LOOP_DEFAULTS.firstRetrySeconds) * 1000,
    longestRetryMs:
      (policy.longestRetryMinutes ?? INBOX_LOOP_DEFAULTS.longestRetryMinutes) * 60_000,
  });
}

export interface MakeWayAfter {
  readonly ownerWaitMs: number;
  readonly reminderWaitMs: number;
  readonly eventWaitMs: number;
}

export function makeWayAfter(configuration: ProductConfiguration): MakeWayAfter {
  const policy = configuration.runPolicy?.inbox ?? {};
  return Object.freeze({
    ownerWaitMs: (policy.ownerWaitSeconds ?? INBOX_LOOP_DEFAULTS.ownerWaitSeconds) * 1000,
    reminderWaitMs: (policy.reminderWaitSeconds ?? INBOX_LOOP_DEFAULTS.reminderWaitSeconds) * 1000,
    eventWaitMs: (policy.eventWaitSeconds ?? INBOX_LOOP_DEFAULTS.eventWaitSeconds) * 1000,
  });
}

export function ownerHeardWithinMs(configuration: ProductConfiguration): number | undefined {
  const seconds =
    configuration.runPolicy?.inbox?.ownerHeardWithinSeconds ??
    INBOX_LOOP_DEFAULTS.ownerHeardWithinSeconds;
  return seconds === 0 ? undefined : seconds * 1000;
}

export function inboxApprovalWaitMs(configuration: ProductConfiguration): number {
  return (
    (configuration.runPolicy?.inbox?.runTimeoutMinutes ?? INBOX_LOOP_DEFAULTS.runTimeoutMinutes) *
    60_000
  );
}

function failureFacts(error: unknown): Record<string, string> {
  const name = error instanceof Error ? error.name : "unknown";
  if (!(error instanceof ApplicationPortError || error instanceof SqlitePersistenceError))
    return { error: name };
  const { sqliteCode, workerCode, operation } = error.details;
  return {
    error: name,
    code: sqliteCode ?? workerCode ?? error.code,
    ...(operation === undefined ? {} : { operation }),
  };
}

export function productionInbox(options: {
  readonly configuration: ProductConfiguration;
  readonly repository: Pick<SqliteProductStateRepository, "inbox">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: () => string;
  readonly delivery?: InboxDelivery;
  readonly model?: ModelOutageBreaker;
  readonly onDiagnostic?: (event: Record<string, string>) => void;
}) {
  const { configuration, payloads, protector } = options;
  const policy = configuration.runPolicy?.inbox ?? {};
  const clock = { now: options.clock };
  const scope = {
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
  } as InboxScope;
  const store = options.repository.inbox();
  const {
    idleSeconds,
    runTimeoutMinutes: _runTimeoutMinutes,
    eventsPerRun,
    firstRetrySeconds: _firstRetrySeconds,
    longestRetryMinutes: _longestRetryMinutes,
    ownerWaitSeconds: _ownerWaitSeconds,
    reminderWaitSeconds: _reminderWaitSeconds,
    eventWaitSeconds: _eventWaitSeconds,
    ownerHeardWithinSeconds: _ownerHeardWithinSeconds,
    ...limits
  } = policy;
  const retry = inboxRetrySettings(configuration);
  const inbox = new ProductionInbox({
    scope,
    store,
    payloads,
    protector,
    clock,
    limits,
  });
  const diagnostic = options.onDiagnostic ?? (() => undefined);
  if (!options.delivery) return { inbox, worker: undefined, loop: undefined };
  const worker = new ProductionInboxWorker({
    scope,
    inbox,
    store,
    payloads,
    protector,
    clock,
    delivery: options.delivery,
    ...(eventsPerRun === undefined ? {} : { eventsPerRun }),
    ...(limits.maxAttempts === undefined ? {} : { maxAttempts: limits.maxAttempts }),
    retry: () => retry,
    ...(options.model ? { model: options.model } : {}),
    onFailure: (entryId, error) =>
      diagnostic({
        event: "inbox.failed",
        entryId,
        ...failureFacts(error),
      }),
  });
  const loop = new InboxLoop({
    worker,
    intervalMs: (idleSeconds ?? INBOX_LOOP_DEFAULTS.idleSeconds) * 1000,
    onFailure: (error) =>
      diagnostic({
        event: "inbox.loop_failed",
        ...failureFacts(error),
      }),
  });
  inbox.onQueued(() => loop.wake());
  options.model?.onRecovered(() => loop.wake());
  return { inbox, worker, loop };
}
