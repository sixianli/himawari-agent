import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { getJson } from "./check-incident-runs.mjs";

export const ADR_PATH = /^docs\/adr\/(\d{4})-[a-z0-9][a-z0-9-]*\.md$/;
const CLAIMING_STATUSES = new Set(["added", "renamed", "copied"]);
const PAGE_SIZE = 100;

export function adrNumberOf(file) {
  return ADR_PATH.exec(file ?? "")?.[1];
}

export function claimsFromPullFiles(pr, files) {
  return files
    .filter((file) => CLAIMING_STATUSES.has(file.status) && adrNumberOf(file.filename))
    .map((file) => ({ pr, number: adrNumberOf(file.filename), file: file.filename }));
}

export function findClaimConflicts({ pr, claims, mainFiles, others }) {
  const errors = [];
  for (const claim of claims) {
    for (const file of mainFiles)
      if (adrNumberOf(file) === claim.number && file !== claim.file)
        errors.push(
          `ADR_NUMBER_ON_MAIN ${claim.number} 本 PR #${pr} 新加的 ${claim.file} 和 main 上已有的 ${file} 同号`,
        );
    for (const other of others)
      if (
        other.pr < pr &&
        other.number === claim.number &&
        other.file !== claim.file &&
        !mainFiles.includes(claim.file)
      )
        errors.push(
          `ADR_NUMBER_CLAIMED ${claim.number} 本 PR #${pr} 新加的 ${claim.file} 和先开的 PR #${other.pr} 新加的 ${other.file} 同号`,
        );
  }
  return errors;
}

export async function pagesOf(fetchJson, route) {
  const items = [];
  for (let page = 1; ; page += 1) {
    const separator = route.includes("?") ? "&" : "?";
    const body = await fetchJson(`${route}${separator}per_page=${PAGE_SIZE}&page=${page}`);
    items.push(...body);
    if (body.length < PAGE_SIZE) return items;
  }
}

export async function openPullClaims({ fetchJson, repository }) {
  const pulls = await pagesOf(fetchJson, `/repos/${repository}/pulls?state=open`);
  const claims = [];
  for (const pull of pulls)
    claims.push(
      ...claimsFromPullFiles(
        pull.number,
        await pagesOf(fetchJson, `/repos/${repository}/pulls/${pull.number}/files`),
      ),
    );
  return claims;
}

export async function mainAdrFiles({ fetchJson, repository }) {
  const { default_branch: branch } = await fetchJson(`/repos/${repository}`);
  const listing = await fetchJson(
    `/repos/${repository}/contents/docs/adr?ref=${encodeURIComponent(branch)}`,
  );
  return listing.map((entry) => entry.path).filter((file) => adrNumberOf(file));
}

export function githubFetcher({ api, token }) {
  return (route) => getJson(api, token, route);
}

export async function checkAdrNumberClaims({
  api = process.env.GITHUB_API_URL ?? "https://api.github.com",
  token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? "",
  repository = process.env.GITHUB_REPOSITORY ?? "",
  eventPath = process.env.GITHUB_EVENT_PATH ?? "",
  fetchJson = githubFetcher({ api, token }),
} = {}) {
  let pull;
  try {
    pull = JSON.parse(readFileSync(eventPath, "utf8")).pull_request;
  } catch {
    pull = undefined;
  }
  if (!Number.isSafeInteger(pull?.number))
    return {
      errors: ["ADR_CLAIM_EVENT_MISSING GITHUB_EVENT_PATH 里没有 pull_request"],
      notices: [],
    };
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository))
    return {
      errors: ["ADR_CLAIM_REPOSITORY_MISSING 要设 GITHUB_REPOSITORY=owner/name"],
      notices: [],
    };
  try {
    const own = claimsFromPullFiles(
      pull.number,
      await pagesOf(fetchJson, `/repos/${repository}/pulls/${pull.number}/files`),
    );
    if (own.length === 0) return { errors: [], notices: [`ADR_CLAIM_NONE pr=${pull.number}`] };
    const others = (await openPullClaims({ fetchJson, repository })).filter(
      (claim) => claim.pr !== pull.number,
    );
    const mainFiles = await mainAdrFiles({ fetchJson, repository });
    return {
      errors: findClaimConflicts({ pr: pull.number, claims: own, mainFiles, others }),
      notices: [
        `ADR_CLAIM_ADDED pr=${pull.number} numbers=${[...new Set(own.map((claim) => claim.number))].join(",")}`,
      ],
    };
  } catch (error) {
    return {
      errors: [error.message.replace(/^INCIDENT_RUNS_UNAVAILABLE/, "ADR_CLAIM_UNAVAILABLE")],
      notices: [],
    };
  }
}

export function gitLines(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  })
    .split("\n")
    .filter(Boolean);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 2) {
    process.stderr.write(`ADR_CLAIM_ARGUMENT_UNKNOWN ${process.argv.slice(2).join(" ")}\n`);
    process.exit(2);
  }
  const { errors, notices } = await checkAdrNumberClaims();
  for (const notice of notices) process.stdout.write(`${notice}\n`);
  for (const error of errors) process.stderr.write(`${error}\n`);
  if (errors.some((error) => /^ADR_NUMBER_(ON_MAIN|CLAIMED)/.test(error)))
    process.stderr.write(
      "ADR_CLAIM_HELP ADR 编号撞了：用 npm run adr:new -- <短名> <标题> 重新取号，git mv 改文件名、改标题里的编号和所有链接，再推送\n",
    );
  process.stdout.write(
    `ADR_CLAIM ${errors.length === 0 ? "passed" : "failed"} errors=${errors.length}\n`,
  );
  process.exitCode = errors.length === 0 ? 0 : 1;
}
