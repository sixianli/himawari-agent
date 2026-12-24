import { ApplicationPortError, PORT_ERROR_CODES } from "@himawari-agent/application";
import {
  ProductionAuthorityLifecycleError,
  storageRefused,
} from "./production-authority-lifecycle.js";

const REFUSALS: ReadonlySet<string> = new Set([
  PORT_ERROR_CODES.CONFLICT,
  PORT_ERROR_CODES.NOT_AUTHORITATIVE,
  PORT_ERROR_CODES.NOT_FOUND,
]);

export class LeaseReplacedError extends Error {
  readonly code = "LEASE_REPLACED";

  constructor() {
    super("LEASE_REPLACED");
    this.name = "LeaseReplacedError";
  }
}

export function provesLeaseLost(error: unknown): boolean {
  if (error instanceof LeaseReplacedError || error instanceof ProductionAuthorityLifecycleError)
    return true;
  return (
    error instanceof ApplicationPortError && REFUSALS.has(error.code) && !storageRefused(error)
  );
}
