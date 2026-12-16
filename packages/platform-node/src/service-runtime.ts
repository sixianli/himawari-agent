import { fstatSync } from "node:fs";
import process from "node:process";
import { redactMachineSecrets } from "@himawari-agent/sensitive-capture";

export const SERVICE_RUNTIME_ERROR_CODES = Object.freeze({
  ARGUMENT_INVALID: "SERVICE_ARGUMENT_INVALID",
  PROFILE_FORBIDDEN: "SERVICE_PROFILE_FORBIDDEN",
  PUBLIC_MODE_INCOMPLETE: "SERVICE_PUBLIC_MODE_INCOMPLETE",
  STARTUP_FAILED: "SERVICE_STARTUP_FAILED",
} as const);

export interface ServiceArguments {
  readonly configurationPath: string;
  readonly workerTokenPath: string;
  readonly profile: "production";
}

export function parseServiceArguments(arguments_: readonly string[]): ServiceArguments {
  const values = new Map<string, string>();
  for (let index = 0; index < arguments_.length; index += 2) {
    const name = arguments_[index];
    const value = arguments_[index + 1];
    if (!name?.startsWith("--") || !value || value.startsWith("--") || values.has(name)) {
      throw new Error(SERVICE_RUNTIME_ERROR_CODES.ARGUMENT_INVALID);
    }
    values.set(name, value);
  }
  if (
    values.size !== 3 ||
    !values.has("--config") ||
    !values.has("--worker-token-file") ||
    !values.has("--profile")
  ) {
    throw new Error(SERVICE_RUNTIME_ERROR_CODES.ARGUMENT_INVALID);
  }
  if (values.get("--profile") !== "production") {
    throw new Error(SERVICE_RUNTIME_ERROR_CODES.PROFILE_FORBIDDEN);
  }
  return Object.freeze({
    configurationPath: values.get("--config") as string,
    workerTokenPath: values.get("--worker-token-file") as string,
    profile: "production",
  });
}

export function stableErrorCode(error: unknown): string {
  if (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    /^[A-Z][A-Z0-9_]{0,127}$/.test(error.code)
  ) {
    return error.code;
  }
  if (error instanceof Error && /^[A-Z][A-Z0-9_]{0,127}$/.test(error.message)) {
    return error.message;
  }
  return SERVICE_RUNTIME_ERROR_CODES.STARTUP_FAILED;
}

export function portErrorSite(error: unknown): string | undefined {
  if (
    error === null ||
    typeof error !== "object" ||
    !("code" in error) ||
    typeof error.code !== "string" ||
    !error.code.startsWith("PORT_") ||
    !("message" in error) ||
    typeof error.message !== "string"
  )
    return undefined;
  return error.message.slice(0, 200);
}

export function failureReason(error: unknown): string | undefined {
  if (stableErrorCode(error) !== SERVICE_RUNTIME_ERROR_CODES.STARTUP_FAILED) return undefined;
  if (!(error instanceof Error)) return typeof error;
  return `${error.name}: ${error.message}`.slice(0, 300);
}

export const FAILURE_EVENT_TERMS = Object.freeze([
  "failed",
  "failure",
  "error",
  "timeout",
  "lost",
  "quarantined",
  "child_exit",
  "child_error",
  "retryable",
] as const);

export const NON_FATAL_FAILURE_EVENTS = Object.freeze([
  "memory.embedding_catch_up_failed",
  "magpie-models.discovery_failed",
] as const);

const JOURNAL_ERROR = 3;
const JOURNAL_WARNING = 4;

export function diagnosticJournalPriority(
  diagnostic: Readonly<Record<string, unknown>>,
): typeof JOURNAL_ERROR | typeof JOURNAL_WARNING | undefined {
  const event = String(diagnostic["event"] ?? "").toLowerCase();
  if (!FAILURE_EVENT_TERMS.some((term) => event.includes(term))) return undefined;
  return (NON_FATAL_FAILURE_EVENTS as readonly string[]).includes(event)
    ? JOURNAL_WARNING
    : JOURNAL_ERROR;
}

const journalConnections = new WeakMap<object, boolean>();

function writesToJournal(output: NodeJS.WritableStream): boolean {
  const known = journalConnections.get(output);
  if (known !== undefined) return known;
  const stream = process.env["JOURNAL_STREAM"];
  const fd = (output as { readonly fd?: unknown }).fd;
  let connected = false;
  if (stream && typeof fd === "number") {
    try {
      const { dev, ino } = fstatSync(fd);
      connected = stream === `${dev}:${ino}`;
    } catch {
      connected = false;
    }
  }
  journalConnections.set(output, connected);
  return connected;
}

export function writeServiceDiagnostic(
  output: NodeJS.WritableStream,
  diagnostic: Readonly<Record<string, string | number | boolean | readonly string[]>>,
): void {
  const serialized = JSON.stringify({ timestamp: new Date().toISOString(), ...diagnostic });
  const priority = writesToJournal(output) ? diagnosticJournalPriority(diagnostic) : undefined;
  output.write(
    `${priority === undefined ? "" : `<${priority}>`}${redactMachineSecrets(serialized)}\n`,
  );
}

export async function waitForTerminationSignal(): Promise<"SIGINT" | "SIGTERM"> {
  return new Promise((resolve) => {
    const keepAlive = setInterval(() => undefined, 60_000);
    const settle = (signal: "SIGINT" | "SIGTERM") => {
      clearInterval(keepAlive);
      process.off("SIGINT", onInterrupt);
      process.off("SIGTERM", onTerminate);
      resolve(signal);
    };
    const onInterrupt = () => settle("SIGINT");
    const onTerminate = () => settle("SIGTERM");
    process.once("SIGINT", onInterrupt);
    process.once("SIGTERM", onTerminate);
  });
}
