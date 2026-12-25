import { createHash } from "node:crypto";
import { convertToLlm } from "@earendil-works/pi-coding-agent";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function summary(message: unknown): boolean {
  return (
    record(message) &&
    (message["role"] === "compactionSummary" || message["role"] === "branchSummary")
  );
}

function instant(message: unknown): string | undefined {
  if (!record(message)) return undefined;
  const timestamp = message["timestamp"];
  return typeof timestamp === "number" && Number.isFinite(timestamp)
    ? new Date(timestamp).toISOString()
    : undefined;
}

const HOLE = "\u0000";

function encodingOf(message: Record<string, unknown>): readonly [string, string] {
  const [converted] = convertToLlm([message as never]);
  const content = record(converted) ? converted["content"] : undefined;
  const first = Array.isArray(content) ? content[0] : undefined;
  const text = record(first) && typeof first["text"] === "string" ? first["text"] : "";
  const [before = "", after = ""] = text.split(HOLE);
  return [before, after];
}

const RESTORED_SUMMARY_ENCODINGS = [
  [
    "compactionSummary",
    encodingOf({ role: "compactionSummary", summary: HOLE, tokensBefore: 0, timestamp: 0 }),
  ],
  ["branchSummary", encodingOf({ role: "branchSummary", summary: HOLE, fromId: "", timestamp: 0 })],
] as const;

export function summaryPoint(
  message: unknown,
): { readonly kind: string; readonly text: string } | undefined {
  if (!record(message)) return undefined;
  if (summary(message))
    return {
      kind: String(message["role"]),
      text: typeof message["summary"] === "string" ? message["summary"] : "",
    };
  if (message["role"] !== "user" || !Array.isArray(message["content"])) return undefined;
  const [only, ...rest] = message["content"];
  if (rest.length > 0 || !record(only) || typeof only["text"] !== "string") return undefined;
  const text = only["text"];
  for (const [kind, [before, after]] of RESTORED_SUMMARY_ENCODINGS) {
    if (
      before.length > 0 &&
      text.length >= before.length + after.length &&
      text.startsWith(before) &&
      text.endsWith(after)
    )
      return { kind, text: text.slice(before.length, text.length - after.length) };
  }
  return undefined;
}

function lastSummaryIndex(messages: readonly unknown[]): number {
  return messages.findLastIndex((message) => summaryPoint(message) !== undefined);
}

export function historyKeptSince(messages: readonly unknown[]): string | null {
  const last = lastSummaryIndex(messages);
  if (last < 0) return null;
  for (const message of messages.slice(last + 1)) {
    if (record(message) && message["role"] === "system") continue;
    const at = instant(message);
    if (at) return at;
  }
  return instant(messages[last]) ?? null;
}

export function lastSummaryId(messages: readonly unknown[]): string | null {
  const index = lastSummaryIndex(messages);
  const point = summaryPoint(messages[index]);
  if (!point) return null;
  const digest = createHash("sha256").update(point.text).digest("hex").slice(0, 32);
  return `${point.kind}:${instant(messages[index]) ?? "-"}:${digest}`;
}
