import {
  readSealedStateFile,
  removeSealedStateFile,
  type SealedStateFileOptions,
  sealedStateFileWaits,
  writeSealedStateFile,
} from "./sealed-state-file.js";

export const REAL_JOBS_FILE = "real-jobs.sealed.json";
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const JOBS_LIMIT = 50;
const NEEDS_LIMIT = 10;
const TITLE_LIMIT = 60;
const TEXT_LIMIT = 2000;

export interface RealJob {
  readonly id: string;
  readonly title: string;
  readonly said: string;
  readonly before?: string;
  readonly needs: readonly string[];
  readonly stopAt: string;
}

export interface RealJobRound {
  readonly id: string;
  readonly title: string;
  readonly limitMicros: number;
  readonly jobs: readonly RealJob[];
}

export class RealJobsFileError extends Error {
  readonly code: "REAL_JOBS_INVALID" | "REAL_JOBS_WAITING";
  constructor(code: RealJobsFileError["code"]) {
    super(code);
    this.name = "RealJobsFileError";
    this.code = code;
  }
}

export type RealJobsFileOptions = SealedStateFileOptions;

function invalid(): never {
  throw new RealJobsFileError("REAL_JOBS_INVALID");
}

function fields(value: unknown): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Readonly<Record<string, unknown>>;
}

function text(value: unknown, limit: number): string {
  if (typeof value !== "string" || value.trim() === "" || [...value].length > limit) invalid();
  return value.trim();
}

function name(value: unknown): string {
  if (typeof value !== "string" || !NAME.test(value)) invalid();
  return value;
}

export function parseRealJobRound(content: string): RealJobRound {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    invalid();
  }
  const round = fields(parsed);
  const { limitMicros, jobs } = round;
  if (!Number.isSafeInteger(limitMicros) || (limitMicros as number) < 1) invalid();
  if (!Array.isArray(jobs) || jobs.length === 0 || jobs.length > JOBS_LIMIT) invalid();
  const read = jobs.map((entry): RealJob => {
    const job = fields(entry);
    const { needs } = job;
    if (!Array.isArray(needs) || needs.length === 0 || needs.length > NEEDS_LIMIT) invalid();
    return {
      id: name(job["id"]),
      title: text(job["title"], TITLE_LIMIT),
      said: text(job["said"], TEXT_LIMIT),
      ...(job["before"] === undefined ? {} : { before: text(job["before"], TEXT_LIMIT) }),
      needs: needs.map((need) => text(need, TEXT_LIMIT)),
      stopAt: text(job["stopAt"], TEXT_LIMIT),
    };
  });
  if (new Set(read.map(({ id }) => id)).size !== read.length) invalid();
  return {
    id: name(round["id"]),
    title: text(round["title"], TITLE_LIMIT),
    limitMicros: limitMicros as number,
    jobs: read,
  };
}

export async function readRealJobs(
  options: RealJobsFileOptions,
): Promise<RealJobRound | undefined> {
  const content = await readSealedStateFile(
    options,
    REAL_JOBS_FILE,
    () => new RealJobsFileError("REAL_JOBS_INVALID"),
  );
  return content === undefined ? undefined : parseRealJobRound(content);
}

export async function writeRealJobs(
  options: RealJobsFileOptions & { readonly now: string },
  round: RealJobRound,
): Promise<void> {
  if (await sealedStateFileWaits(options.stateRoot, REAL_JOBS_FILE))
    throw new RealJobsFileError("REAL_JOBS_WAITING");
  await writeSealedStateFile(
    options,
    REAL_JOBS_FILE,
    `real-jobs:${round.id}`,
    JSON.stringify(round),
  );
}

export async function removeRealJobs(stateRoot: string): Promise<void> {
  await removeSealedStateFile(stateRoot, REAL_JOBS_FILE);
}
