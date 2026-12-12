import type { AgentId, OwnerId, ProductAuthorityFence } from "@himawari-agent/domain";
import {
  RUN_ARTIFACT_KINDS,
  RUN_LOG_RETENTION_DAYS,
  type RunArtifactKindEntry,
} from "../ports/run-artifact-registry.js";
import type {
  ExpireRunLogsResult,
  RunLogArtifactRule,
  RunLogRetentionPort,
} from "../ports/run-log-retention.js";
import type { ClockPort } from "../ports/system.js";

const DAY_MS = 86_400_000;
const RUNS_PER_TRANSACTION = 20;

export type RunLogSweepTotals = Omit<ExpireRunLogsResult, "more">;

export function runLogArtifactRules(): readonly RunLogArtifactRule[] {
  return Object.values(RUN_ARTIFACT_KINDS).map((entry: RunArtifactKindEntry) => ({
    purpose: entry.purpose,
    prefix: entry.prefix,
    expires: entry.retention === "run_log",
    keptWhileUndoable: entry.keptWhileUndoable === true,
  }));
}

export class RunLogRetentionService {
  readonly #port: RunLogRetentionPort;
  readonly #clock: ClockPort;
  readonly #ownerId: OwnerId;
  readonly #agentId: AgentId;
  readonly #authority: () => ProductAuthorityFence;
  readonly #pause: () => Promise<void>;
  #running: Promise<RunLogSweepTotals> | undefined;

  constructor(options: {
    readonly port: RunLogRetentionPort;
    readonly clock: ClockPort;
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly authority: () => ProductAuthorityFence;
    readonly pause?: () => Promise<void>;
  }) {
    this.#port = options.port;
    this.#clock = options.clock;
    this.#ownerId = options.ownerId;
    this.#agentId = options.agentId;
    this.#authority = options.authority;
    this.#pause = options.pause ?? (() => new Promise((resolve) => setImmediate(resolve)));
  }

  sweep(): Promise<RunLogSweepTotals> {
    this.#running ??= this.#sweep().finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async #sweep(): Promise<RunLogSweepTotals> {
    const now = Date.parse(this.#clock.now());
    if (!Number.isFinite(now)) throw new Error("RUN_LOG_RETENTION_CLOCK_INVALID");
    const rules = runLogArtifactRules();
    const totals = {
      runs: 0,
      traceEvents: 0,
      artifacts: 0,
      payloads: 0,
      payloadsStillReferenced: 0,
      unregisteredArtifacts: 0,
    };
    for (;;) {
      const result = await this.#port.expire({
        ownerId: this.#ownerId,
        agentId: this.#agentId,
        authority: this.#authority(),
        normalEndedBefore: new Date(now - RUN_LOG_RETENTION_DAYS.normal * DAY_MS).toISOString(),
        problemEndedBefore: new Date(now - RUN_LOG_RETENTION_DAYS.problem * DAY_MS).toISOString(),
        rules,
        runLimit: RUNS_PER_TRANSACTION,
        expiredAt: new Date(now).toISOString(),
      });
      totals.runs += result.runs;
      totals.traceEvents += result.traceEvents;
      totals.artifacts += result.artifacts;
      totals.payloads += result.payloads;
      totals.payloadsStillReferenced += result.payloadsStillReferenced;
      totals.unregisteredArtifacts += result.unregisteredArtifacts;
      if (!result.more) return totals;
      await this.#pause();
    }
  }
}
