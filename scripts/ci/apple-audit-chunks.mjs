import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { auditSceneNames, DEMO_SCENES } from "./apple-audit-scenes.mjs";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

export const AUDIT_CHUNK_SCENES = 10;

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

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [first, second] = process.argv.slice(2);
  let scenes;
  if (first === "--shard") {
    const all = auditSceneNames(readFileSync(path.join(repositoryRoot, DEMO_SCENES), "utf8"));
    scenes = shardScenes(all, second);
  } else {
    scenes = (first ?? "").split(",").filter(Boolean);
  }
  for (const chunk of chunkScenes(scenes)) console.log(chunk.join(","));
}
