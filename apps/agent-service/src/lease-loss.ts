import { ApplicationPortError, PORT_ERROR_CODES } from "@himawari-agent/application";
import { ServiceStoppingError } from "./running-service.js";

const REFUSALS: ReadonlySet<string> = new Set([
  PORT_ERROR_CODES.CONFLICT,
  PORT_ERROR_CODES.NOT_AUTHORITATIVE,
  PORT_ERROR_CODES.NOT_FOUND,
]);

function storageRefused(error: ApplicationPortError): boolean {
  return error.details["sqliteCode"] !== undefined;
}

export class LeaseReplacedError extends Error {
  readonly code = "LEASE_REPLACED";

  constructor() {
    super("LEASE_REPLACED");
    this.name = "LeaseReplacedError";
  }
}

export function provesLeaseLost(error: unknown): boolean {
  if (error instanceof LeaseReplacedError || error instanceof ServiceStoppingError) return true;
  return (
    error instanceof ApplicationPortError && REFUSALS.has(error.code) && !storageRefused(error)
  );
}
