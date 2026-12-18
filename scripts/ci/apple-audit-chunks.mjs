import { pathToFileURL } from "node:url";

export const AUDIT_CHUNK_SCENES = 10;

export function chunkScenes(scenes, size = AUDIT_CHUNK_SCENES) {
  const chunks = [];
  for (let at = 0; at < scenes.length; at += size) chunks.push(scenes.slice(at, at + size));
  return chunks;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const scenes = (process.argv[2] ?? "").split(",").filter(Boolean);
  for (const chunk of chunkScenes(scenes)) console.log(chunk.join(","));
}
