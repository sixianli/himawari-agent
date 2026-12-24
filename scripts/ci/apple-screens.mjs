import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  APPLE_ROOT,
  AUDIT_NEUTRAL,
  auditSceneNames,
  DEMO_SCENES,
  sceneReach,
} from "./apple-audit-scenes.mjs";

export const SCREENS_MINUTES = 3;
export const SECONDS_PER_SCENE = 22;
export const MOST_SCENES = Math.floor((SCREENS_MINUTES * 60) / SECONDS_PER_SCENE);

const TAKES_THE_SCREENS = [
  "clients/apple/scripts/ui-review.sh",
  "clients/apple/scripts/simulator-calm.sh",
];

const DRAWS = /^import (?:SwiftUI|UIKit)$/mu;

export function drawnFiles(changed, read) {
  return changed.filter(
    (file) =>
      file.startsWith(APPLE_ROOT) &&
      file.endsWith(".swift") &&
      !AUDIT_NEUTRAL.some((rule) => rule.test(file)) &&
      DRAWS.test(read(file)),
  );
}

export function scenesToShow({ changed, files, read, before, most = MOST_SCENES }) {
  const names = auditSceneNames(read(DEMO_SCENES));
  const known = new Set(auditSceneNames(before(DEMO_SCENES)));
  const added = names.filter((name) => !known.has(name));
  const drawn = drawnFiles(changed, read).filter((file) => file !== DEMO_SCENES);
  if (added.length === 0 && drawn.length === 0)
    return {
      show: changed.some((file) => TAKES_THE_SCREENS.includes(file)) ? names.slice(0, 1) : [],
      left: [],
    };
  const reach = sceneReach(files, read, names);
  const nearestTo = (file) => {
    const near = names
      .map((name) => ({ name, steps: reach.get(name)?.get(file), size: reach.get(name)?.size }))
      .filter(({ steps }) => steps !== undefined)
      .sort((a, b) => a.steps - b.steps || a.size - b.size);
    return near.filter(({ steps }) => steps === near[0].steps).map(({ name }) => name);
  };
  const closest = drawn.map(nearestTo).filter((scenes) => scenes.length > 0);
  const own = closest.filter((scenes) => scenes.length <= most);
  const shared = closest.filter((scenes) => scenes.length > most);
  const wanted = new Set(added);
  for (let turn = 0; own.some((scenes) => turn < scenes.length); turn += 1)
    for (const scenes of own) if (turn < scenes.length) wanted.add(scenes[turn]);
  for (const scenes of shared)
    if (!scenes.some((scene) => wanted.has(scene))) wanted.add(scenes[0]);
  const all = [...wanted];
  return { show: all.slice(0, most), left: all.slice(most) };
}

function git(root, args) {
  return String(execFileSync("git", args, { cwd: root, maxBuffer: 64 * 1024 * 1024 }));
}

export function pullRequestScenes(root, base, head) {
  const list = (args) => git(root, args).split("\0").filter(Boolean);
  const orEmpty = (get) => (file) => {
    try {
      return get(file);
    } catch {
      return "";
    }
  };
  return scenesToShow({
    changed: list(["diff", "--name-only", "--no-renames", "-z", base, head]),
    files: list(["ls-files", "-z", "--", APPLE_ROOT]),
    read: orEmpty((file) => readFileSync(path.join(root, file), "utf8")),
    before: orEmpty((file) => git(root, ["show", `${base}:${file}`])),
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [base, head] = process.argv.slice(2);
  if (!base || !head) {
    process.stderr.write("usage: apple-screens.mjs <base> <head>\n");
    process.exit(64);
  }
  const { show, left } = pullRequestScenes(process.cwd(), base, head);
  process.stdout.write(`scenes=${show.join(",")}\n`);
  if (left.length > 0)
    process.stderr.write(
      `::notice title=apple-screens::这个 PR 改到的页面太多，只截离改动最近的 ${show.length} 个；没截的手动跑 Apple screens，场景填 ${left.join(",")}\n`,
    );
}
