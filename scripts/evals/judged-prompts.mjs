import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { unclaimedPrompts } from "./suites.mjs";

const INSTANCES = "scripts/delivery-mode/instances";
const CATALOG = "packages/prompt-catalog/src/";
const PRODUCT_SOURCE = /^(?:apps|packages)\/[^/]+\/src\/.*\.ts$/;
const PROMPT = /export const (\w+) = \w+\(\{\s*id: "([^"]+)"/g;
const NAME = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;

function judgmentsTurnedOn(root) {
  const directory = path.join(root, INSTANCES);
  if (!existsSync(directory)) return [];
  const kinds = readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      const instance = JSON.parse(readFileSync(path.join(directory, name), "utf8"));
      return Object.keys(instance.configTargets?.judgments ?? {});
    });
  return [...new Set(kinds)].sort();
}

export function unexaminedJudgments(root, suites) {
  const kinds = judgmentsTurnedOn(root);
  if (kinds.length === 0) return [];
  const listed = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "apps", "packages"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const sources = listed
    .split("\n")
    .filter((file) => PRODUCT_SOURCE.test(file) && existsSync(path.join(root, file)))
    .map((file) => ({ file, text: readFileSync(path.join(root, file), "utf8") }));
  const prompts = new Map(
    sources
      .filter(({ file }) => file.startsWith(CATALOG))
      .flatMap(({ text }) => [...text.matchAll(PROMPT)])
      .map(([, name, id]) => [name, id]),
  );
  return kinds.flatMap((kind) => {
    const asked = sources
      .filter(({ text }) => text.includes(`kind: "${kind}"`))
      .flatMap(({ text }) => text.match(NAME) ?? [])
      .flatMap((name) => prompts.get(name) ?? []);
    if (asked.length === 0)
      return [`EVAL_JUDGMENT_UNFOUND ${kind} 在生产打开了，却找不到哪个文件用哪道题问它`];
    return unclaimedPrompts(suites, [...new Set(asked)]).map(
      (id) =>
        `EVAL_JUDGMENT_UNEXAMINED ${id} 用判断 ${kind}，${kind} 在生产打开了，却没有题集考过这道题：补题集考过再开，或者给它单独一种判断、先不写进 ${INSTANCES}`,
    );
  });
}
