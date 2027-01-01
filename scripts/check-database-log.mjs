import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FORCED = /wal_checkpoint\s*[(=]\s*["'`]?\s*(?:TRUNCATE|RESTART|FULL)\b/giu;
const TEST = /(?:^|\/)(?:test|tests|__tests__)\/|(?:^|\/)test_[^/]+\.py$|\.test\.[cm]?[jt]sx?$/u;
const PROGRAM = /\.(?:[cm]?[jt]sx?|py|sh)$/u;
const ONLY_WHILE_NOBODY_WRITES = new Map([
  [
    "packages/persistence-sqlite/src/sqlite-authority-transfer.ts",
    "搬家导出：源库先标成等待搬走，服务已经停止写入",
  ],
]);

export function forcedLogProblems({ files, read, allowed = ONLY_WHILE_NOBODY_WRITES }) {
  const found = new Set();
  const problems = [];
  for (const file of files) {
    if (!PROGRAM.test(file) || TEST.test(file)) continue;
    const lines = read(file).split("\n");
    for (const [index, line] of lines.entries()) {
      if (line.search(FORCED) < 0) continue;
      found.add(file);
      if (!allowed.has(file))
        problems.push(
          `${file}:${index + 1}：强行清空数据库的写入日志会让聊天卡住几秒，还会让 Cloudflare 的跟写份接不上。用 wal_checkpoint(PASSIVE)。`,
        );
    }
  }
  for (const file of allowed.keys())
    if (!found.has(file)) problems.push(`${file}：已经不清空写入日志了，把它从允许的名单里删掉。`);
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = execFileSync("git", ["ls-files", "-z", "apps", "packages", "scripts"], {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => file && file !== "scripts/check-database-log.mjs");
  const problems = forcedLogProblems({
    files,
    read: (file) => readFileSync(path.join(repositoryRoot, file), "utf8"),
  });
  for (const problem of problems) process.stderr.write(`DATABASE_LOG ${problem}\n`);
  process.stdout.write(`DATABASE_LOG ${problems.length === 0 ? "passed" : "failed"}\n`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
