import type {
  AuthorityLeasePort,
  AuthorityLeaseRecord,
  ClockPort,
  ScheduledJob,
  ScheduledJobWrite,
  SchedulerPort,
  WorkerRunEvent,
  WorkerRunPort,
  WorkerRunRequest,
} from "@himawari-agent/application";
import { ApplicationPortError, PORT_ERROR_CODES } from "@himawari-agent/application";
import type { AgentAuthorityLease, AgentId, AuthorityLeaseId } from "@himawari-agent/domain";
import { type FailureScheduler, NO_FAILURES } from "../deterministic.js";
import { frozenCopy } from "./helpers.js";

export class ScriptedWorkerRunPort implements WorkerRunPort {
  private readonly events: readonly WorkerRunEvent[];
  private readonly eventsByWorker: Readonly<Record<string, readonly WorkerRunEvent[]>>;
  private readonly replays = new Map<
    string,
    { readonly fingerprint: string; readonly events: readonly WorkerRunEvent[] }
  >();
  private readonly requests: WorkerRunRequest[] = [];
  private readonly cancellations = new Map<string, string>();

  constructor(
    events: readonly WorkerRunEvent[] = [],
    eventsByWorker: Readonly<Record<string, readonly WorkerRunEvent[]>> = {},
  ) {
    this.events = frozenCopy([...events]);
    this.eventsByWorker = frozenCopy(eventsByWorker);
  }

  async *run(request: WorkerRunRequest): AsyncIterable<WorkerRunEvent> {
    const fingerprint = JSON.stringify(request);
    const replay = this.replays.get(request.idempotencyKey);
    if (replay && replay.fingerprint !== fingerprint) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.CONFLICT,
        `Worker idempotency key ${request.idempotencyKey} was reused with another request`,
        { idempotencyKey: request.idempotencyKey },
      );
    }
    const events = replay?.events ?? this.eventsByWorker[request.workerRunId] ?? this.events;
    if (!replay) {
      this.requests.push(frozenCopy(request));
      this.replays.set(request.idempotencyKey, {
        fingerprint,
        events: frozenCopy([...events]),
      });
    }
    for (const event of events) {
      yield frozenCopy({ ...event, workerRunId: request.workerRunId });
    }
  }

  async cancel(workerRunId: string, reasonCode: string): Promise<void> {
    this.cancellations.set(workerRunId, reasonCode);
  }

  observedRequests(): readonly WorkerRunRequest[] {
    return this.requests.map(frozenCopy);
  }

  cancellationReason(workerRunId: string): string | undefined {
    return this.cancellations.get(workerRunId);
  }
}

export class InMemoryScheduler implements SchedulerPort {
  private readonly jobs = new Map<string, ScheduledJob>();
  private readonly failures: FailureScheduler;

  constructor(failures: FailureScheduler = NO_FAILURES) {
    this.failures = failures;
  }

  async read(jobId: string): Promise<ScheduledJob | undefined> {
    const job = this.jobs.get(jobId);
    return job ? frozenCopy(job) : undefined;
  }

  async upsert(job: ScheduledJobWrite, expectedRevision: number | null): Promise<ScheduledJob> {
    this.failures.checkpoint("scheduler.upsert");
    const current = this.jobs.get(job.id);
    const currentRevision = current?.revision ?? null;
    if (currentRevision !== expectedRevision) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.CONFLICT,
        `Scheduled job ${job.id} revision conflict`,
        {
          jobId: job.id,
          expectedRevision: String(expectedRevision),
          currentRevision: String(currentRevision),
        },
      );
    }
    const stored = frozenCopy({ ...job, revision: (current?.revision ?? 0) + 1 });
    this.jobs.set(job.id, stored);
    return frozenCopy(stored);
  }

  async listDue(at: string, limit: number): Promise<readonly ScheduledJob[]> {
    return [...this.jobs.values()]
      .filter((job) => job.status === "active" && job.nextRunAt <= at)
      .sort(
        (left, right) =>
          left.nextRunAt.localeCompare(right.nextRunAt) || left.id.localeCompare(right.id),
      )
      .slice(0, limit)
      .map(frozenCopy);
  }

  async cancel(jobId: string, expectedRevision: number): Promise<ScheduledJob> {
    this.failures.checkpoint("scheduler.cancel");
    const current = this.jobs.get(jobId);
    if (!current) {
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, `Job ${jobId} not found`, {
        jobId,
      });
    }
    if (current.revision !== expectedRevision) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.CONFLICT,
        `Scheduled job ${jobId} revision conflict`,
        {
          jobId,
          expectedRevision: String(expectedRevision),
          currentRevision: String(current.revision),
        },
      );
    }
    if (current.status === "cancelled") return frozenCopy(current);
    const cancelled = frozenCopy({
      ...current,
      revision: current.revision + 1,
      status: "cancelled" as const,
    });
    this.jobs.set(jobId, cancelled);
    return frozenCopy(cancelled);
  }
}

