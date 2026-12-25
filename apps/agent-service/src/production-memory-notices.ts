import type {
  MemoryBookStorePort,
  MemoryChangeBatch,
  MemoryChangeBatchStorePort,
  MemoryImportBatch,
  ThreadMemoryNoticesPort,
} from "@himawari-agent/application";
import type { MessageMemoryNoticeV3 } from "@himawari-agent/gateway-contracts";

const RUNS_PER_LOOKUP = 200;

export function shownAsChange(
  kind: MemoryChangeBatch["kind"],
): kind is Exclude<MessageMemoryNoticeV3["kind"], "import"> {
  return kind === "dream" || kind === "cascade";
}

type BatchReader = Pick<MemoryChangeBatchStorePort, "listItems" | "listFlags">;

async function noticeFor(
  store: BatchReader,
  batches: readonly MemoryChangeBatch[],
): Promise<MessageMemoryNoticeV3 | undefined> {
  const kept = batches.filter((batch) => batch.undoneAt === null && shownAsChange(batch.kind));
  const first = kept[0];
  if (!first || !shownAsChange(first.kind)) return undefined;
  const changed = new Set<string>();
  const trashed = new Set<string>();
  const unsure = new Set<string>();
  const stale = new Set<string>();
  for (const batch of kept) {
    for (const item of await store.listItems(batch.id))
      if (item.undoneRevision === null)
        (item.action === "trashed" ? trashed : changed).add(item.memoryId);
    for (const flag of await store.listFlags(batch.id))
      if (flag.flag === "unsure") unsure.add(flag.memoryId);
      else if (flag.flag === "stale") stale.add(flag.memoryId);
  }
  for (const memoryId of trashed) changed.delete(memoryId);
  const notice = {
    batchId: first.id,
    batchIds: kept.map(({ id }) => id),
    kind: first.kind,
    stored: 0,
    changed: changed.size,
    trashed: trashed.size,
    unsure: unsure.size,
    stale: stale.size,
    rulesChanged: 0,
    rulesWaiting: 0,
    rulesUnsure: 0,
  };
  const shown =
    first.kind === "dream"
      ? notice.trashed > 0
      : notice.changed + notice.trashed + notice.unsure + notice.stale > 0;
  return shown ? notice : undefined;
}

function importNotice(batches: readonly MemoryImportBatch[]): MessageMemoryNoticeV3 | undefined {
  const [first] = batches;
  return first
    ? {
        batchId: first.id,
        batchIds: batches.map(({ id }) => id),
        kind: "import",
        stored: batches.reduce((total, { itemCount }) => total + itemCount, 0),
        changed: 0,
        trashed: 0,
        unsure: 0,
        stale: 0,
        rulesChanged: 0,
        rulesWaiting: 0,
        rulesUnsure: 0,
      }
    : undefined;
}

export function answersOfRuns(
  messages: Parameters<ThreadMemoryNoticesPort["notices"]>[0]["messages"],
): ReadonlyMap<string, string> {
  const answers = new Map<string, string>();
  for (const message of messages)
    if (message.role === "agent" && message.runId) answers.set(message.runId, message.id);
  return new Map([...answers].slice(-RUNS_PER_LOOKUP));
}

export function memoryNoticesReader(
  store: Pick<MemoryChangeBatchStorePort, "listForRuns" | "listItems" | "listFlags">,
  book: Pick<MemoryBookStorePort, "listImportBatchesForRuns">,
): ThreadMemoryNoticesPort {
  return {
    async notices({ ownerId, agentId, messages }) {
      const anchors = answersOfRuns(messages);
      const runIds = [...anchors.keys()];
      if (runIds.length === 0) return new Map();
      const wanted = { ownerId: ownerId as never, agentId: agentId as never, runIds };
      const imported = new Map<string, MemoryImportBatch[]>();
      for (const batch of await book.listImportBatchesForRuns(wanted)) {
        const anchor = batch.file?.runId ? anchors.get(batch.file.runId) : undefined;
        if (anchor && batch.undoneAt === null)
          imported.set(anchor, [...(imported.get(anchor) ?? []), batch]);
      }
      const batches = await store.listForRuns(wanted);
      const grouped = new Map<string, Map<MemoryChangeBatch["kind"], MemoryChangeBatch[]>>();
      for (const batch of batches) {
        const anchor = batch.sourceRunId ? anchors.get(batch.sourceRunId) : undefined;
        if (!anchor) continue;
        const kinds =
          grouped.get(anchor) ?? new Map<MemoryChangeBatch["kind"], MemoryChangeBatch[]>();
        kinds.set(batch.kind, [...(kinds.get(batch.kind) ?? []), batch]);
        grouped.set(anchor, kinds);
      }
      const notices = new Map<string, MessageMemoryNoticeV3[]>();
      for (const [anchor, kept] of imported) {
        const notice = importNotice(kept);
        if (notice) notices.set(anchor, [notice]);
      }
      for (const [anchor, kinds] of grouped)
        for (const group of kinds.values()) {
          const notice = await noticeFor(store, group);
          if (notice) notices.set(anchor, [...(notices.get(anchor) ?? []), notice]);
        }
      return notices;
    },
  };
}
