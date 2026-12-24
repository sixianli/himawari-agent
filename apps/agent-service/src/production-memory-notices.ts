import type {
  MemoryChangeBatch,
  MemoryChangeBatchStorePort,
  ThreadMemoryNoticesPort,
} from "@himawari-agent/application";
import type { MessageMemoryNoticeV3 } from "@himawari-agent/gateway-contracts";

const RUNS_PER_LOOKUP = 200;

type BatchReader = Pick<MemoryChangeBatchStorePort, "listItems" | "listFlags" | "listRules">;

async function noticeFor(
  store: BatchReader,
  batches: readonly MemoryChangeBatch[],
): Promise<MessageMemoryNoticeV3 | undefined> {
  const kept = batches.filter((batch) => batch.undoneAt === null && batch.kind !== "episode");
  const first = kept[0];
  if (!first || first.kind === "episode") return undefined;
  const changed = new Set<string>();
  const trashed = new Set<string>();
  const unsure = new Set<string>();
  const stale = new Set<string>();
  const rulesChanged = new Set<string>();
  const rulesWaiting = new Set<string>();
  const rulesUnsure = new Set<string>();
  for (const batch of kept) {
    for (const item of await store.listItems(batch.id))
      if (item.undoneRevision === null)
        (item.action === "trashed" ? trashed : changed).add(item.memoryId);
    for (const flag of await store.listFlags(batch.id))
      if (flag.flag === "unsure") unsure.add(flag.memoryId);
      else if (flag.flag === "stale") stale.add(flag.memoryId);
    for (const rule of await store.listRules(batch.id))
      if (rule.undoneRevision === null)
        if (rule.action === "updated") rulesChanged.add(rule.ruleId);
        else if (rule.action === "suspended") rulesWaiting.add(rule.ruleId);
        else if (rule.action === "unsure") rulesUnsure.add(rule.ruleId);
  }
  for (const memoryId of trashed) changed.delete(memoryId);
  const notice = {
    batchId: first.id,
    batchIds: kept.map(({ id }) => id),
    kind: first.kind,
    changed: changed.size,
    trashed: trashed.size,
    unsure: unsure.size,
    stale: stale.size,
    rulesChanged: rulesChanged.size,
    rulesWaiting: rulesWaiting.size,
    rulesUnsure: rulesUnsure.size,
  };
  const shown =
    first.kind === "dream"
      ? notice.trashed > 0
      : notice.changed +
          notice.trashed +
          notice.unsure +
          notice.stale +
          notice.rulesChanged +
          notice.rulesWaiting +
          notice.rulesUnsure >
        0;
  return shown ? notice : undefined;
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
  store: Pick<MemoryChangeBatchStorePort, "listForRuns" | "listItems" | "listFlags" | "listRules">,
): ThreadMemoryNoticesPort {
  return {
    async notices({ ownerId, agentId, messages }) {
      const anchors = answersOfRuns(messages);
      const runIds = [...anchors.keys()];
      if (runIds.length === 0) return new Map();
      const batches = await store.listForRuns({
        ownerId: ownerId as never,
        agentId: agentId as never,
        runIds,
      });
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
      for (const [anchor, kinds] of grouped)
        for (const group of kinds.values()) {
          const notice = await noticeFor(store, group);
          if (notice) notices.set(anchor, [...(notices.get(anchor) ?? []), notice]);
        }
      return notices;
    },
  };
}
