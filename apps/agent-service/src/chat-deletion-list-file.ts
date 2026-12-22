import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import type { ListedChatDeletion } from "@himawari-agent/application";

const FORMAT = 1;

export interface ChatDeletionList {
  read(): Promise<readonly ListedChatDeletion[] | undefined>;
  write(deletions: readonly ListedChatDeletion[]): Promise<void>;
}

export function chatDeletionListFile(file: string): ChatDeletionList {
  let written: string | undefined;
  return {
    async read() {
      let text: string;
      try {
        text = await readFile(file, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
      const saved = JSON.parse(text) as { format: number; deletions: ListedChatDeletion[] };
      if (saved.format !== FORMAT) throw new Error("CHAT_DELETION_LIST_UNREADABLE");
      written = text;
      return saved.deletions;
    },
    async write(deletions) {
      const text = `${JSON.stringify({ format: FORMAT, deletions })}\n`;
      if (text === written) return;
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const next = `${file}.${randomUUID()}`;
      try {
        const handle = await open(next, "wx", 0o600);
        try {
          await handle.writeFile(text);
          await handle.sync();
        } finally {
          await handle.close();
        }
        await rename(next, file);
      } catch (error) {
        await rm(next, { force: true });
        throw error;
      }
      written = text;
    },
  };
}
