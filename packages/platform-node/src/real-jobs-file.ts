import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  OwnerRuleScope,
  PayloadProtectorPort,
  PayloadRecord,
  PayloadRef,
} from "@himawari-agent/application";

export const REAL_JOBS_FILE = "real-jobs.sealed.json";
const FILE_VERSION = 1;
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

export interface RealJobsFileOptions {
  readonly scope: Pick<OwnerRuleScope, "ownerId" | "agentId">;
  readonly protector: Pick<PayloadProtectorPort, "protect" | "unprotect">;
  readonly stateRoot: string;
}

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

const fileOf = (stateRoot: string) => path.join(stateRoot, "evals", REAL_JOBS_FILE);

async function stored(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function readRealJobs(
  options: RealJobsFileOptions,
): Promise<RealJobRound | undefined> {
  const content = await stored(fileOf(options.stateRoot));
  if (content === undefined) return undefined;
  const { version, payload } = JSON.parse(content) as {
    readonly version: unknown;
    readonly payload: Omit<PayloadRecord, "ciphertext"> & { readonly ciphertext: string };
  };
  if (version !== FILE_VERSION) invalid();
  const plaintext = await options.protector.unprotect({
    ...options.scope,
    payload: {
      ...payload,
      ciphertext: new Uint8Array(Buffer.from(payload.ciphertext, "base64")),
    },
  });
  return parseRealJobRound(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
}

export async function writeRealJobs(
  options: RealJobsFileOptions & { readonly now: string },
  round: RealJobRound,
): Promise<void> {
  const file = fileOf(options.stateRoot);
  if ((await stored(file)) !== undefined) throw new RealJobsFileError("REAL_JOBS_WAITING");
  const payload = await options.protector.protect({
    ...options.scope,
    ref: `real-jobs:${round.id}` as PayloadRef,
    contentType: "application/json",
    dataClassification: "private",
    plaintext: new TextEncoder().encode(JSON.stringify(round)),
    createdAt: options.now,
  });
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const opening = `${file}.new`;
  await writeFile(
    opening,
    `${JSON.stringify({
      version: FILE_VERSION,
      payload: { ...payload, ciphertext: Buffer.from(payload.ciphertext).toString("base64") },
    })}\n`,
    { mode: 0o600 },
  );
  await rename(opening, file);
}

export async function removeRealJobs(stateRoot: string): Promise<void> {
  await rm(fileOf(stateRoot), { force: true });
}
