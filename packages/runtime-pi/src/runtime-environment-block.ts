import {
  localizeUtcInstants,
  type RuntimeProjection,
} from "@himawari-agent/application/runtime-port";
import {
  CHAT_CONTEXT_MATERIAL_MARKER,
  CHAT_LOOK_CHANGED_MARKER,
  CHAT_MATERIAL_NOW_EMPTY,
  CHAT_MEMORY_CHANGES_MARKER,
  CHAT_MEMORY_SNAPSHOT_MARKER,
  CHAT_OWNER_RULES_MARKER,
  CHAT_RUNTIME_ENVIRONMENT_CHANGES_MARKER,
  CHAT_RUNTIME_ENVIRONMENT_MARKER,
  CHAT_SKILL_CHANGES_MARKER,
  CHAT_SOUL_CHANGED_MARKER,
  CHAT_SPEAK_FIRST_REMINDER_MARKER,
  type PromptEntry,
  promptCatalogEntries,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";

type ContextBlock = RuntimeProjection["contextBlocks"][number];

const CONTEXT_OPEN = "<himawari-context>\n";
const CONTEXT_CLOSE = "\n</himawari-context>\n";
const RUNTIME_ENVIRONMENT_KIND = "runtime-environment";
const OWNER_RULES_KIND = "owner-rules";
const SECTION_BREAK = "\n\n";
const TITLE_OPEN = "【";
const TITLE_CLOSE = "】";
const UNTITLED_SECTION = "";
const SECTION_HEADER_ID = "board.header";

function leadingText(entry: Pick<PromptEntry, "id" | "segments">): string {
  const [first] = entry.segments;
  if (first?.kind !== "text") throw new Error(`PROMPT_MARKER_PREFIX_MISSING ${entry.id}`);
  return first.text;
}

export const CONTEXT_MARKER_PREFIXES: readonly string[] = Object.freeze(
  [
    CHAT_CONTEXT_MATERIAL_MARKER,
    CHAT_OWNER_RULES_MARKER,
    CHAT_RUNTIME_ENVIRONMENT_MARKER,
    CHAT_RUNTIME_ENVIRONMENT_CHANGES_MARKER,
    CHAT_MEMORY_SNAPSHOT_MARKER,
    CHAT_MEMORY_CHANGES_MARKER,
    CHAT_SKILL_CHANGES_MARKER,
    CHAT_SOUL_CHANGED_MARKER,
    CHAT_LOOK_CHANGED_MARKER,
    CHAT_SPEAK_FIRST_REMINDER_MARKER,
  ].map((entry) => `\n${leadingText(entry)}`),
);
export const RUNTIME_ENVIRONMENT_MESSAGE_TYPE = "himawari.runtime-environment";

export function contextBlockMarker(block: ContextBlock): string {
  if (block.kind === "memory-snapshot") return CHAT_MEMORY_SNAPSHOT_MARKER.text;
  if (block.kind === "memory-changes") return CHAT_MEMORY_CHANGES_MARKER.text;
  const metadata = JSON.stringify({
    authority: block.authority,
    kind: block.kind,
    ref: block.ref,
    ...(block.sourceRef ? { sourceRef: block.sourceRef } : {}),
    ...(block.productRole ? { productRole: block.productRole } : {}),
  });
  return renderPrompt(
    block.kind === OWNER_RULES_KIND ? CHAT_OWNER_RULES_MARKER : CHAT_CONTEXT_MATERIAL_MARKER,
    { metadata },
  );
}

function sectionTitle(entry: PromptEntry): string {
  const text = leadingText(entry);
  const end = text.indexOf(TITLE_CLOSE);
  if (!text.startsWith(TITLE_OPEN) || end < 0)
    throw new Error(`PROMPT_SECTION_TITLE_MISSING ${entry.id}`);
  return text.slice(0, end + TITLE_CLOSE.length);
}

export const RUNTIME_ENVIRONMENT_SECTION_TITLES: readonly string[] = Object.freeze(
  promptCatalogEntries()
    .filter(({ id }) => id.endsWith(SECTION_HEADER_ID))
    .map(sectionTitle),
);

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function userTexts(message: Record<string, unknown>): string[] {
  const content = message["content"];
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((item) =>
    record(item) && item["type"] === "text" && typeof item["text"] === "string"
      ? [item["text"]]
      : [],
  );
}

function contextSegment(text: string): string | undefined {
  if (!text.startsWith(CONTEXT_OPEN)) return undefined;
  const end = text.indexOf(CONTEXT_CLOSE, CONTEXT_OPEN.length - 1);
  return end < 0 ? undefined : text.slice(CONTEXT_OPEN.length - 1, end);
}

interface SentEnvironment {
  readonly whole: boolean;
  readonly content: string;
}

function environmentIn(segment: string): SentEnvironment | undefined {
  const [latest] = [
    { whole: true, marker: `\n${CHAT_RUNTIME_ENVIRONMENT_MARKER.text}\n` },
    { whole: false, marker: `\n${CHAT_RUNTIME_ENVIRONMENT_CHANGES_MARKER.text}\n` },
  ]
    .map(({ whole, marker }) => ({ whole, marker, start: segment.lastIndexOf(marker) }))
    .filter(({ start }) => start >= 0)
    .sort((left, right) => right.start - left.start);
  if (!latest) return undefined;
  const content = segment.slice(latest.start + latest.marker.length);
  const next = Math.min(
    content.length,
    ...CONTEXT_MARKER_PREFIXES.map((prefix) => content.indexOf(prefix)).filter(
      (index) => index >= 0,
    ),
  );
  return { whole: latest.whole, content: content.slice(0, next) };
}

function environmentsIn(message: unknown): SentEnvironment[] {
  if (!record(message)) return [];
  if (
    message["role"] === "custom" &&
    message["customType"] === RUNTIME_ENVIRONMENT_MESSAGE_TYPE &&
    typeof message["content"] === "string"
  )
    return [environmentIn(`\n${message["content"]}`)].filter((found) => found !== undefined);
  if (message["role"] !== "user") return [];
  return userTexts(message).flatMap((text) => {
    const segment = contextSegment(text);
    return segment === undefined ? [] : (environmentIn(segment) ?? []);
  });
}

function sectionsOf(content: string): ReadonlyMap<string, string> {
  const text = `${SECTION_BREAK}${content}`;
  const starts = RUNTIME_ENVIRONMENT_SECTION_TITLES.map((title) => ({
    title,
    at: text.indexOf(`${SECTION_BREAK}${title}`),
  }))
    .filter(({ at }) => at >= 0)
    .sort((left, right) => left.at - right.at);
  const untitled = starts[0]?.at === 0 ? [] : [{ title: UNTITLED_SECTION, at: 0 }];
  const sections = [...untitled, ...starts];
  return new Map(
    sections.map(({ title, at }, index) => [
      title,
      text.slice(at + SECTION_BREAK.length, sections[index + 1]?.at ?? text.length),
    ]),
  );
}

function generationStart(messages: readonly unknown[]): number {
  return (
    messages.findLastIndex(
      (message) =>
        record(message) &&
        (message["role"] === "compactionSummary" || message["role"] === "branchSummary"),
    ) + 1
  );
}

export function runtimeEnvironmentInForce(
  messages: readonly unknown[],
): ReadonlyMap<string, string> | undefined {
  let inForce: ReadonlyMap<string, string> | undefined;
  for (const { whole, content } of messages
    .slice(generationStart(messages))
    .flatMap(environmentsIn)) {
    if (whole) inForce = sectionsOf(content);
    else if (inForce) inForce = new Map([...inForce, ...sectionsOf(content)]);
  }
  return inForce;
}

export interface RuntimeEnvironmentSending {
  readonly timeZone: string;
  readonly bySection: boolean;
}

function environmentToSend(
  content: string,
  messages: readonly unknown[],
  { timeZone, bySection }: RuntimeEnvironmentSending,
): string | undefined {
  const sent = localizeUtcInstants(content, timeZone);
  const whole = `${CHAT_RUNTIME_ENVIRONMENT_MARKER.text}\n${sent}`;
  const before = runtimeEnvironmentInForce(messages);
  if (!before) return whole;
  const now = sectionsOf(sent);
  const changed = [...now].filter(([title, text]) => before.get(title) !== text);
  const emptied = [...before].flatMap(([title, last]) => {
    const notice = `${title}${CHAT_MATERIAL_NOW_EMPTY.text}`;
    return now.has(title) || last === notice ? [] : [notice];
  });
  const sections = [...changed.map(([, text]) => text), ...emptied];
  if (sections.length === 0) return undefined;
  if (!bySection) return whole;
  return `${CHAT_RUNTIME_ENVIRONMENT_CHANGES_MARKER.text}\n${sections.join(SECTION_BREAK)}`;
}

export function runtimeEnvironmentAfterCompaction(
  messages: readonly unknown[],
  projection: RuntimeProjection,
  sending: RuntimeEnvironmentSending,
) {
  const content = projection.contextBlocks.find(
    ({ kind }) => kind === RUNTIME_ENVIRONMENT_KIND,
  )?.content;
  const environment =
    content === undefined ? undefined : environmentToSend(content, messages, sending);
  if (environment === undefined) return undefined;
  return {
    customType: RUNTIME_ENVIRONMENT_MESSAGE_TYPE,
    content: environment,
    display: false,
    details: {},
  };
}

export function splitRuntimeEnvironment(
  projection: RuntimeProjection,
  sending: RuntimeEnvironmentSending,
): {
  readonly blocks: readonly ContextBlock[];
  readonly environment: string | undefined;
} {
  const environments = projection.contextBlocks.filter(
    ({ kind }) => kind === RUNTIME_ENVIRONMENT_KIND,
  );
  if (environments.length > 1) throw new TypeError("RUNTIME_PROJECTION_DUPLICATE_ENVIRONMENT");
  const [current] = environments;
  return {
    blocks: projection.contextBlocks.filter(({ kind }) => kind !== RUNTIME_ENVIRONMENT_KIND),
    environment: current
      ? environmentToSend(current.content, projection.nativeHistory?.messages ?? [], sending)
      : undefined,
  };
}
