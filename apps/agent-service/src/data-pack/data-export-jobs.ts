import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DataPackProgress, DataPackSummary } from "./build-data-pack.js";
import { stableCodeOf } from "./data-pack-messages.js";

export const DATA_EXPORT_CANCELLED = "DATA_EXPORT_CANCELLED";
export const DATA_EXPORT_NOT_FOUND = "DATA_EXPORT_NOT_FOUND";
export const DATA_EXPORT_NOT_CANCELLABLE = "DATA_EXPORT_NOT_CANCELLABLE";
export const DATA_EXPORT_BUSY = "DATA_EXPORT_BUSY";
export const DATA_EXPORT_INTERRUPTED = "DATA_EXPORT_INTERRUPTED";
export const DATA_EXPORT_RETENTION_MS = 24 * 60 * 60 * 1000;
export const DATA_EXPORT_KEY_LIMIT = 64;
export const DATA_EXPORT_ATTEMPTS = 3;

const ID_PREFIX = "data-export:";
const FOLDER = /^[A-Za-z0-9_-]{22}$/u;
const JOB_FILE = "job.json";
const PACK_FILE = "pack.zip";
const SERVICE_CLOSING = "DATA_EXPORT_SERVICE_CLOSING";

type StoredState = "running" | "ready" | "failed" | "cancelled";

interface StoredJob {
  readonly exportId: string;
  readonly idempotencyKeys: readonly string[];
  readonly state: StoredState;
  readonly attempts: number;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly failureCode: string | null;
  readonly expiresAt: string | null;
  readonly built: DataPackSummary | null;
}

export interface DataExportJobView {
  readonly exportId: string | null;
  readonly state: StoredState | "expired" | "none";
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly failureCode: string | null;
  readonly expiresAt: string | null;
  readonly progress: DataPackProgress | null;
  readonly built: DataPackSummary | null;
}

export interface DataExportBuildInput {
  readonly workDirectory: string;
  readonly target: string;
  readonly startedAt: string;
  readonly signal: AbortSignal;
  readonly onProgress: (progress: DataPackProgress) => void;
}

export interface DataExportJobsOptions {
  readonly directory: string;
  readonly now: () => string;
  readonly build: (input: DataExportBuildInput) => Promise<DataPackSummary>;
  readonly retentionMs?: number;
  readonly onFinished?: (outcome: {
    readonly exportId: string;
    readonly state: "ready" | "failed";
  }) => void;
}

export interface DataExportFile {
  readonly filePath: string;
  readonly fileName: string;
  readonly sizeBytes: number;
}

const nothing = (
  exportId: string | null,
  state: DataExportJobView["state"],
): DataExportJobView => ({
  exportId,
  state,
  startedAt: null,
  finishedAt: null,
  failureCode: null,
  expiresAt: null,
  progress: null,
  built: null,
});

const folderOf = (exportId: string) => exportId.slice(ID_PREFIX.length);

export const exportFileName = (summary: DataPackSummary) =>
  `himawari-export-${summary.exportedAt.slice(0, 10)}.zip`;

export class DataExportJobs {
  readonly #options: DataExportJobsOptions;
  #job: StoredJob | null = null;
  #progress: DataPackProgress | null = null;
  #building: { readonly abort: AbortController; readonly settled: Promise<void> } | null = null;
  #release: NodeJS.Timeout | null = null;

  constructor(options: DataExportJobsOptions) {
    this.#options = options;
  }

  resume(): void {
    this.#job = this.#load();
    const job = this.#current();
    this.#clearFolders(job?.state === "running" || job?.state === "ready" ? job.exportId : null);
    if (job?.state === "ready") this.#releaseLater(job);
    if (job?.state === "running") this.#build(job);
  }

