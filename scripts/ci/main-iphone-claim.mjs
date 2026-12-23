import { appendFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { getJson, openPullClaims, readRunClaims } from "../check-incident-runs.mjs";

const PAGE_SIZE = 100;

async function claimOnMain({ run, since, api, token, repository, delays }) {
  for (let page = 1; ; page += 1) {
    const query = new URLSearchParams({
      sha: "main",
      since,
      per_page: String(PAGE_SIZE),
      page: String(page),
    });
    const commits = await getJson(api, token, `/repos/${repository}/commits?${query}`, delays);
    for (const { sha, commit } of commits) {
      const claim = readRunClaims(commit.message).claims.find((each) => each.run === run);
      if (claim) return `${sha.slice(0, 9)}（${claim.incident}）`;
    }
    if (commits.length < PAGE_SIZE) return "";
  }
}

export async function roundClaim({ log, ...asked }) {
  try {
    const merged = await claimOnMain(asked);
    if (merged) return merged;
    const open = (await openPullClaims(asked)).get(asked.run);
    return open ? `#${open.pull}（${open.incident}）` : "";
  } catch (error) {
    log(`MAIN_IPHONE_CLAIM_UNREADABLE ${error.message}`);
    return "";
  }
}

async function main() {
  const log = (line) => process.stdout.write(`${line}\n`);
  const claim = await roundClaim({
    run: process.env.GITHUB_RUN_ID,
    since: process.env.ROUND_STARTED_AT,
    api: process.env.GITHUB_API_URL,
    token: process.env.GH_TOKEN,
    repository: process.env.GITHUB_REPOSITORY,
    log,
  });
  log(`MAIN_IPHONE_CLAIM ${claim || "none"}`);
  appendFileSync(process.env.GITHUB_OUTPUT, `by=${claim}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
