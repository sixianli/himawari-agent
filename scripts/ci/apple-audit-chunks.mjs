import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { auditSceneNames, DEMO_SCENES } from "./apple-audit-scenes.mjs";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

export const AUDIT_CHUNK_SCENES = 10;
export const SLOWEST_CHUNK_MARGIN = 1.25;

export function chunkScenes(scenes, size = AUDIT_CHUNK_SCENES) {
  const chunks = [];
  for (let at = 0; at < scenes.length; at += size) chunks.push(scenes.slice(at, at + size));
  return chunks;
}

export function shardScenes(scenes, shard) {
  const [index, count] = String(shard).split("/").map(Number);
  if (
    !Number.isInteger(index) ||
    !Number.isInteger(count) ||
    count < 1 ||
    index < 0 ||
    index >= count
  )
    throw new Error(`shard must look like 0/3, got ${shard}`);
  return scenes.filter((_, offset) => offset % count === index);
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
  let scenes;
  if (process.argv[2] === "--shard") {
    const all = auditSceneNames(readFileSync(path.join(repositoryRoot, DEMO_SCENES), "utf8"));
    scenes = shardScenes(all, process.argv[3]);
  } else {
    scenes = (process.argv[2] ?? "").split(",").filter(Boolean);
  }
  for (const chunk of chunkScenes(scenes)) console.log(chunk.join(","));
}
