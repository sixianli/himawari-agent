import { createHash } from "node:crypto";
import {
  type ModelRequestPart,
  type ModelRequestPartSection,
  type ModelRequestParts,
  type ModelRequestText,
  soulVersionIn,
  splitOwnSections,
} from "@himawari-agent/application/runtime-port";
import { approximateTokens } from "./compaction-prefix.js";
import { compactionSummaryMarker } from "./compaction-summary-marker.js";
import { CONTEXT_MARKER_PREFIXES } from "./runtime-environment-block.js";

const SYSTEM_FIELDS = new Set(["system", "instructions", "systemInstruction"]);
const MESSAGE_FIELDS = new Set(["messages", "input", "contents"]);
const SYSTEM_ROLES = new Set(["system", "developer"]);
const CONTEXT_OPEN = "<himawari-context>";
const CONTEXT_CLOSE = "</himawari-context>";
const OWNER_OPEN = "<owner-message>";
const OUTSIDE_OPEN = "<outside-events>";
const FIXED_MARKER_KINDS: readonly [string, string][] = [
  ["[Himawari 运行环境说明", "runtime-environment"],
  ["[Himawari 记忆清单", "memory-snapshot"],
  ["[记忆变化", "memory-changes"],
  ["[Himawari 技能清单的变化", "skill-changes"],
  ["[Himawari Soul 换了版本", "soul"],
  ["[Himawari 换了样子", "look"],
  ["[Himawari 提醒", "speak-first-reminder"],
];

type Fields = Record<string, unknown>;

function fields(value: unknown): Fields | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : undefined;
}

const texts = new WeakMap<ModelRequestPart, string>();

function part(
  section: ModelRequestPartSection,
  kind: string,
  name: string,
  text: string,
): ModelRequestPart {
  const made = {
    section,
    kind,
    name,
    weight: approximateTokens(text),
    digest: createHash("sha256").update(text).digest("hex").slice(0, 32),
  };
  texts.set(made, text);
  return made;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((item) => {
      const entry = fields(item);
      if (typeof entry?.["text"] === "string") return entry["text"];
      if (entry?.["type"] === "tool_result") return textOf(entry["content"]);
      return "";
    })
    .join("");
}

function soulName(text: string): string {
  return `Soul 第 ${soulVersionIn(text) ?? "?"} 版`;
}

