import type { PayloadStorePort, ProductMemoryRecord } from "@himawari-agent/application";
import {
  type MemoryRewording,
  readMemoryCorrections,
  removeMemoryCorrections,
  type SealedStateFileOptions,
} from "@himawari-agent/platform-node";
import { type MemoryBatchUndoOptions, undoMemoryChangeBatch } from "./production-memory-dream.js";
import { memoryChangeKey, memoryWordingRef } from "./production-memory-write.js";

export interface MemoryCorrectionsOptions extends MemoryBatchUndoOptions {
  readonly payloads: Pick<PayloadStorePort, "get" | "put">;
}

export interface MemoryCorrectionsReport {
  readonly undone: number;
  readonly skipped: number;
  readonly reworded: number;
  readonly changedSince: number;
}

async function reword(
  file: SealedStateFileOptions,
  options: MemoryCorrectionsOptions,
  key: string,
  { memoryId, revision, text }: MemoryRewording,
): Promise<boolean> {
  const { scope, protector } = file;
  const contentRef = memoryWordingRef(key);
  const current = await options.state.read(memoryId as ProductMemoryRecord["id"]);
  if (
    current?.status !== "active" ||
    current.ownerId !== scope.ownerId ||
    current.agentId !== scope.agentId
  )
    return false;
  if (current.contentRef === contentRef) return true;
  if (current.revision !== revision) return false;
  if (!(await options.payloads.get(contentRef)))
    await options.payloads.put(
      await protector.protect({
        ...scope,
        ref: contentRef,
        contentType: "text/plain",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(text),
        createdAt: options.clock.now(),
      }),
    );
  await options.memory.restoreVersion({
    memoryId: current.id,
    expectedRevision: revision,
    contentRef,
    stance: current.attributes?.stance ?? null,
    origin: null,
    generationId: await options.book.directGeneration(scope),
  });
  return true;
}

export async function applyMemoryCorrections(
  file: SealedStateFileOptions,
  open: () => MemoryCorrectionsOptions,
): Promise<MemoryCorrectionsReport | undefined> {
  const corrections = await readMemoryCorrections(file);
  if (!corrections) return undefined;
  const options = open();
  let undone = 0;
  let skipped = 0;
  for (const batchId of corrections.undo) {
    const result = await undoMemoryChangeBatch(options, file.scope, batchId);
    undone += 1;
    skipped += result.skipped.length;
  }
  let reworded = 0;
  for (const [ordinal, entry] of corrections.reword.entries())
    if (
      await reword(file, options, memoryChangeKey(`corrections:${corrections.id}`, ordinal), entry)
    )
      reworded += 1;
  await removeMemoryCorrections(file.stateRoot);
  return { undone, skipped, reworded, changedSince: corrections.reword.length - reworded };
}
