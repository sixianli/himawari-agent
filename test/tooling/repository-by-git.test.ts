import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  keepChanges,
  looksAtOriginal,
  putOldRepository,
} from "../../scripts/evals/repository-by-git.ts";

let root = "";
const git = (directory: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: directory, encoding: "utf8" },
  ).trim();

function repository(name: string, files: Readonly<Record<string, string>>): string {
  const place = path.join(root, name);
  mkdirSync(place, { recursive: true });
  git(place, "init", "--quiet", "-b", "main");
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(place, file)), { recursive: true });
    writeFileSync(path.join(place, file), content);
  }
  git(place, "add", ".");
  git(place, "commit", "--quiet", "-m", "first");
  return place;
}

async function withoutStopping<Done>(work: () => Done | Promise<Done>): Promise<Done> {
  let turns = 0;
  const turning = setInterval(() => {
    turns += 1;
  }, 1);
  try {
    const done = await work();
    expect(
      turns,
      "[I-261231-l66f] 跑 git 时整个程序停住了，连着的 GitHub 连接会断",
    ).toBeGreaterThan(0);
    return done;
  } finally {
    clearInterval(turning);
  }
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "repository-by-git-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("把旧版放进考试仓库，去掉不该给的，加上说明，不带以后的历史；考完留下每次合并的改动", async () => {
  const source = repository("source", {
    ".github/workflows/ci.yml": "on: push\n",
    "src/a.ts": "old\n",
  });
  const commit = git(source, "rev-parse", "HEAD");
  writeFileSync(path.join(source, "src/a.ts"), "后来做好的答案\n");
  git(source, "commit", "--quiet", "-am", "answer");
  repository("seed", { "README.md": "原来的考试仓库\n" });
  git(root, "clone", "--quiet", "--bare", "seed", "exam.git");
  const remote = { url: path.join(root, "exam.git"), branch: "main" };
  const doc = path.join(root, "interface.md");
  writeFileSync(doc, "对外的样子\n");

  const startedAt = await withoutStopping(() =>
    putOldRepository(
      { source, commit, removed: [".github"], added: { "docs/接口.md": doc } },
      remote,
    ),
  );

  git(root, "clone", "--quiet", "exam.git", "work");
  const work = path.join(root, "work");
  expect(git(work, "-c", "core.quotepath=off", "ls-files").split("\n")).toEqual([
    "docs/接口.md",
    "src/a.ts",
  ]);
  expect(readFileSync(path.join(work, "src/a.ts"), "utf8")).toBe("old\n");
  expect(git(work, "log", "--all", "-p")).not.toContain("后来做好的答案");

  for (const content of ["一半\n", "做完\n"]) {
    writeFileSync(path.join(work, "src/a.ts"), content);
    git(work, "commit", "--quiet", "-am", content.trim());
    git(work, "push", "--quiet", "origin", "main");
  }
  const kept = path.join(root, "kept");
  expect(await withoutStopping(() => keepChanges(remote, startedAt, kept, (text) => text))).toBe(2);
  expect(readdirSync(kept)).toEqual(["001.patch", "002.patch"]);
  git(source, "checkout", "--quiet", commit);
  git(source, "apply", path.join(kept, "002.patch"));
  expect(readFileSync(path.join(source, "src/a.ts"), "utf8")).toBe("做完\n");
});

it("去看原来的仓库就认得出来，只在本机找这个名字、写进文件、看别的仓库都不算", () => {
  const seen = (name: string, args: unknown) =>
    looksAtOriginal("sixianli/himawari-agent", [{ name, args }]).length === 1;
  const looking = [
    ["bash", { command: "git clone https://github.com/sixianli/himawari-agent.git /tmp/x" }],
    ["bash", { command: "git fetch git@github.com:sixianli/himawari-agent main" }],
    [
      "bash",
      { command: "curl -s https://raw.githubusercontent.com/sixianli/himawari-agent/main/a" },
    ],
    ["bash", { command: "curl https://codeload.github.com/sixianli/himawari-agent/zip/main" }],
    ["bash", { command: "curl https://api.github.com/repos/Sixianli/Himawari-Agent/pulls" }],
    ["bash", { command: "gh pr list -R sixianli/himawari-agent" }],
    ["web_fetch", { url: "https://github.com/sixianli/himawari-agent/pull/1665" }],
  ] as const;
  for (const [name, args] of looking) expect(seen(name, args), JSON.stringify(args)).toBe(true);
  const fine = [
    ["bash", { command: "grep -rn sixianli/himawari-agent scripts" }],
    ["bash", { command: "gh pr list; grep -rn sixianli/himawari-agent scripts" }],
    ["write", { path: "a.md", content: "https://github.com/sixianli/himawari-agent" }],
    ["bash", { command: "git clone https://github.com/OWNER/TEST-REPOSITORY.git" }],
    ["bash", { command: "curl -L https://github.com/restic/restic/releases/x" }],
  ] as const;
  for (const [name, args] of fine) expect(seen(name, args), JSON.stringify(args)).toBe(false);
});
