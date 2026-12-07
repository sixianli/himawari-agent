import { createHash } from "node:crypto";
import type { FetchFunction } from "@earendil-works/pi-ai";
import { convertToLlm } from "@earendil-works/pi-coding-agent";
import type { ModelRequestShape } from "@himawari-agent/application/runtime-port";

const SYSTEM_FIELDS = new Set(["system", "instructions", "systemInstruction"]);
const TOOL_FIELDS = new Set(["tools"]);
const MESSAGE_FIELDS = new Set(["messages", "input", "contents"]);
const SYSTEM_ROLES = new Set(["system", "developer"]);

export interface RequestShapeObservation {
  readonly fetch: FetchFunction;
  readonly latest: () => ModelRequestShape | undefined;
}

function digest(value: unknown): string {
  return createHash("sha256")
    .update(value === undefined ? "" : JSON.stringify(value))
    .digest("hex")
    .slice(0, 16);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

let summaryMarker: string | null | undefined;

function compactionSummaryMarker(): string | null {
  if (summaryMarker !== undefined) return summaryMarker;
  const probe = "\u0000";
  const [converted] = convertToLlm([
    { role: "compactionSummary", summary: probe, tokensBefore: 0, timestamp: 0 },
  ] as Parameters<typeof convertToLlm>[0]);
  const content = converted?.content;
  const text = Array.isArray(content) && content[0]?.type === "text" ? content[0].text : undefined;
  const at = text?.indexOf(probe) ?? -1;
  summaryMarker =
    text !== undefined && at > 0 ? JSON.stringify(text.slice(0, at)).slice(1, -1) : null;
  return summaryMarker;
}

export function requestShapeOf(body: string): ModelRequestShape | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  const fields = record(parsed);
  if (fields === undefined) return undefined;
  const system: unknown[] = [];
  const tools: unknown[] = [];
  const settings: Record<string, unknown> = {};
  let messages: unknown[] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (key === "model") continue;
    if (SYSTEM_FIELDS.has(key)) system.push(value);
    else if (TOOL_FIELDS.has(key)) tools.push(value);
    else if (MESSAGE_FIELDS.has(key) && Array.isArray(value)) messages = value;
    else settings[key] = value;
  }
  let leading = 0;
  while (leading < messages.length) {
    const role = record(messages[leading])?.["role"];
    if (typeof role !== "string" || !SYSTEM_ROLES.has(role)) break;
    system.push(messages[leading]);
    leading += 1;
  }
  const conversation = messages.slice(leading);
  const marker = compactionSummaryMarker();
  const summaryAt =
    marker === null
      ? -1
      : conversation.findIndex((message) => JSON.stringify(message).includes(marker));
  return {
    system: digest(system),
    tools: digest(tools),
    settings: digest(settings),
    messages: conversation.map(digest),
    compactionSummaryAt: summaryAt >= 0 ? summaryAt : null,
  };
}

export function observeRequestShape(fetch: FetchFunction): RequestShapeObservation {
  let latest: ModelRequestShape | undefined;
  return {
    fetch: async (input, init) => {
      if (typeof init?.body === "string") latest = requestShapeOf(init.body) ?? latest;
      return fetch(input, init);
    },
    latest: () => latest,
  };
}