function systemSections(text: string): ModelRequestPart[] {
  const { rest, own } = splitOwnSections(text);
  const sections = rest
    .split(/^(?=# )/mu)
    .filter((section) => section.trim().length > 0)
    .map((section) => {
      const heading = section.split("\n")[0] ?? "";
      return part(
        "system",
        "section",
        heading.startsWith("# ") ? heading.slice(2).trim() : "preface",
        section,
      );
    });
  return [
    ...sections,
    ...own.map(({ kind, text }) =>
      part("system", kind, kind === "soul" ? soulName(text) : kind, text),
    ),
  ];
}

function toolParts(tools: unknown): ModelRequestPart[] {
  if (!Array.isArray(tools)) return [];
  return tools.map((tool) => {
    const entry = fields(tool);
    const name = fields(entry?.["function"])?.["name"] ?? entry?.["name"];
    return part("tools", "tool", typeof name === "string" ? name : "tool", JSON.stringify(tool));
  });
}

function materialKind(block: string): string {
  for (const [prefix, kind] of FIXED_MARKER_KINDS) if (block.startsWith(prefix)) return kind;
  const metadata = /^\[[^{\n]*(\{[^\n]*\})/u.exec(block)?.[1];
  if (metadata !== undefined) {
    const kind = fields(safeJson(metadata.slice(0, metadata.lastIndexOf("}") + 1)))?.["kind"];
    if (typeof kind === "string") return kind;
  }
  return "material";
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function contextBlocks(context: string, section: ModelRequestPartSection): ModelRequestPart[] {
  const starts = [0];
  for (const prefix of CONTEXT_MARKER_PREFIXES) {
    let at = context.indexOf(prefix);
    while (at >= 0) {
      starts.push(at + 1);
      at = context.indexOf(prefix, at + 1);
    }
  }
  const sorted = [...new Set(starts)].sort((left, right) => left - right);
  return sorted
    .map((start, index) => context.slice(start, sorted[index + 1] ?? context.length))
    .filter((block) => block.trim().length > 0)
    .map((block, index) => {
      const kind = index === 0 && !block.startsWith("[") ? "time" : materialKind(block);
      const name = kind === "soul" ? soulName(block) : kind;
      return section === "material"
        ? part(section, kind, name, block)
        : part(section, "material", name, block);
    });
}

function splitTurn(text: string): { context: string | undefined; said: string | undefined } {
  const open = text.indexOf(CONTEXT_OPEN);
  const close = text.indexOf(CONTEXT_CLOSE);
  const context =
    open >= 0 && close > open ? text.slice(open + CONTEXT_OPEN.length, close).trim() : undefined;
  const rest = close > open && open >= 0 ? text.slice(close + CONTEXT_CLOSE.length) : text;
  return { context, said: rest.trim().length > 0 ? rest.trim() : undefined };
}

function isTurn(text: string): boolean {
  return text.includes(OWNER_OPEN) || text.includes(OUTSIDE_OPEN);
}

interface Item {
  readonly role: string;
  readonly raw: unknown;
  readonly text: string;
}

function separateToolResults(message: unknown): unknown[] {
  const entry = fields(message);
  const content = entry?.["content"];
  if (
    entry?.["role"] !== "user" ||
    !Array.isArray(content) ||
    !content.some((block) => fields(block)?.["type"] === "tool_result")
  )
    return [message];
  return content.map((block) => ({ ...entry, content: [block] }));
}

function messageItems(messages: readonly unknown[]): Item[] {
  return messages.flatMap(separateToolResults).map((message) => {
    const entry = fields(message) ?? {};
    const role = typeof entry["role"] === "string" ? entry["role"] : String(entry["type"] ?? "");
    return { role, raw: message, text: textOf(entry["content"] ?? entry["output"]) };
  });
}

function toolCalls(raw: unknown): { id: string; name: string; text: string }[] {
  const entry = fields(raw) ?? {};
  const calls: { id: string; name: string; text: string }[] = [];
  if (Array.isArray(entry["tool_calls"]))
    for (const call of entry["tool_calls"]) {
      const value = fields(call) ?? {};
      const fn = fields(value["function"]) ?? {};
      calls.push({
        id: String(value["id"] ?? ""),
        name: String(fn["name"] ?? "tool"),
        text: String(fn["arguments"] ?? ""),
      });
    }
  if (Array.isArray(entry["content"]))
    for (const block of entry["content"]) {
      const value = fields(block) ?? {};
      if (value["type"] === "tool_use")
        calls.push({
          id: String(value["id"] ?? ""),
          name: String(value["name"] ?? "tool"),
          text: JSON.stringify(value["input"] ?? {}),
        });
    }
  if (entry["type"] === "function_call")
    calls.push({
      id: String(entry["call_id"] ?? ""),
      name: String(entry["name"] ?? "tool"),
      text: String(entry["arguments"] ?? ""),
    });
  return calls;
}

function toolResultId(raw: unknown): string | undefined {
  const entry = fields(raw) ?? {};
  if (entry["role"] === "tool") return String(entry["tool_call_id"] ?? "");
  if (entry["type"] === "function_call_output") return String(entry["call_id"] ?? "");
  if (Array.isArray(entry["content"]))
    for (const block of entry["content"]) {
      const value = fields(block);
      if (value?.["type"] === "tool_result") return String(value["tool_use_id"] ?? "");
    }
  return undefined;
}

function loadedTools(raw: unknown): { name: string; text: string }[] | undefined {
  const content = fields(raw)?.["content"];
  if (!Array.isArray(content)) return undefined;
  const changes = content.flatMap((block) => {
    const entry = fields(block);
    if (entry?.["type"] === "tool_removal") return [[]];
    if (entry?.["type"] !== "tool_addition") return [];
    const definition = fields(fields(entry["tool"])?.["definition"]);
    const name = definition?.["name"];
    return [[{ name: typeof name === "string" ? name : "tool", text: JSON.stringify(definition) }]];
  });
  return changes.length === content.length && changes.length > 0 ? changes.flat() : undefined;
}

function conversationParts(messages: readonly unknown[]): ModelRequestPart[] {
  const items = messageItems(messages);
  let current = -1;
  items.forEach((item, index) => {
    if (item.role === "user" && isTurn(item.text)) current = index;
  });
  const marker = compactionSummaryMarker();
  const names = new Map<string, string>();
  const out: ModelRequestPart[] = [];
  items.forEach((item, index) => {
    const section: ModelRequestPartSection = current >= 0 && index > current ? "steps" : "history";
    if (marker !== null && JSON.stringify(item.raw).includes(marker)) {
      out.push(part("summary", "summary", "summary", item.text));
      return;
    }
    const loaded = SYSTEM_ROLES.has(item.role) ? loadedTools(item.raw) : undefined;
    if (loaded !== undefined) {
      for (const tool of loaded) out.push(part(section, "tool", tool.name, tool.text));
      return;
    }
    const resultId = toolResultId(item.raw);
    if (resultId !== undefined) {
      out.push(part(section, "tool_result", names.get(resultId) ?? "tool", item.text));
      return;
    }
    if (item.role === "assistant" || item.role === "function_call" || item.role === "model") {
      const calls = toolCalls(item.raw);
      if (item.text.trim().length > 0) out.push(part(section, "assistant", "assistant", item.text));
      for (const call of calls) {
        names.set(call.id, call.name);
        out.push(part(section, "tool_call", call.name, call.text));
      }
      return;
    }
    const { context, said } = splitTurn(item.text);
    if (index === current) {
      if (context !== undefined) out.push(...contextBlocks(context, "material"));
      if (said !== undefined) {
        const outside = said.startsWith(OUTSIDE_OPEN);
        out.push(
          part(
            "message",
            outside ? "outside" : "owner",
            outside ? "outside-events" : "owner-message",
            said,
          ),
        );
      }
      return;
    }
    if (context !== undefined) out.push(...contextBlocks(context, section));
    if (said !== undefined) out.push(part(section, "owner", "owner-message", said));
  });
  return out;
}

export function requestPartsOf(body: string): ModelRequestParts | undefined {
  return requestPartsAndTexts(body)?.parts;
}

export function requestPartsAndTexts(
  body: string,
): { readonly parts: ModelRequestParts; readonly texts: readonly ModelRequestText[] } | undefined {
  const parsed = fields(safeJson(body));
  if (parsed === undefined) return undefined;
  const system: ModelRequestPart[] = [];
  let tools: ModelRequestPart[] = [];
  let messages: unknown[] = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (SYSTEM_FIELDS.has(key)) system.push(...systemSections(textOf(value)));
    else if (key === "tools") tools = toolParts(value);
    else if (MESSAGE_FIELDS.has(key) && Array.isArray(value)) messages = value;
  }
  let leading = 0;
  while (leading < messages.length) {
    const entry = fields(messages[leading]);
    const role = entry?.["role"];
    if (typeof role !== "string" || !SYSTEM_ROLES.has(role)) break;
    system.push(...systemSections(textOf(entry?.["content"])));
    leading += 1;
  }
  const parts = [...tools, ...system, ...conversationParts(messages.slice(leading))];
  const unique = new Map<string, string>();
  for (const made of parts) unique.set(made.digest, texts.get(made) ?? "");
  return {
    parts,
    texts: [...unique].map(([digest, text]) => ({ digest, text })),
  };
}
