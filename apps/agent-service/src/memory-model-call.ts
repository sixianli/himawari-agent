import type { ModelJob } from "./model-jobs.js";

export interface MemoryModelCall {
  readonly batchId?: string;
  readonly invocationId: string;
  readonly retryToolCall: boolean;
  readonly maxOutputTokens?: number;
  readonly requestTimeoutMs?: number;
  readonly job: ModelJob;
  readonly check: (answer: string) => void | Promise<void>;
}

const UNKNOWN_MODEL_ERROR = "MEMORY_CAPTURE_FAILED";

export class MemoryModelNotChargedError extends Error {
  readonly code: string;

  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : "MEMORY_MODEL_NOT_CHARGED", { cause });
    this.name = "MemoryModelNotChargedError";
    this.code = memoryModelErrorCode(cause);
  }
}

export function memoryModelErrorCode(error: unknown): string {
  const code =
    error !== null && typeof error === "object" && "code" in error && typeof error.code === "string"
      ? error.code
      : error instanceof Error
        ? error.message
        : "";
  return /^[A-Z][A-Z0-9_]{0,127}$/.test(code) ? code : UNKNOWN_MODEL_ERROR;
}
