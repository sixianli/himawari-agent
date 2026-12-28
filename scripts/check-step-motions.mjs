import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STEPS = "packages/gateway-contracts/src/process-step.ts";
const DRAWN = "clients/apple/Sources/HimawariDesign/Avatar/AvatarStep.swift";
const KEPT_FOR_UNKNOWN = "pollen";

function casesOf(swift, name) {
  const from = swift.indexOf(`enum ${name}:`);
  if (from < 0) throw new Error(`STEP_MOTION_LIST_MISSING ${DRAWN} 里找不到 enum ${name}`);
  const body = swift.slice(from).split("\n").slice(1);
  const end = body.findIndex((line) => /^\}|\bvar\b|\bfunc\b|\binit\b/u.test(line));
  return body
    .slice(0, end)
    .flatMap((line) => /^\s+case (.+)$/u.exec(line)?.[1].split(",") ?? [])
    .map((word) => word.trim().replaceAll("`", ""))
    .filter(Boolean);
}

export function drawnInSwift(swift) {
  return { things: casesOf(swift, "AvatarThing"), deeds: casesOf(swift, "AvatarDeed") };
}

export function stepMotionProblems(motions, { things, deeds }) {
  const first = new Map();
  return motions.flatMap(([step, motion]) => {
    const [thing, deed] = motion.split(".");
    const undrawn = [
      [thing, things, "AvatarThing"],
      [deed, deeds, "AvatarDeed"],
    ]
      .filter(([word, words]) => !words.includes(word))
      .map(
        ([word, , list]) =>
          `STEP_MOTION_NOT_DRAWN ${step} 的 ${word} 在 App 里没有画（AvatarStep.swift 的 ${list}）`,
      );
    const kept =
      thing === KEPT_FOR_UNKNOWN
        ? [`STEP_MOTION_KEPT_FOR_UNKNOWN ${step} 用了 ${thing}，它只留给没登记的步骤`]
        : [];
    const other = first.get(motion);
    if (other === undefined) first.set(motion, step);
    const repeated = other
      ? [`STEP_MOTION_REPEATED ${step} 和 ${other} 都是 ${motion}，换一样东西或一个动作`]
      : [];
    return [...undrawn, ...kept, ...repeated];
  });
}

export async function checkStepMotions(base = root) {
  const { PROCESS_STEP_MOTIONS } = await import(path.join(base, STEPS));
  return stepMotionProblems(
    PROCESS_STEP_MOTIONS,
    drawnInSwift(readFileSync(path.join(base, DRAWN), "utf8")),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = await checkStepMotions();
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) {
    console.error(
      `每种步骤都要有自己的动效（ADR 0413）：在 ${STEPS} 里给它配一对没人用过的“东西.动作”；App 里没有的先在 ${DRAWN} 加上并画出来。`,
    );
    process.exitCode = 1;
  }
}
