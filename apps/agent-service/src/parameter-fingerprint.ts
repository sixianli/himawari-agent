import { createHash } from "node:crypto";
import type { RuntimeToolInvocation } from "@himawari-agent/application";

function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stable(object[key])}`)
    .join(",")}}`;
}

export function parameterFingerprint(input: unknown): string {
  return createHash("sha256").update(stable(input)).digest("hex");
}

export function callAsFingerprinted(call: RuntimeToolInvocation) {
  const { executionDeadlineAt: _deadline, toolBatchRef: _batch, ...stable } = call;
  return { ...stable, capabilityHandleRef: null };
}
