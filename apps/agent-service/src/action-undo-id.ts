import { createHash } from "node:crypto";

const UNDO_ID_PREFIX = "action-undo:";

export function undoEntryId(id: string, afterAttempt?: string): string {
  const source = afterAttempt === undefined ? id : JSON.stringify([id, afterAttempt]);
  return `${UNDO_ID_PREFIX}${createHash("sha256").update(source).digest("hex")}`;
}

export function isUndoEntryId(id: string | null): boolean {
  return id?.startsWith(UNDO_ID_PREFIX) ?? false;
}
