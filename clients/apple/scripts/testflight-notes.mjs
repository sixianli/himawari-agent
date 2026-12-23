import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const limit = 3900;

export function changeList(build, from, to, changes) {
  return { version: 1, build: String(build), from: from || null, to, changes };
}

export const changesDirectory = "clients/apple/Sources/HimawariManage/Changes";
export const NO_CHANGE = "无";

export function userVisible(changes) {
  return changes.filter((change) => change.text !== NO_CHANGE);
}

export function notesText(build, texts) {
  const lines = [...new Set(texts)].map((text) => `• ${text}`);
  const head = `build ${build}`;
  if (lines.length === 0) return `${head}：这次没有改 App 的功能，只是重新出包。`;
  let text = `${head} 新增和修改：`;
  for (const line of lines) {
    if (text.length + line.length + 1 > limit) return `${text}\n…`;
    text += `\n${line}`;
  }
  return text;
}

export const appPaths = ["clients/apple", "test/ios-e2e"];

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function main() {
  const [from, to, build, flag, jsonPath] = process.argv.slice(2);
  const files = from
    ? git(["diff", "--name-only", "--diff-filter=A", `${from}..${to}`, "--", changesDirectory])
    : git(["ls-tree", "--name-only", `${to}:${changesDirectory}`]).replace(
        /^/gmu,
        `${changesDirectory}/`,
      );
  const changes = userVisible(
    files
      .split("\n")
      .filter((file) => file.endsWith(".txt"))
      .sort()
      .map((file) => ({ file, text: git(["show", `${to}:${file}`]) })),
  );
  if (flag === "--json-out")
    writeFileSync(jsonPath, `${JSON.stringify(changeList(build, from, to, changes), null, 2)}\n`);
  process.stdout.write(
    notesText(
      build,
      changes.map((change) => change.text),
    ),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
