import { pathToFileURL } from "node:url";

export const AUDIT_CHUNK_SCENES = 10;
export const SLOWEST_CHUNK_MARGIN = 1.25;

export function chunkScenes(scenes, size = AUDIT_CHUNK_SCENES) {
  const chunks = [];
  for (let at = 0; at < scenes.length; at += size) chunks.push(scenes.slice(at, at + size));
  return chunks;
}

export function roomForNextChunk({ elapsed, budget, durations }) {
  if (durations.length === 0) return elapsed < budget;
  return elapsed + Math.max(...durations) * SLOWEST_CHUNK_MARGIN <= budget;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv[2] === "--room") {
    const [elapsed, budget, ...durations] = process.argv.slice(3).map(Number);
    process.exit(roomForNextChunk({ elapsed, budget, durations }) ? 0 : 1);
  }
  const scenes = (process.argv[2] ?? "").split(",").filter(Boolean);
  for (const chunk of chunkScenes(scenes)) console.log(chunk.join(","));
}
