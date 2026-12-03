import { createHash } from "node:crypto";
import { type PromptEntry, promptCatalogEntries } from "@himawari-agent/prompt-catalog";

export function promptEntryDigest(entry: Pick<PromptEntry, "segments">): string {
  return createHash("sha256").update(JSON.stringify(entry.segments)).digest("hex");
}

export function promptCatalogVersionOf(entries: readonly PromptEntry[]): string {
  const hash = createHash("sha256");
  for (const entry of entries) hash.update(`${entry.id}\0${promptEntryDigest(entry)}\n`);
  return hash.digest("hex");
}

let processVersion: string | undefined;

export function promptCatalogVersion(): string {
  processVersion ??= promptCatalogVersionOf(promptCatalogEntries());
  return processVersion;
}
