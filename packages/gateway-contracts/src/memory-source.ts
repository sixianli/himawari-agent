export const REMINDER_SOURCE_PREFIX = "memory-content:reminder:";
export const EXTERNAL_PROPOSAL_MEMORY_PREFIX = "memory:mcp:";
export const EXTERNAL_DIRECT_BATCH_PREFIX = "batch-direct-";
export const EXTERNAL_CONTENT_SOURCE_REF_PREFIX = "external-content:";

export type MemorySourceState =
  | "jump"
  | "reminder"
  | "owner"
  | "external"
  | "external_direct"
  | "import"
  | "deleted"
  | "tidy"
  | "unavailable";

export interface MemorySourceFacts {
  readonly memoryId: string;
  readonly importBatchId: string | null;
  readonly sourceThreadId: string | null;
  readonly sourceMessageId: string | null;
  readonly sourceRefs: readonly string[];
  readonly history: readonly { readonly sourceDeleted: boolean }[];
}

export function memorySourceState(item: MemorySourceFacts): MemorySourceState {
  if (item.importBatchId) return "import";
  if (item.memoryId.startsWith("memory:owner:")) return "owner";
  if (
    item.memoryId.startsWith(EXTERNAL_PROPOSAL_MEMORY_PREFIX) &&
    item.memoryId.includes(`:${EXTERNAL_DIRECT_BATCH_PREFIX}`)
  )
    return "external_direct";
  if (item.memoryId.startsWith(EXTERNAL_PROPOSAL_MEMORY_PREFIX)) return "external";
  if (item.sourceThreadId) {
    if (item.sourceMessageId) return "jump";
    const refs = item.sourceRefs.filter(
      (ref) => !ref.startsWith(EXTERNAL_CONTENT_SOURCE_REF_PREFIX),
    );
    return refs.length > 0 && refs.every((ref) => ref.startsWith(REMINDER_SOURCE_PREFIX))
      ? "reminder"
      : "unavailable";
  }
  return item.history[0]?.sourceDeleted ? "deleted" : "tidy";
}

export const MEMORY_ORIGIN_NAMES = [
  "owner",
  "file",
  "import",
  "agent",
  "reminder",
  "inferred",
  "mail",
  "web",
  "app",
  "document",
  "perception",
  "outside",
  "unchecked",
] as const;
export type MemoryOriginName = (typeof MEMORY_ORIGIN_NAMES)[number];

const REFERENCE_ORIGINS: ReadonlySet<MemoryOriginName> = new Set([
  "mail",
  "web",
  "app",
  "document",
  "perception",
  "outside",
  "unchecked",
]);

export function isReferenceOrigin(origin: MemoryOriginName): boolean {
  return REFERENCE_ORIGINS.has(origin);
}

const ORIGIN_RANKS: Readonly<Partial<Record<MemoryOriginName, number>>> = {
  owner: 3,
  file: 2,
  import: 2,
  agent: 1,
  reminder: 1,
  inferred: 1,
};

export function memoryOriginRank(origin: MemoryOriginName): number {
  return ORIGIN_RANKS[origin] ?? 0;
}

export function mergedOutsideOrigin(
  origins: Iterable<MemoryOriginName>,
): MemoryOriginName | undefined {
  const found = new Set([...origins].filter(isReferenceOrigin));
  if (found.size === 0) return undefined;
  const [only] = found;
  return found.size === 1 && only !== undefined && only !== "unchecked" ? only : "outside";
}

export function isMemoryOriginName(value: unknown): value is MemoryOriginName {
  return typeof value === "string" && (MEMORY_ORIGIN_NAMES as readonly string[]).includes(value);
}
