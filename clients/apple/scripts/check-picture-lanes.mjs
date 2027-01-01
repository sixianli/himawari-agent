import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { codeOnly } from "./check-swift-names.mjs";

const appleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const THE_LANE = path.join("Sources", "HimawariCore", "PictureLane.swift");
const READS_PICTURES = /^\s*(?:@\w+\s+)?import\s+Vision\s*$/mu;
const WAITS_IN_PLACE = /\.perform\s*\((?!\s*on\s*:)/gu;

function swiftFiles(directory, found = []) {
  for (const name of readdirSync(directory)) {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) swiftFiles(full, found);
    else if (name.endsWith(".swift")) found.push(full);
  }
  return found;
}

export function findLooksOutsideALane(source) {
  const code = codeOnly(source);
  if (!READS_PICTURES.test(code)) return [];
  return [...code.matchAll(WAITS_IN_PLACE)].map(
    (match) => code.slice(0, match.index).split("\n").length,
  );
}

export function checkPictureLanes(root = appleRoot) {
  return ["Sources", "App"]
    .flatMap((folder) => swiftFiles(path.join(root, folder)))
    .map((file) => ({ file: path.relative(root, file), source: readFileSync(file, "utf8") }))
    .filter(({ file }) => file !== THE_LANE)
    .flatMap(({ file, source }) => findLooksOutsideALane(source).map((line) => ({ file, line })));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = checkPictureLanes();
  for (const { file, line } of problems)
    process.stdout.write(`VISION_OUTSIDE_PICTURE_LANE ${file}:${line}\n`);
  if (problems.length > 0) {
    process.stdout.write(
      "苹果的识图（Vision）会占着线程等结果，几处同时在并发任务里直接调它，公共线程就被占满，互相等死。改成 PictureLane：用 lane.run { … } 排队，里面用 lane.look(with:for:) 代替 .perform(…)。\n",
    );
    process.exitCode = 1;
  } else process.stdout.write("PICTURE_LANES_PASSED\n");
}
