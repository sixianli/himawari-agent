import { createHash } from "node:crypto";

const UNDO_ID_PREFIX = "action-undo:";

export function undoEntryId(id: string): string {
  return `${UNDO_ID_PREFIX}${createHash("sha256").update(id).digest("hex")}`;
}

export function isUndoEntryId(id: string | null): boolean {
  return id?.startsWith(UNDO_ID_PREFIX) ?? false;
}
