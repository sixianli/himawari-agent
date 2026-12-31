import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { auditSceneNames, DEMO_SCENES, scenesOverBaseline } from "./apple-audit-scenes.mjs";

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

export const SLOW_SCENE_SECONDS = 300;
const SLOWEST_SHOWN = 5;

export function auditReport(log, planned) {
  const seconds = new Map();
  const judged = new Set();
  const left = new Set();
  let running = [];
  for (const line of log.split("\n")) {
    const time = /A11Y_AUDIT_TIME (\S+) total=(\d+)/u.exec(line);
    if (time) {
      seconds.set(time[1], Number(time[2]));
      running.push(time[1]);
    } else if (line.includes("A11Y_AUDIT_DONE ")) {
      for (const scene of running) judged.add(scene);
      running = [];
    } else if (line.includes("** TEST EXECUTE FAILED **")) {
      running = [];
    } else if (line.startsWith("A11Y_AUDIT_LEFT ")) {
      for (const scene of line.split(" ")[1].split(",")) left.add(scene);
    }
  }
  const slowest = [...seconds].sort((a, b) => b[1] - a[1]);
  return {
    unfinished: planned.filter((scene) => !judged.has(scene) && !left.has(scene)),
    left: [...left],
    seconds: Object.fromEntries([...seconds].filter(([scene]) => judged.has(scene))),
    slowest: slowest.slice(0, SLOWEST_SHOWN),
    tooSlow: slowest.filter(([, total]) => total > SLOW_SCENE_SECONDS),
  };
}

export function auditResult(unit, log, { unfinished, tooSlow, left, seconds }) {
  const scenes = scenesOverBaseline(log);
  const clean = scenes.length + unfinished.length + tooSlow.length === 0;
  return { unit, state: clean ? "passed" : "failed", scenes, unfinished, left, seconds };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv[2] === "--report") {
    const [logFile, chunksFile, unit, resultsFile] = process.argv.slice(3);
    const log = readFileSync(logFile, "utf8");
    const report = auditReport(
      log,
      readFileSync(chunksFile, "utf8").split(/[\n,]/u).filter(Boolean),
    );
    const { unfinished, slowest, tooSlow, left } = report;
    if (resultsFile)
      writeFileSync(resultsFile, `${JSON.stringify([auditResult(unit, log, report)])}\n`);
    console.log(
      `A11Y_AUDIT_SLOWEST ${slowest.map(([scene, total]) => `${scene}=${total}s`).join(" ")}`,
    );
    for (const [scene, total] of tooSlow)
      console.log(
        `::error::A11Y_AUDIT_SCENE_TOO_SLOW ${scene} 审了 ${total} 秒，超过 ${SLOW_SCENE_SECONDS} 秒；看它的 A11Y_AUDIT_TIME 哪一段最慢`,
      );
    if (left.length > 0)
      console.log(`A11Y_AUDIT_NEXT_TIME ${left.length} 个场景时间到了没审，下一轮最先审`);
    if (unfinished.length > 0)
      console.log(
        `::error::A11Y_AUDIT_UNFINISHED ${unfinished.length} 个场景没审完：${unfinished.join(",")}`,
      );
    process.exit(unfinished.length > 0 || tooSlow.length > 0 ? 1 : 0);
  }
  let scenes;
  if (process.argv[2] === "--shard") {
    scenes = shardScenes(
      auditSceneNames(readFileSync(path.join(repositoryRoot, DEMO_SCENES), "utf8")),
      process.argv[3],
    );
  } else {
    scenes = (process.argv[2] ?? "").split(",").filter(Boolean);
  }
  if (scenes.length === 0) throw new Error("A11Y_AUDIT_NO_SCENES");
  for (const chunk of chunkScenes(scenes)) console.log(chunk.join(","));
}
