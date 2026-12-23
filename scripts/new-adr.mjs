import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { adrNumberOf, githubFetcher, gitLines, openPullClaims } from "./adr-number-claims.mjs";

const ADR_DIRECTORY = "docs/adr";

export function validShortName(name) {
  return typeof name === "string" && /^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(name);
}

export function nextAdrNumber(sources) {
  let highest = 0;
  for (const files of Object.values(sources))
    for (const file of files) {
      const number = adrNumberOf(
        file.startsWith(`${ADR_DIRECTORY}/`) ? file : `${ADR_DIRECTORY}/${file}`,
      );
      if (number) highest = Math.max(highest, Number(number));
    }
  return String(highest + 1).padStart(4, "0");
}

export function adrSkeleton({ number, title, date, verifiedAt }) {
  return [
    "---",
    "status: active",
    "document_type: adr",
    "decision_status: proposed",
    "implementation: not_started",
    'supersedes: ""',
    'superseded_by: ""',
    'amends: ""',
    `date: "${date}"`,
    'covers: ""',
    `verified_at: ${verifiedAt}`,
    "---",
    "",
    `# ADR ${number}：${title}`,
    "",
    '<a id="decisions"></a>',
    "",
    "## 决定",
    "",
  ].join("\n");
}

function branchClaims(root) {
  const files = [];
  for (const ref of gitLines(root, [
    "for-each-ref",
    "--format=%(refname)",
    "refs/remotes/origin",
  ])) {
    if (ref === "refs/remotes/origin/HEAD") continue;
    try {
      gitLines(root, ["merge-base", "refs/remotes/origin/main", ref]);
    } catch {
      continue;
    }
    files.push(
      ...gitLines(root, [
        "diff",
        "--name-only",
        "--diff-filter=AR",
        `refs/remotes/origin/main...${ref}`,
        "--",
        `${ADR_DIRECTORY}/`,
      ]),
    );
  }
  return files;
}

function ghFetcher() {
  return async (route) =>
    JSON.parse(
      execFileSync("gh", ["api", route.replace(/^\//, "")], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
}

function repositoryName(root) {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  const url = gitLines(root, ["remote", "get-url", "origin"])[0] ?? "";
  const match =
    /github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url) ??
    /\/git\/([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
  if (!match) throw new Error(`ADR_NEW_REPOSITORY_UNKNOWN origin=${url} 认不出 GitHub 仓库名`);
  return match[1];
}

export async function collectAdrNumberSources({ root, fetchJson, repository }) {
  if (gitLines(root, ["rev-parse", "--is-shallow-repository"])[0] === "true")
    throw new Error("ADR_NEW_SHALLOW 浅克隆看不全 main 的历史，先运行 git fetch --unshallow");
  execFileSync(
    "git",
    ["fetch", "--quiet", "--prune", "origin", "+refs/heads/*:refs/remotes/origin/*"],
    {
      cwd: root,
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  const local = existsSync(path.join(root, ADR_DIRECTORY))
    ? readdirSync(path.join(root, ADR_DIRECTORY))
    : [];
  return {
    local,
    mainHistory: gitLines(root, [
      "log",
      "refs/remotes/origin/main",
      "--diff-filter=AR",
      "--name-only",
      "--format=",
      "--",
      `${ADR_DIRECTORY}/`,
    ]),
    branches: branchClaims(root),
    openPulls: (await openPullClaims({ fetchJson, repository })).map((claim) => claim.file),
  };
}

async function main() {
  const [name, ...titleWords] = process.argv.slice(2);
  const title = titleWords.join(" ").trim();
  if (!validShortName(name) || title.length === 0) {
    process.stderr.write("用法：npm run adr:new -- <小写英文短名，用-连接> <中文标题>\n");
    process.exit(2);
  }
  const repositoryRoot = gitLines(process.cwd(), ["rev-parse", "--show-toplevel"])[0];
  const repository = repositoryName(repositoryRoot);
  const fetchJson = process.env.GITHUB_API_URL
    ? githubFetcher({ api: process.env.GITHUB_API_URL, token: process.env.GH_TOKEN ?? "" })
    : ghFetcher();
  const sources = await collectAdrNumberSources({ root: repositoryRoot, fetchJson, repository });
  const number = nextAdrNumber(sources);
  const file = path.join(repositoryRoot, ADR_DIRECTORY, `${number}-${name}.md`);
  writeFileSync(
    file,
    adrSkeleton({
      number,
      title,
      date: new Date().toISOString().slice(0, 10),
      verifiedAt: gitLines(repositoryRoot, ["rev-parse", "refs/remotes/origin/main"])[0],
    }),
    { flag: "wx" },
  );
  process.stdout.write(
    `ADR_NEW ${path.relative(repositoryRoot, file)} 已看过：本地 ${sources.local.length} 个、main 历史 ${sources.mainHistory.length} 次新增、远端分支 ${sources.branches.length} 个、开着的 PR ${sources.openPulls.length} 个 ADR 文件\n`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
