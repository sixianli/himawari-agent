#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const SITE_ACTION_LIMIT_MS = 5_000;
export const SITE_ACTIONS = new Set(["sites", "sign_out"]);
export const OWNER_OPEN_LIMIT_MS = 20_000;

const marker = "IOS_E2E_BROWSER_DAEMON ";
const warmed = /IOS_E2E_BROWSER_WARMED ms=\d+ at=(\S+)/u;

function requestsAfterWarmUp(text) {
  const warmedAt = Date.parse(warmed.exec(text)?.[1] ?? "");
  const requests = [];
  for (const line of text.split("\n")) {
    const start = line.indexOf(marker);
    if (start < 0) continue;
    let entry;
    try {
      entry = JSON.parse(line.slice(start + marker.length));
    } catch {
      continue;
    }
    if (entry?.event !== "request.done") continue;
    if (Number.isFinite(warmedAt) && !(Date.parse(entry.at) > warmedAt)) continue;
    requests.push({
      at: entry.at,
      action: entry.action,
      profile: entry.profile,
      waitedMs: entry.waitedMs,
      ranMs: entry.ranMs,
      totalMs: Number(entry.waitedMs) + Number(entry.ranMs),
    });
  }
  return requests;
}

const shown = ({ at, action, waitedMs, ranMs }) => ({ at, action, waitedMs, ranMs });

export function slowSiteRequests(text, limitMs = SITE_ACTION_LIMIT_MS) {
  return requestsAfterWarmUp(text)
    .filter((request) => SITE_ACTIONS.has(request.action) && request.totalMs > limitMs)
    .map(shown);
}

export function coldOwnerOpens(text, limitMs = OWNER_OPEN_LIMIT_MS) {
  return requestsAfterWarmUp(text)
    .filter(
      (request) =>
        request.action === "open" && request.profile === "owner" && request.totalMs > limitMs,
    )
    .map(shown);
}

function main(file) {
  const text = readFileSync(file, "utf8");
  const slow = slowSiteRequests(text);
  for (const request of slow)
    console.log(
      `IOS_E2E_BROWSER_SLOW_SITE_REQUEST action=${request.action} waitedMs=${request.waitedMs} ranMs=${request.ranMs} at=${request.at}`,
    );
  if (slow.length > 0)
    console.log(
      `IOS_E2E_BROWSER_SLOW_SITE_REQUEST_HELP listing or signing out of a site in the cloud browser took more than ${SITE_ACTION_LIMIT_MS} ms; these only read cookies and clear one site's data, so a slow one means the browser is clearing more than that site; see I-261215-sksg`,
    );
  const cold = coldOwnerOpens(text);
  for (const request of cold)
    console.log(
      `IOS_E2E_BROWSER_COLD_OWNER_OPEN waitedMs=${request.waitedMs} ranMs=${request.ranMs} at=${request.at}`,
    );
  if (cold.length > 0)
    console.log(
      `IOS_E2E_BROWSER_COLD_OWNER_OPEN_HELP opening a page in the owner's cloud browser took more than ${OWNER_OPEN_LIMIT_MS} ms during the tests; the backend starts that browser before the tests (IOS_E2E_BROWSER_WARMED), so a slow open means Chromium started again in the middle of a test, and the load of starting it made the app drop the next tap; see I-261217-2w3s`,
    );
  if (slow.length > 0 || cold.length > 0) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv[2]);
