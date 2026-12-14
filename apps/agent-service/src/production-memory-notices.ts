import type {
  MemoryChangeBatch,
  MemoryChangeBatchStorePort,
  ThreadMemoryNoticesPort,
} from "@himawari-agent/application";
import type { MessageMemoryNoticeV3 } from "@himawari-agent/gateway-contracts";

const RUNS_PER_LOOKUP = 200;

async function noticeFor(
  store: Pick<MemoryChangeBatchStorePort, "listItems" | "listFlags" | "listRules">,
  batch: MemoryChangeBatch,
): Promise<MessageMemoryNoticeV3 | undefined> {
  if (batch.undoneAt !== null || batch.kind === "episode") return undefined;
  const items = (await store.listItems(batch.id)).filter(
    ({ undoneRevision }) => undoneRevision === null,
  );
  const flags = await store.listFlags(batch.id);
  const rules = (await store.listRules(batch.id)).filter(
    ({ undoneRevision }) => undoneRevision === null,
  );
  const kind = batch.kind;
  const notice = {
    batchId: batch.id,
    kind,
    changed: items.filter(({ action }) => action !== "trashed").length,
    trashed: items.filter(({ action }) => action === "trashed").length,
    unsure: flags.filter(({ flag }) => flag === "unsure").length,
    stale: flags.filter(({ flag }) => flag === "stale").length,
    rulesChanged: rules.filter(({ action }) => action === "updated").length,
    rulesWaiting: rules.filter(({ action }) => action === "suspended").length,
    rulesUnsure: rules.filter(({ action }) => action === "unsure").length,
  };
  const shown =
    batch.kind === "dream"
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

export function memoryNoticesReader(
  store: Pick<MemoryChangeBatchStorePort, "listForRuns" | "listItems" | "listFlags" | "listRules">,
): ThreadMemoryNoticesPort {
  return {
    async notices({ ownerId, agentId, messages }) {
      const anchors = new Map<string, string>();
      for (const message of messages)
        if (message.role === "agent" && message.runId) anchors.set(message.runId, message.id);
      const runIds = [...anchors.keys()].slice(-RUNS_PER_LOOKUP);
      if (runIds.length === 0) return new Map();
      const batches = await store.listForRuns({
        ownerId: ownerId as never,
        agentId: agentId as never,
        runIds,
      });
      const notices = new Map<string, MessageMemoryNoticeV3[]>();
      for (const batch of batches) {
        const anchor = batch.sourceRunId ? anchors.get(batch.sourceRunId) : undefined;
        if (!anchor) continue;
        const notice = await noticeFor(store, batch);
        if (!notice) continue;
        notices.set(anchor, [...(notices.get(anchor) ?? []), notice]);
      }
      return notices;
    },
  };
}
