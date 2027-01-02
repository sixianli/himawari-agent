import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { browserAt } from "../../operations/browser-walk/browser-at.mjs";

const [configPath, socketPath, lastPath, program, ...options] = process.argv.slice(2);
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const last = read(lastPath);
const browser = browserAt({
  socketPath,
  ownerId: "ops-probe-a",
  browser: read(configPath).runPolicy.browser,
  session: randomBytes(16).toString("hex"),
});

async function openOne() {
  for (const url of last.passed) {
    const answer = await browser.exec({ action: "open", url });
    if (answer.failure || answer.unfinished) continue;
    const live = await browser.watchOnceOpen().catch(() => null);
    if (live) return { url: answer.page.url, live };
  }
  throw new Error("REHEARSAL_NO_PAGE_TO_KEEP no site that passed opens now");
}

const kept = await openOne();
const tab = (await browser.step({ action: "read" })).text;
writeFileSync(
  lastPath,
  JSON.stringify({ ...last, opened: [], openedBefore: last.passed.slice(0, 3) }),
);
const beside = await new Promise((resolve) => {
  const child = spawn("bash", [program, ...options], { stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
    process.stdout.write(chunk);
  });
  child.once("close", (status) => resolve({ status, output }));
});
writeFileSync(lastPath, JSON.stringify(last));

const stillWatched = kept.live.view.ended === null;
const after = await browser.exec({ action: "read" });
kept.live.drop();
const result = {
  exit: beside.status,
  asked: /^OPS_WALK_BESIDE_RESULT /mu.test(beside.output),
  shown: /^OPS_WALK_BESIDE .*"phase":"shown"/mu.test(beside.output),
  stillWatched,
  samePage: after.page?.url === kept.url && Boolean(tab) && Boolean(after.text),
};
console.log(`REHEARSAL_PAGE_KEPT ${JSON.stringify(result)}`);
const { exit: _exit, ...every } = result;
process.exit(Object.values(every).every(Boolean) ? 0 : 1);
