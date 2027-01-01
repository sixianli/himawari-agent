import type { ScheduledJob, ScheduledJobWrite, SchedulerPort } from "@himawari-agent/application";
import { ApplicationPortError, PORT_ERROR_CODES } from "@himawari-agent/application";
import { type FailureScheduler, NO_FAILURES } from "../deterministic.js";
import { frozenCopy } from "./helpers.js";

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