  start(idempotencyKey: string): { readonly exportId: string; readonly replayed: boolean } {
    const current = this.#current();
    if (current?.state === "running" || current?.state === "ready") {
      if (current.idempotencyKeys.includes(idempotencyKey))
        return { exportId: current.exportId, replayed: true };
      if (current.state === "running") {
        if (current.idempotencyKeys.length >= DATA_EXPORT_KEY_LIMIT)
          throw new Error(DATA_EXPORT_BUSY);
        this.#save({
          ...current,
          idempotencyKeys: [...current.idempotencyKeys, idempotencyKey],
        });
        return { exportId: current.exportId, replayed: false };
      }
    }
    if (this.#building) throw new Error(DATA_EXPORT_BUSY);
    this.#forgetRelease();
    this.#clearFolders(null);
    const job: StoredJob = {
      exportId: `${ID_PREFIX}${randomBytes(16).toString("base64url")}`,
      idempotencyKeys: [idempotencyKey],
      state: "running",
      attempts: 0,
      startedAt: this.#options.now(),
      finishedAt: null,
      failureCode: null,
      expiresAt: null,
      built: null,
    };
    this.#build(job);
    return { exportId: job.exportId, replayed: false };
  }

  cancel(exportId: string): { readonly exportId: string; readonly replayed: boolean } {
    const job = this.#current();
    if (job?.exportId !== exportId) throw new Error(DATA_EXPORT_NOT_FOUND);
    if (job.state === "cancelled") return { exportId, replayed: true };
    if (job.state === "failed") throw new Error(DATA_EXPORT_NOT_CANCELLABLE);
    this.#forgetRelease();
    this.#save({
      ...job,
      state: "cancelled",
      finishedAt: this.#options.now(),
      expiresAt: null,
      built: null,
    });
    if (this.#building) this.#building.abort.abort(new Error(DATA_EXPORT_CANCELLED));
    else this.#clearFolders(null);
    return { exportId, replayed: false };
  }

  view(exportId: string | null): DataExportJobView {
    const job = this.#current();
    if (exportId === null) {
      if (job === null || job.state === "cancelled") return nothing(null, "none");
    } else if (job?.exportId !== exportId) return nothing(exportId, "expired");
    if (job === null) return nothing(exportId, "expired");
    return {
      exportId: job.exportId,
      state: job.state,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      failureCode: job.failureCode,
      expiresAt: job.expiresAt,
      progress: job.state === "running" ? this.#progress : null,
      built: job.built,
    };
  }

  file(exportId: string): DataExportFile | null {
    const job = this.#current();
    if (job?.exportId !== exportId || job.state !== "ready" || !job.built) return null;
    return {
      filePath: path.join(this.#folder(exportId), PACK_FILE),
      fileName: exportFileName(job.built),
      sizeBytes: job.built.sizeBytes,
    };
  }

  async close(): Promise<void> {
    this.#forgetRelease();
    this.#building?.abort.abort(new Error(SERVICE_CLOSING));
    await this.#building?.settled;
  }

  #current(): StoredJob | null {
    const job = this.#job;
    if (job?.expiresAt && Date.parse(this.#options.now()) >= Date.parse(job.expiresAt)) {
      this.#forgetRelease();
      this.#clearFolders(null);
      rmSync(path.join(this.#options.directory, JOB_FILE), { force: true });
      this.#job = null;
    }
    return this.#job;
  }

  #build(job: StoredJob): void {
    if (job.attempts >= DATA_EXPORT_ATTEMPTS) {
      this.#finish(job.exportId, { failureCode: DATA_EXPORT_INTERRUPTED });
      return;
    }
    const folder = this.#folder(job.exportId);
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    this.#save({ ...job, attempts: job.attempts + 1 });
    this.#progress = null;
    const abort = new AbortController();
    const settled = this.#options
      .build({
        workDirectory: path.join(folder, "work"),
        target: path.join(folder, PACK_FILE),
        startedAt: job.startedAt,
        signal: abort.signal,
        onProgress: (progress) => {
          this.#progress = progress;
        },
      })
      .then(
        (built) => ({ built }),
        (error: unknown) => ({ failureCode: stableCodeOf(error, "DATA_EXPORT_FAILED") }),
      )
      .then((outcome) => {
        this.#building = null;
        this.#progress = null;
        rmSync(path.join(folder, "work"), { recursive: true, force: true });
        if (abort.signal.aborted) {
          if (this.#job?.state === "cancelled") this.#clearFolders(null);
          return;
        }
        this.#finish(job.exportId, outcome);
      });
    this.#building = { abort, settled };
  }

  #finish(
    exportId: string,
    outcome: { readonly built: DataPackSummary } | { readonly failureCode: string },
  ): void {
    const job = this.#job;
    if (job?.exportId !== exportId || job.state !== "running") return;
    const finishedAt = this.#options.now();
    if ("failureCode" in outcome) {
      this.#clearFolders(null);
      this.#save({ ...job, state: "failed", finishedAt, failureCode: outcome.failureCode });
      this.#options.onFinished?.({ exportId, state: "failed" });
      return;
    }
    const ready: StoredJob = {
      ...job,
      state: "ready",
      finishedAt,
      expiresAt: new Date(Date.parse(finishedAt) + this.#retentionMs()).toISOString(),
      built: outcome.built,
    };
    this.#save(ready);
    this.#releaseLater(ready);
    this.#options.onFinished?.({ exportId, state: "ready" });
  }

  #retentionMs(): number {
    return this.#options.retentionMs ?? DATA_EXPORT_RETENTION_MS;
  }

  #releaseLater(job: StoredJob): void {
    this.#forgetRelease();
    const left = Date.parse(job.expiresAt ?? "") - Date.parse(this.#options.now());
    this.#release = setTimeout(() => void this.#current(), Math.max(0, left));
    this.#release.unref();
  }

  #forgetRelease(): void {
    if (this.#release) clearTimeout(this.#release);
    this.#release = null;
  }

  #folder(exportId: string): string {
    return path.join(this.#options.directory, folderOf(exportId));
  }

  #clearFolders(kept: string | null): void {
    let names: readonly string[];
    try {
      names = readdirSync(this.#options.directory);
    } catch {
      return;
    }
    for (const name of names)
      if (FOLDER.test(name) && (kept === null || name !== folderOf(kept)))
        rmSync(path.join(this.#options.directory, name), { recursive: true, force: true });
  }

  #save(job: StoredJob): void {
    mkdirSync(this.#options.directory, { recursive: true, mode: 0o700 });
    const file = path.join(this.#options.directory, JOB_FILE);
    writeFileSync(`${file}.next`, JSON.stringify(job), { mode: 0o600 });
    renameSync(`${file}.next`, file);
    this.#job = job;
  }

  #load(): StoredJob | null {
    try {
      return JSON.parse(
        readFileSync(path.join(this.#options.directory, JOB_FILE), "utf8"),
      ) as StoredJob;
    } catch {
      return null;
    }
  }
}