export class InMemoryAuthorityLeasePort implements AuthorityLeasePort {
  private readonly records = new Map<AgentId, AuthorityLeaseRecord>();
  private readonly fencingTokens = new Map<AgentId, number>();
  private readonly clock: ClockPort;
  private readonly failures: FailureScheduler;

  constructor(clock: ClockPort, failures: FailureScheduler = NO_FAILURES) {
    this.clock = clock;
    this.failures = failures;
  }

  async claim(lease: AgentAuthorityLease, durationMs: number): Promise<AuthorityLeaseRecord> {
    this.failures.checkpoint("authority.claim");
    this.assertDuration(durationMs);
    const current = await this.current(lease.agentId);
    if (current) {
      if (current.lease.id === lease.id && current.lease.holderId === lease.holderId) {
        return frozenCopy(current);
      }
      throw new ApplicationPortError(
        PORT_ERROR_CODES.CONFLICT,
        `Agent ${lease.agentId} already has a live authority lease`,
        { agentId: lease.agentId, currentLeaseId: current.lease.id },
      );
    }

    const fencingToken = (this.fencingTokens.get(lease.agentId) ?? 0) + 1;
    this.fencingTokens.set(lease.agentId, fencingToken);
    const acquiredAt = this.clock.now();
    const record = frozenCopy({
      lease,
      fencingToken,
      acquiredAt,
      expiresAt: this.expiresAt(durationMs),
    });
    this.records.set(lease.agentId, record);
    return frozenCopy(record);
  }

  async current(agentId: AgentId): Promise<AuthorityLeaseRecord | undefined> {
    const current = this.records.get(agentId);
    if (!current || current.expiresAt <= this.clock.now()) return undefined;
    return frozenCopy(current);
  }

  async renew(leaseId: AuthorityLeaseId, durationMs: number): Promise<AuthorityLeaseRecord> {
    this.failures.checkpoint("authority.renew");
    this.assertDuration(durationMs);
    const entry = [...this.records.entries()].find(([, record]) => record.lease.id === leaseId);
    if (!entry) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_FOUND,
        `Authority lease ${leaseId} not found`,
        { leaseId },
      );
    }
    const [agentId, current] = entry;
    const renewed = frozenCopy({ ...current, expiresAt: this.expiresAt(durationMs) });
    this.records.set(agentId, renewed);
    return frozenCopy(renewed);
  }

  async release(leaseId: AuthorityLeaseId): Promise<void> {
    this.failures.checkpoint("authority.release");
    const entry = [...this.records.entries()].find(([, record]) => record.lease.id === leaseId);
    if (!entry) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_FOUND,
        `Authority lease ${leaseId} not found`,
        { leaseId },
      );
    }
    this.records.delete(entry[0]);
  }

  private assertDuration(durationMs: number): void {
    if (!Number.isSafeInteger(durationMs) || durationMs <= 0) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "Authority lease duration must be a positive integer",
        { durationMs: String(durationMs) },
      );
    }
  }

  private expiresAt(durationMs: number): string {
    return new Date(new Date(this.clock.now()).valueOf() + durationMs).toISOString();
  }
}
