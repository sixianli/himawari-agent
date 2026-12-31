import {
  readSealedStateFile,
  removeSealedStateFile,
  type SealedStateFileOptions,
  sealedStateFileWaits,
  writeSealedStateFile,
} from "./sealed-state-file.js";

export const MEMORY_CORRECTIONS_FILE = "memory-corrections.sealed.json";
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const REFERENCE = /^[\w:.-]{1,256}$/u;
const ENTRIES_LIMIT = 100;
const TEXT_LIMIT = 2000;

export interface MemoryRewording {
  readonly memoryId: string;
  readonly revision: number;
  readonly text: string;
}

export interface MemoryCorrections {
  readonly id: string;
  readonly undo: readonly string[];
  readonly reword: readonly MemoryRewording[];
}

export class MemoryCorrectionsFileError extends Error {
  readonly code: "MEMORY_CORRECTIONS_INVALID" | "MEMORY_CORRECTIONS_WAITING";
  constructor(code: MemoryCorrectionsFileError["code"]) {
    super(code);
    this.name = "MemoryCorrectionsFileError";
    this.code = code;
  }
}

function invalid(): never {
  throw new MemoryCorrectionsFileError("MEMORY_CORRECTIONS_INVALID");
}

function matching(value: unknown, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) invalid();
  return value;
}

function list(value: unknown): readonly unknown[] {
  if (!Array.isArray(value) || value.length > ENTRIES_LIMIT) invalid();
  return value;
}

export function parseMemoryCorrections(content: string): MemoryCorrections {
  let parsed: Readonly<Record<string, unknown>>;
  try {
    parsed = JSON.parse(content);
  } catch {
    invalid();
  }
  if (parsed === null || typeof parsed !== "object") invalid();
  const undo = list(parsed["undo"]).map((batch) => matching(batch, REFERENCE));
  const reword = list(parsed["reword"]).map((entry): MemoryRewording => {
    if (entry === null || typeof entry !== "object") invalid();
    const { memoryId, revision, text } = entry as Readonly<Record<string, unknown>>;
    if (!Number.isSafeInteger(revision) || (revision as number) < 1) invalid();
    if (typeof text !== "string" || text.trim() === "" || [...text].length > TEXT_LIMIT) invalid();
    return {
      memoryId: matching(memoryId, REFERENCE),
      revision: revision as number,
      text: text.trim(),
    };
  });
  if (undo.length + reword.length === 0) invalid();
  return { id: matching(parsed["id"], NAME), undo, reword };
}

export async function readMemoryCorrections(
  options: SealedStateFileOptions,
): Promise<MemoryCorrections | undefined> {
  const content = await readSealedStateFile(
    options,
    MEMORY_CORRECTIONS_FILE,
    () => new MemoryCorrectionsFileError("MEMORY_CORRECTIONS_INVALID"),
  );
  return content === undefined ? undefined : parseMemoryCorrections(content);
}

export async function writeMemoryCorrections(
  options: SealedStateFileOptions & { readonly now: string },
  corrections: MemoryCorrections,
): Promise<void> {
  if (await sealedStateFileWaits(options.stateRoot, MEMORY_CORRECTIONS_FILE))
    throw new MemoryCorrectionsFileError("MEMORY_CORRECTIONS_WAITING");
  await writeSealedStateFile(
    options,
    MEMORY_CORRECTIONS_FILE,
    `memory-corrections:${corrections.id}`,
    JSON.stringify(corrections),
  );
}

export async function removeMemoryCorrections(stateRoot: string): Promise<void> {
  await removeSealedStateFile(stateRoot, MEMORY_CORRECTIONS_FILE);
}
