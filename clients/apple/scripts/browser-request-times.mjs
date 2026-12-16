#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const SITE_ACTION_LIMIT_MS = 5_000;
export const SITE_ACTIONS = new Set(["sites", "sign_out"]);

const marker = "IOS_E2E_BROWSER_DAEMON ";

export function slowSiteRequests(text, limitMs = SITE_ACTION_LIMIT_MS) {
  const slow = [];
  for (const line of text.split("\n")) {
    const start = line.indexOf(marker);
    if (start < 0) continue;
    let entry;
    try {
      entry = JSON.parse(line.slice(start + marker.length));
    } catch {
      continue;
    }
    if (entry?.event !== "request.done" || !SITE_ACTIONS.has(entry.action)) continue;
    const total = Number(entry.waitedMs) + Number(entry.ranMs);
    if (total > limitMs)
      slow.push({
        at: entry.at,
        action: entry.action,
        waitedMs: entry.waitedMs,
        ranMs: entry.ranMs,
      });
  }
  return slow;
}

function main(file) {
  const slow = slowSiteRequests(readFileSync(file, "utf8"));
  for (const request of slow)
    console.log(
      `IOS_E2E_BROWSER_SLOW_SITE_REQUEST action=${request.action} waitedMs=${request.waitedMs} ranMs=${request.ranMs} at=${request.at}`,
    );
  if (slow.length > 0) {
    console.log(
      `IOS_E2E_BROWSER_SLOW_SITE_REQUEST_HELP listing or signing out of a site in the cloud browser took more than ${SITE_ACTION_LIMIT_MS} ms; these only read cookies and clear one site's data, so a slow one means the browser is clearing more than that site; see I-261215-sksg`,
    );
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv[2]);
