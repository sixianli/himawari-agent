import { mkdir } from "node:fs/promises";
import path from "node:path";

export const HOST_CONTROL_DIRECTORY_NAMES: readonly string[] = Object.freeze([
  ".himawari-recovery",
  ".himawari-trash",
]);

export async function ensureHostControlDirectories(workspace: string): Promise<void> {
  for (const name of HOST_CONTROL_DIRECTORY_NAMES)
    await mkdir(path.join(workspace, name), { mode: 0o700 }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      },
    );
}
