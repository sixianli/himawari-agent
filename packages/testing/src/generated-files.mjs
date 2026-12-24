import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export const generatedFilesVariable = "HIMAWARI_GENERATED_FILES";
export const leftToQueue = "left-to-queue";
export const sentToQueue = "sent-to-queue";
const outbox = ".ci-output/generated";

export function settleGenerated(
  files,
  { write = false, mode = process.env[generatedFilesVariable], root = process.cwd(), say } = {},
) {
  const stale = [...files].filter(([file, content]) => {
    const target = path.join(root, file);
    return (existsSync(target) ? readFileSync(target, "utf8") : null) !== content;
  });
  if (write) {
    for (const [file, content] of stale) {
      const target = path.join(root, file);
      if (content === null) rmSync(target);
      else {
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, content);
      }
    }
    return [];
  }
  const names = stale.map(([file]) => file);
  if (names.length === 0) return names;
  if (mode === leftToQueue) {
    (say ?? console.warn)(`GENERATED_FILES_LEFT_TO_QUEUE ${names.join(" ")}`);
    return [];
  }
  if (mode === sentToQueue) {
    mkdirSync(path.join(root, outbox), { recursive: true });
    for (const [file, content] of stale)
      writeFileSync(
        path.join(root, outbox, `${createHash("sha256").update(file).digest("hex")}.json`),
        JSON.stringify({ file, content }),
      );
  }
  return names;
}
