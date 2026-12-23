import { getJson, openPullClaims, readRunClaims } from "../check-incident-runs.mjs";

const PAGE_SIZE = 100;

async function claimOnMain({ runs, since, api, token, repository, delays }) {
  for (let page = 1; ; page += 1) {
    const query = new URLSearchParams({
      sha: "main",
      since,
      per_page: String(PAGE_SIZE),
      page: String(page),
    });
    const commits = await getJson(api, token, `/repos/${repository}/commits?${query}`, delays);
    for (const { sha, commit } of commits) {
      const claim = readRunClaims(commit.message).claims.find((each) => runs.includes(each.run));
      if (claim) return `${sha.slice(0, 9)}（${claim.incident}）`;
    }
    if (commits.length < PAGE_SIZE) return "";
  }
}

export async function roundClaim({ log, ...asked }) {
  try {
    const merged = await claimOnMain(asked);
    if (merged) return merged;
    const claims = await openPullClaims(asked);
    const open = asked.runs.map((run) => claims.get(run)).find(Boolean);
    return open ? `#${open.pull}（${open.incident}）` : "";
  } catch (error) {
    log(`MAIN_IPHONE_CLAIM_UNREADABLE ${error.message}`);
    return "";
  }
}
