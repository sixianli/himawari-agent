import { isSensitiveFieldName, isSensitiveQueryParameter } from "./identifiers.js";
import { redactMachineSecrets } from "./machine-secrets.js";

export function redactObservation(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") {
    try {
      const url = new URL(value);
      for (const key of [...url.searchParams.keys()]) {
        if (isSensitiveQueryParameter(key)) {
          url.searchParams.set(key, "[REDACTED]");
        }
      }
      return redactMachineSecrets(url.toString());
    } catch {
      return redactMachineSecrets(value);
    }
  }
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[REDACTED_CYCLE]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((entry) => redactObservation(entry, seen));

  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    result[key] = isSensitiveFieldName(key) ? "[REDACTED]" : redactObservation(entry, seen);
  }
  return result;
}
