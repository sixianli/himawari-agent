import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { changedEntries, pullBase } from "../../../scripts/check-core-change-tests.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

export const CHANGES_DIRECTORY = "clients/apple/Sources/HimawariManage/Changes";
export const FRAGMENT_NAME = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*\.txt$/u;
export const NO_CHANGE = "无";
const MAX_LENGTH = 80;
const APP_SOURCE =
  /^clients\/apple\/(?:Sources|App)\/.+\.(?:swift|plist|xcassets|json|strings|stringsdict|png|pdf|svg)$/u;
const NOT_PRODUCT = /(?:^|\/)(?:Tests|UITests|Fixtures|Snapshots|ui-review)\//u;

export function touchesApp(file) {
  return (
    APP_SOURCE.test(file) &&
    !file.startsWith(`${CHANGES_DIRECTORY}/`) &&
    !NOT_PRODUCT.test(file) &&
    !file.endsWith("Tests.swift")
  );
}

export function fragmentProblems(name, text) {
  const problems = [];
  if (!FRAGMENT_NAME.test(name)) problems.push(`${name}: 文件名要写成 YYYY-MM-DD-英文短名.txt`);
  const body = text.trim();
  if (body !== NO_CHANGE) {
    if (body.length === 0)
      problems.push(`${name}: 内容为空；没有用户看得到的改动就只写“${NO_CHANGE}”`);
    if (body.includes("\n")) problems.push(`${name}: 只写一句话，不换行`);
    if (body.length > MAX_LENGTH) problems.push(`${name}: 超过 ${MAX_LENGTH} 字，写简短些`);
    if (
      /^(?:feat|fix|ci|test|docs|chore|refactor|perf)(?:\(|:)/iu.test(body) ||
      /\bPR\b|#\d+/u.test(body)
    )
      problems.push(`${name}: 这是写给用户看的话，不要用提交说明的写法，也不要写 PR 号`);
  }
  return problems;
}

export function checkPull(entries, readFragment) {
  const added = entries.filter(
    (entry) => entry.status === "A" && entry.file.startsWith(`${CHANGES_DIRECTORY}/`),
  );
  const problems = added.flatMap((entry) =>
    fragmentProblems(path.basename(entry.file), readFragment(entry.file)),
  );
  const touched = entries.filter((entry) => touchesApp(entry.file));
  if (touched.length > 0 && added.length === 0)
    problems.push(
      `CHANGELOG_FRAGMENT_MISSING 这个 PR 改了 App（例如 ${touched[0].file}），要在 ${CHANGES_DIRECTORY}/ 里加一个文件 YYYY-MM-DD-短名.txt，写一句用户看得到的改动；没有就写“${NO_CHANGE}”`,
    );
  return problems;
}

export function checkAllFragments(directory) {
  return readdirSync(directory)
    .filter((name) => name !== ".gitkeep")
    .flatMap((name) => fragmentProblems(name, readFileSync(path.join(directory, name), "utf8")));
}

function main() {
  const directory = path.join(repositoryRoot, CHANGES_DIRECTORY);
  const problems = existsSync(directory)
    ? checkAllFragments(directory)
    : [`${CHANGES_DIRECTORY} 不存在`];
  const base = pullBase(repositoryRoot, process.env["GITHUB_EVENT_PATH"]);
  if (base.error) problems.push(base.error);
  if (base.base) {
    const entries = changedEntries(repositoryRoot, base.base);
    problems.push(
      ...checkPull(entries, (file) =>
        execFileSync("git", ["show", `HEAD:${file}`], { cwd: repositoryRoot, encoding: "utf8" }),
      ),
    );
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(`CHANGELOG_FRAGMENTS ${problem}`);
    process.exit(1);
  }
  console.log("CHANGELOG_FRAGMENTS ok");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
